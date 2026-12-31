import crypto from 'crypto';

export interface VerifiedFirebaseClaims {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  issuer: string;
  audience: string;
  issuedAt: number;
  expiresAt: number;
  authTime: number;
}

export interface MasterBootstrapEnv {
  masterAdminUsername?: string;
  masterAdminEmail?: string;
  masterAdminUid?: string;
  databaseId: string;
}

export interface MasterBootstrapEvaluation {
  tokenVerified: boolean;
  uid: string;
  emailVerified: boolean;
  masterUsernameConfigured: boolean;
  masterUsernameMatchesExpected: boolean;
  masterEmailConfigured: boolean;
  masterEmailMatches: boolean;
  masterUidConfigured: boolean;
  masterUidMatches: boolean;
  allServerChecksPassed: boolean;
  firestoreDocPath: string;
  databaseId: string;
}

const GOOGLE_SECURETOKEN_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

let cachedCerts: { map: Record<string, string>; expiresAtMs: number } | null = null;

function timingSafeTextEqual(aRaw: string, bRaw: string, caseSensitive: boolean): boolean {
  const aNorm = caseSensitive ? aRaw.trim() : aRaw.trim().toLowerCase();
  const bNorm = caseSensitive ? bRaw.trim() : bRaw.trim().toLowerCase();
  if (!aNorm || !bNorm) return false;
  const aHash = crypto.createHash('sha256').update(aNorm, 'utf8').digest();
  const bHash = crypto.createHash('sha256').update(bNorm, 'utf8').digest();
  return crypto.timingSafeEqual(aHash, bHash);
}

function decodeBase64UrlJson(segment: string): Record<string, unknown> {
  if (!/^[A-Za-z0-9_-]+$/.test(segment)) {
    throw new Error('Malformed token encoding.');
  }
  const decoded = Buffer.from(segment, 'base64url').toString('utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(decoded);
  } catch {
    throw new Error('Malformed Firebase ID token payload.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Malformed token payload.');
  }
  return parsed as Record<string, unknown>;
}

function parseMaxAgeSeconds(cacheControl: string | null): number {
  if (!cacheControl) return 3600;
  const match = cacheControl.match(/max-age=(\d+)/i);
  if (!match) return 3600;
  const sec = Number(match[1]);
  if (!Number.isFinite(sec) || sec <= 0) return 300;
  return Math.min(sec, 86_400);
}

