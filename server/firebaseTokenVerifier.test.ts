import assert from 'node:assert/strict';
import crypto from 'crypto';
import {
  assertValidClinicId,
  evaluateClinicAccessPolicy,
  evaluateMasterBootstrapChecks,
  normalizeAndValidateClinicId,
  verifyFirebaseIdToken,
} from './firebaseTokenVerifier';

function signRs256Jwt(
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
  privateKeyPem: string
): string {
  const h = Buffer.from(JSON.stringify(header), 'utf8').toString('base64url');
  const p = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${h}.${p}`, 'utf8');
  signer.end();
  const sig = signer.sign(privateKeyPem).toString('base64url');
  return `${h}.${p}.${sig}`;
}

async function run() {
  const projectId = 'stunning-mantis-r3zd3';
  const dbId = 'ai-studio-716ddfac-fc92-48a2-9c08-90bc7e40d5fe';
  const now = 1_800_000_000;

  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const otherKey = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  const certs = { 'kid-1': publicKey };
  const validPayload = {
    iss: `https://securetoken.google.com/${projectId}`,
    aud: projectId,
    sub: 'UID_Master_CaseSensitive_01',
    email: 'owner@example.org',
    email_verified: true,
    iat: now - 30,
    auth_time: now - 60,
    exp: now + 3600,
  };

  // 1. Valid signed token succeeds
  const validToken = signRs256Jwt({ alg: 'RS256', kid: 'kid-1', typ: 'JWT' }, validPayload, privateKey);
  const claims = await verifyFirebaseIdToken(validToken, projectId, {
    certs,
    nowEpochSec: now,
  });
  assert.equal(claims.uid, 'UID_Master_CaseSensitive_01');
  assert.equal(claims.email, 'owner@example.org');
  assert.equal(claims.emailVerified, true);

  // 2. Forged signature (different private key) fails
  const forgedToken = signRs256Jwt(
    { alg: 'RS256', kid: 'kid-1', typ: 'JWT' },
    validPayload,
    otherKey.privateKey
  );
  await assert.rejects(
    verifyFirebaseIdToken(forgedToken, projectId, { certs, nowEpochSec: now }),
    /signature/i
  );

  // 3. Expired token fails
  const expiredToken = signRs256Jwt(
    { alg: 'RS256', kid: 'kid-1', typ: 'JWT' },
    { ...validPayload, exp: now - 1 },
    privateKey
  );
  await assert.rejects(
    verifyFirebaseIdToken(expiredToken, projectId, { certs, nowEpochSec: now }),
    /expired/i
  );

  // 4. Wrong audience & wrong issuer fail
  const wrongAud = signRs256Jwt(
    { alg: 'RS256', kid: 'kid-1', typ: 'JWT' },
    { ...validPayload, aud: 'other-project' },
    privateKey
  );
  await assert.rejects(
    verifyFirebaseIdToken(wrongAud, projectId, { certs, nowEpochSec: now }),
    /audience/i
  );
  const wrongIss = signRs256Jwt(
    { alg: 'RS256', kid: 'kid-1', typ: 'JWT' },
    { ...validPayload, iss: 'https://securetoken.google.com/other-project' },
    privateKey
  );
  await assert.rejects(
    verifyFirebaseIdToken(wrongIss, projectId, { certs, nowEpochSec: now }),
    /issuer/i
  );

  // 5. alg: none rejected
  const noneToken = signRs256Jwt({ alg: 'none', kid: 'kid-1' }, validPayload, privateKey);
  await assert.rejects(
    verifyFirebaseIdToken(noneToken, projectId, { certs, nowEpochSec: now }),
    /algorithm/i
  );

  // 6. Bootstrap checks require ALL conditions (verified email + username + email match + exact case-sensitive UID)
  const fullPass = evaluateMasterBootstrapChecks(claims, {
    masterAdminUsername: 'northfoldadmin',
    masterAdminEmail: 'OWNER@example.org',
    masterAdminUid: 'UID_Master_CaseSensitive_01',
    databaseId: dbId,
  });
  assert.equal(fullPass.allServerChecksPassed, true);
  assert.equal(fullPass.firestoreDocPath, 'master_admins/UID_Master_CaseSensitive_01');
  assert.equal(fullPass.databaseId, dbId);

  // Missing UID pin MUST fail closed even when username & email match
  const noUidPin = evaluateMasterBootstrapChecks(claims, {
    masterAdminUsername: 'northfoldadmin',
    masterAdminEmail: 'owner@example.org',
    masterAdminUid: '',
    databaseId: dbId,
  });
  assert.equal(noUidPin.allServerChecksPassed, false);
  assert.equal(noUidPin.masterUidConfigured, false);
  assert.equal(noUidPin.masterUidMatches, false);

  // Case-sensitive UID mismatch MUST fail closed
  const wrongCaseUid = evaluateMasterBootstrapChecks(claims, {
    masterAdminUsername: 'northfoldadmin',
    masterAdminEmail: 'owner@example.org',
    masterAdminUid: 'uid_master_casesensitive_01',
    databaseId: dbId,
  });
  assert.equal(wrongCaseUid.allServerChecksPassed, false);
  assert.equal(wrongCaseUid.masterUidMatches, false);

  // Unverified email MUST fail closed
  const unverified = evaluateMasterBootstrapChecks(
    { ...claims, emailVerified: false },
    {
      masterAdminUsername: 'northfoldadmin',
      masterAdminEmail: 'owner@example.org',
      masterAdminUid: 'UID_Master_CaseSensitive_01',
      databaseId: dbId,
    }
  );
  assert.equal(unverified.allServerChecksPassed, false);
  assert.equal(unverified.masterEmailMatches, false);

  // Wrong MASTER_ADMIN_USERNAME MUST fail closed and never echo env value
  const wrongUsername = evaluateMasterBootstrapChecks(claims, {
    masterAdminUsername: 'secret-wrong-value',
    masterAdminEmail: 'secret-owner@example.org',
    masterAdminUid: 'secret-other-uid',
    databaseId: dbId,
  });
  assert.equal(wrongUsername.allServerChecksPassed, false);
  const serialized = JSON.stringify(wrongUsername);
  assert.equal(serialized.includes('secret-wrong-value'), false);
  assert.equal(serialized.includes('secret-owner@example.org'), false);
  assert.equal(serialized.includes('secret-other-uid'), false);

  // 7. Server-side clinicId validation & multi-tenant access policy
  assert.equal(normalizeAndValidateClinicId('Suraksha'), 'suraksha');
  assert.equal(normalizeAndValidateClinicId(' suniti '), 'suniti');
  assert.equal(normalizeAndValidateClinicId('../suraksha'), null);
  assert.equal(normalizeAndValidateClinicId('suniti/doctors'), null);
  assert.equal(normalizeAndValidateClinicId(''), null);
  assert.equal(normalizeAndValidateClinicId('a'.repeat(49)), null);
  assert.equal(assertValidClinicId('suniti'), 'suniti');
  assert.throws(() => assertValidClinicId('bad id'));

  assert.deepEqual(
    evaluateClinicAccessPolicy({
      role: 'clinic_admin',
      status: 'active',
      emailVerified: true,
      assignedClinicIds: ['suraksha'],
      clinicId: 'suniti',
      managementMode: 'SELF_MANAGED',
      ownerAuthorized: false,
    }),
    { allowed: false, clinicId: 'suniti', reason: 'clinic_not_assigned' }
  );
  assert.deepEqual(
    evaluateClinicAccessPolicy({
      role: 'clinic_admin',
      status: 'active',
      emailVerified: true,
      assignedClinicIds: ['suniti'],
      clinicId: 'suniti',
      managementMode: 'SELF_MANAGED',
      ownerAuthorized: false,
    }),
    { allowed: true, clinicId: 'suniti', reason: 'allowed_clinic_admin' }
  );
  assert.deepEqual(
    evaluateClinicAccessPolicy({
      role: 'master_admin',
      status: 'active',
      emailVerified: true,
      assignedClinicIds: [],
      clinicId: 'suraksha',
      managementMode: 'SELF_MANAGED',
      ownerAuthorized: true,
    }),
    { allowed: false, clinicId: 'suraksha', reason: 'self_managed_requires_owner' }
  );
  assert.deepEqual(
    evaluateClinicAccessPolicy({
      role: 'master_admin',
      status: 'active',
      emailVerified: true,
      assignedClinicIds: [],
      clinicId: 'suniti',
      managementMode: 'NORTHFOLD_MANAGED',
      ownerAuthorized: false,
    }),
    { allowed: false, clinicId: 'suniti', reason: 'northfold_authorization_required' }
  );
  assert.deepEqual(
    evaluateClinicAccessPolicy({
      role: 'master_admin',
      status: 'active',
      emailVerified: true,
      assignedClinicIds: [],
      clinicId: 'suniti',
      managementMode: 'NORTHFOLD_MANAGED',
      ownerAuthorized: true,
      authorizationScope: ['doctors'],
      requestedScope: 'bookings',
    }),
    { allowed: false, clinicId: 'suniti', reason: 'scope_not_authorized' }
  );
  assert.deepEqual(
    evaluateClinicAccessPolicy({
      role: 'master_admin',
      status: 'active',
      emailVerified: true,
      assignedClinicIds: [],
      clinicId: 'suniti',
      managementMode: 'NORTHFOLD_MANAGED',
      ownerAuthorized: true,
      authorizationScope: ['doctors'],
      requestedScope: 'doctors',
    }),
    { allowed: true, clinicId: 'suniti', reason: 'allowed_master_authorized' }
  );

  console.log('ALL SERVER FIREBASE ID TOKEN & BOOTSTRAP TESTS PASSED');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
