import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildTenantDoctorPayload } from './tenantDoctorService';

function extractRuleHasOnlyKeys(rules: string, fnName: string): string[] {
  const re = new RegExp(
    `function\\s+${fnName}\\([^)]*\\)\\s*\\{[\\s\\S]*?keys\\(\\)\\.hasOnly\\(\\[([\\s\\S]*?)\\]\\)`
  );
  const match = rules.match(re);
  assert.ok(match, `Could not find hasOnly allowlist for ${fnName} in firestore.rules`);
  return Array.from(match[1].matchAll(/'([^']+)'/g)).map((m) => m[1]);
}

function assertKeysInAllowlist(
  label: string,
  obj: Record<string, unknown>,
  allowlist: readonly string[]
): void {
  const allowed = new Set(allowlist);
  for (const key of Object.keys(obj)) {
    assert.ok(
      allowed.has(key),
      `${label} emitted unexpected field "${key}" not allowed by firestore.rules`
    );
  }
}

async function run() {
  const rules = fs.readFileSync('firestore.rules', 'utf8');
  const fakeTs = { _fakeTimestamp: true };
  const tenantClinic = { clinicId: 'suniti', slug: 'suniti', isLegacyRoot: false };
  const legacyClinic = { clinicId: 'suraksha', slug: 'suraksha', isLegacyRoot: true };

  // 1. Tenant create payload strictly matches isValidTenantDoctor
  const created = buildTenantDoctorPayload(
    tenantClinic,
    {
      name: 'Dr. Suniti Roy',
      specialty: 'General Medicine',
      qualifications: 'MBBS, MD',
      chamberSummary: 'Mon, Wed, Fri — 5 PM to 8 PM',
      displayOrder: 1,
      isActive: true,
    },
    'create',
    fakeTs
  );
  assertKeysInAllowlist(
    'tenant.doctor.create',
    created.payload,
    extractRuleHasOnlyKeys(rules, 'isValidTenantDoctor')
  );
  assert.equal(created.payload.clinicId, 'suniti');
  assert.equal(created.payload.nameBn, 'Dr. Suniti Roy');
  assert.equal(created.payload.specialtyBn, 'General Medicine');
  assert.equal(created.payload.createdAt, fakeTs);
  assert.equal(created.payload.updatedAt, fakeTs);
  assert.equal(created.payload.isActive, true);

  // 2. Tenant update payload omits createdAt
  const updated = buildTenantDoctorPayload(
    tenantClinic,
    {
      doctorId: created.doctorId,
      name: 'Dr. Suniti Roy',
      nameBn: 'ডাঃ সুনীতি রায়',
      specialty: 'Medicine',
      specialtyBn: 'মেডিসিন',
      qualifications: 'MBBS, MD',
      displayOrder: 2,
      isActive: false,
    },
    'update',
    fakeTs
  );
  assertKeysInAllowlist(
    'tenant.doctor.update',
    updated.payload,
    extractRuleHasOnlyKeys(rules, 'isValidTenantDoctor')
  );
  assert.equal('createdAt' in updated.payload, false);
  assert.equal(updated.payload.isActive, false);
  assert.equal(updated.payload.displayOrder, 2);

  // 3. Legacy root doctor payload omits clinicId and matches isValidDoctor
  const legacyDoc = buildTenantDoctorPayload(
    legacyClinic,
    {
      name: 'Dr. Test Legacy',
      specialty: 'Cardiology',
      qualifications: 'MBBS, DM',
    },
    'create',
    fakeTs
  );
  assertKeysInAllowlist(
    'legacy.doctor.create',
    legacyDoc.payload,
    extractRuleHasOnlyKeys(rules, 'isValidDoctor')
  );
  assert.equal('clinicId' in legacyDoc.payload, false);

  // 4. Short/invalid fields fail cleanly
  assert.throws(() =>
    buildTenantDoctorPayload(tenantClinic, { name: 'A', specialty: 'Med', qualifications: 'MBBS' }, 'create', fakeTs)
  );
  assert.throws(() =>
    buildTenantDoctorPayload(tenantClinic, { name: 'Dr. AB', specialty: 'M', qualifications: 'MBBS' }, 'create', fakeTs)
  );
  assert.throws(() =>
    buildTenantDoctorPayload(tenantClinic, { name: 'Dr. AB', specialty: 'Med', qualifications: 'M' }, 'create', fakeTs)
  );

  console.log('ALL TENANT DOCTOR SERVICE TESTS PASSED');
  process.exit(0);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