async function fetchGooglePublicCerts(forceRefresh = false): Promise<Record<string, string>> {
  const now = Date.now();
  if (!forceRefresh && cachedCerts && cachedCerts.expiresAtMs > now) {
    return cachedCerts.map;
  }
  const res = await fetch(GOOGLE_SECURETOKEN_CERTS_URL, {
    method: 'GET',
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) {
    throw new Error('Unable to retrieve Firebase public signing certificates.');
  }
  const data = (await res.json()) as Record<string, unknown>;
  const clean: Record<string, string> = {};
  for (const [kid, pem] of Object.entries(data)) {
    if (typeof pem === 'string' && pem.includes('BEGIN CERTIFICATE')) {
      clean[kid] = pem;
    }
  }
  if (Object.keys(clean).length === 0) {
    throw new Error('Firebase signing certificate response was empty.');
  }
  const maxAgeSec = parseMaxAgeSeconds(res.headers.get('cache-control'));
  cachedCerts = {
    map: clean,
    expiresAtMs: now + maxAgeSec * 1000,
  };
  return clean;
}

/**
 * Cryptographically verifies a Firebase Authentication ID token (RS256 JWT)
 * against Google's official public x509 certificates for `securetoken@system.gserviceaccount.com`.
 *
 * Zero service account keys, zero IAM changes, zero external dependencies.
 */
export async function verifyFirebaseIdToken(
  rawToken: string,
  expectedProjectId: string,
  options?: { certs?: Record<string, string>; nowEpochSec?: number }
): Promise<VerifiedFirebaseClaims> {
  const token = rawToken.trim();
  if (!token || token.length > 8192) {
    throw new Error('Invalid Firebase ID token length.');
  }
  if (!expectedProjectId || !/^[a-z0-9-]+$/i.test(expectedProjectId)) {
    throw new Error('Server Firebase project ID is not configured.');
  }

  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new Error('Invalid Firebase ID token format.');
  }
  const [headerB64, payloadB64, sigB64] = parts;

  const header = decodeBase64UrlJson(headerB64);
  if (header.alg !== 'RS256') {
    throw new Error('Unsupported token signing algorithm.');
  }
  const kid = typeof header.kid === 'string' ? header.kid.trim() : '';
  if (!kid || kid.length > 128) {
    throw new Error('Missing token key identifier.');
  }

  const payload = decodeBase64UrlJson(payloadB64);
  const nowSec = options?.nowEpochSec ?? Math.floor(Date.now() / 1000);
  const clockSkewSec = 60;

  const expectedIssuer = `https://securetoken.google.com/${expectedProjectId}`;
  const iss = typeof payload.iss === 'string' ? payload.iss : '';
  const aud = typeof payload.aud === 'string' ? payload.aud : '';
  const sub = typeof payload.sub === 'string' ? payload.sub : '';
  const exp = typeof payload.exp === 'number' ? payload.exp : NaN;
  const iat = typeof payload.iat === 'number' ? payload.iat : NaN;
  const authTime = typeof payload.auth_time === 'number' ? payload.auth_time : NaN;

  if (iss !== expectedIssuer) {
    throw new Error('Token issuer mismatch.');
  }
  if (aud !== expectedProjectId) {
    throw new Error('Token audience mismatch.');
  }
  if (!sub || sub.length > 128) {
    throw new Error('Token subject (UID) is invalid.');
  }
  if (!Number.isFinite(exp) || exp <= nowSec) {
    throw new Error('Firebase ID token has expired.');
  }
  if (!Number.isFinite(iat) || iat > nowSec + clockSkewSec) {
    throw new Error('Token issued-at claim is invalid.');
  }
  if (!Number.isFinite(authTime) || authTime > nowSec + clockSkewSec) {
    throw new Error('Token auth_time claim is invalid.');
  }

  let certPem: string | undefined;
  if (options?.certs) {
    certPem = options.certs[kid];
  } else {
    let certs = await fetchGooglePublicCerts(false);
    certPem = certs[kid];
    if (!certPem) {
      certs = await fetchGooglePublicCerts(true);
      certPem = certs[kid];
    }
  }
  if (!certPem) {
    throw new Error('Token signing key is not recognized.');
  }

  const signature = Buffer.from(sigB64, 'base64url');
  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`, 'utf8');
  verifier.end();
  if (!verifier.verify(certPem, signature)) {
    throw new Error('Firebase ID token signature verification failed.');
  }

  const email = typeof payload.email === 'string' ? payload.email.trim() : null;
  const emailVerified = payload.email_verified === true;

  return {
    uid: sub,
    email,
    emailVerified,
    issuer: iss,
    audience: aud,
    issuedAt: iat,
    expiresAt: exp,
    authTime,
  };
}

/**
 * Evaluates strict first-time Master Admin bootstrap requirements using a
 * cryptographically verified Firebase ID token and server environment config.
 *
 * SECURITY:
 * - Never returns configured emails, usernames, UIDs, or secrets.
 * - Never grants master_admin solely from username or email address.
 * - Requires BOTH verified email match AND exact case-sensitive UID pin match.
 */
export function evaluateMasterBootstrapChecks(
  claims: VerifiedFirebaseClaims,
  env: MasterBootstrapEnv
): MasterBootstrapEvaluation {
  const rawUsername = (env.masterAdminUsername ?? '').trim();
  const rawEmail = (env.masterAdminEmail ?? '').trim();
  const rawUid = (env.masterAdminUid ?? '').trim();

  const masterUsernameConfigured = Boolean(rawUsername);
  const masterUsernameMatchesExpected =
    masterUsernameConfigured && timingSafeTextEqual(rawUsername, 'northfoldadmin', false);

  const masterEmailConfigured = Boolean(rawEmail);
  const masterEmailMatches =
    masterEmailConfigured &&
    Boolean(claims.email) &&
    claims.emailVerified &&
    timingSafeTextEqual(claims.email || '', rawEmail, false);

  const masterUidConfigured = Boolean(rawUid);
  const masterUidMatches =
    masterUidConfigured && timingSafeTextEqual(claims.uid, rawUid, true);

  const allServerChecksPassed =
    claims.emailVerified &&
    masterUsernameMatchesExpected &&
    masterEmailMatches &&
    masterUidMatches;

  return {
    tokenVerified: true,
    uid: claims.uid,
    emailVerified: claims.emailVerified,
    masterUsernameConfigured,
    masterUsernameMatchesExpected,
    masterEmailConfigured,
    masterEmailMatches,
    masterUidConfigured,
    masterUidMatches,
    allServerChecksPassed,
    firestoreDocPath: `master_admins/${claims.uid}`,
    databaseId: env.databaseId,
  };
}

export const SAFE_CLINIC_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,47}$/;

/**
 * Validates and normalizes a candidate clinic ID on the server.
 * Rejects path traversal, slashes, whitespace tricks, empty strings, and oversized inputs.
 */
export function normalizeAndValidateClinicId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const normalized = raw.trim().toLowerCase();
  if (!normalized || normalized.length > 48) return null;
  if (!SAFE_CLINIC_ID_PATTERN.test(normalized)) return null;
  return normalized;
}

/**
 * Strict server-side guard that returns a normalized clinic ID or throws.
 */
export function assertValidClinicId(raw: unknown): string {
  const valid = normalizeAndValidateClinicId(raw);
  if (!valid) {
    throw new Error('Invalid or malformed clinicId.');
  }
  return valid;
}

export interface ServerClinicAccessInput {
  role: 'master_admin' | 'clinic_admin' | null;
  status: 'active' | 'suspended' | 'revoked' | null;
  emailVerified: boolean;
  assignedClinicIds: string[];
  clinicId: unknown;
  managementMode: 'SELF_MANAGED' | 'NORTHFOLD_MANAGED';
  ownerAuthorized: boolean;
  authorizationScope?: string[];
  requestedScope?: string;
}

export interface ServerClinicAccessDecision {
  allowed: boolean;
  clinicId: string | null;
  reason:
    | 'allowed_clinic_admin'
    | 'allowed_master_authorized'
    | 'invalid_clinic_id'
    | 'email_unverified'
    | 'inactive_role'
    | 'clinic_not_assigned'
    | 'self_managed_requires_owner'
    | 'northfold_authorization_required'
    | 'scope_not_authorized'
    | 'unauthorized';
}

/**
 * Pure server-side authorization evaluator matching Firestore Security Rules semantics.
 * Never grants Master Admin operational access unless the clinic is NORTHFOLD_MANAGED
 * AND explicitly authorized by the clinic owner (and requested scope is authorized).
 */
export function evaluateClinicAccessPolicy(
  input: ServerClinicAccessInput
): ServerClinicAccessDecision {
  const clinicId = normalizeAndValidateClinicId(input.clinicId);
  if (!clinicId) {
    return { allowed: false, clinicId: null, reason: 'invalid_clinic_id' };
  }
  if (!input.emailVerified) {
    return { allowed: false, clinicId, reason: 'email_unverified' };
  }
  if (input.status !== 'active' || !input.role) {
    return { allowed: false, clinicId, reason: 'inactive_role' };
  }

  if (input.role === 'clinic_admin') {
    const normalizedAssigned = input.assignedClinicIds
      .map((id) => normalizeAndValidateClinicId(id))
      .filter((id): id is string => id !== null);
    if (!normalizedAssigned.includes(clinicId)) {
      return { allowed: false, clinicId, reason: 'clinic_not_assigned' };
    }
    return { allowed: true, clinicId, reason: 'allowed_clinic_admin' };
  }

  if (input.role === 'master_admin') {
    if (input.managementMode !== 'NORTHFOLD_MANAGED') {
      return { allowed: false, clinicId, reason: 'self_managed_requires_owner' };
    }
    if (!input.ownerAuthorized) {
      return { allowed: false, clinicId, reason: 'northfold_authorization_required' };
    }
    if (input.requestedScope) {
      const scopes = Array.isArray(input.authorizationScope) ? input.authorizationScope : [];
      if (!scopes.includes(input.requestedScope)) {
        return { allowed: false, clinicId, reason: 'scope_not_authorized' };
      }
    }
    return { allowed: true, clinicId, reason: 'allowed_master_authorized' };
  }

  return { allowed: false, clinicId, reason: 'unauthorized' };
}
