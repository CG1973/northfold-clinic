import type { User } from 'firebase/auth';
import { doc, getDoc, type Firestore } from 'firebase/firestore';
import type {
  AuthorizedSessionRole,
  Clinic,
  ClinicAdmin,
  ManagementAuthorizationScope,
  ManagementMode,
  MasterAdmin,
} from '../types';

/**
 * Multi-Clinic Role-Based Authorization Service.
 *
 * SECURITY GUARANTEES:
 * - Roles are NEVER granted based on a browser-supplied email address or username.
 * - Entering "northfoldadmin" only maps to a Firebase Auth email on the server (when configured);
 *   privileges require a verified Firebase Auth session (emailVerified === true) AND a matching
 *   server-protected role document in `/master_admins/{uid}` or `/clinic_admins/{uid}`.
 * - No passwords, API keys, or private credentials are ever hardcoded or returned to the browser.
 * - Clinic Admins are strictly bound to their explicit `assignedClinicIds` list.
 */

export const MASTER_ADMIN_HANDLE = 'northfoldadmin';

export const GENERIC_PASSWORD_RESET_MESSAGE_EN =
  'If an authorized account matches those details, a password reset link has been sent to the registered email address.';

export const GENERIC_PASSWORD_RESET_MESSAGE_BN =
  'তথ্যগুলো অনুমোদিত অ্যাকাউন্টের সাথে মিললে নিবন্ধিত ইমেইলে পাসওয়ার্ড রিসেট লিঙ্ক পাঠানো হয়েছে।';

export const EMPTY_SESSION_ROLE: AuthorizedSessionRole = Object.freeze({
  isAuthenticated: false,
  uid: null,
  role: null,
  assignedClinicIds: [],
  verifiedByBackend: false,
  source: 'unauthenticated',
});

export interface RoleAuthorizationService {
  resolveSessionRole(uid: string | null): Promise<AuthorizedSessionRole>;
  getMasterAdminRecord(uid: string): Promise<MasterAdmin | null>;
  getClinicAdminRecord(uid: string): Promise<ClinicAdmin | null>;
  assignClinicAdmin(input: {
    uid: string;
    email: string;
    displayName?: string;
    assignedClinicIds: string[];
  }): Promise<void>;
  revokeClinicAdminAccess(uid: string, clinicId: string): Promise<void>;
}

const USER_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{1,63}$/i;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function isValidAdminUserId(raw: string): boolean {
  return USER_ID_PATTERN.test(raw.trim());
}

export function isValidEmailAddress(raw: string): boolean {
  return EMAIL_PATTERN.test(raw.trim());
}

export function validatePasswordResetInput(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return 'Please enter your User ID or registered email address.';
  }
  if (trimmed.length > 160) {
    return 'Input is too long.';
  }
  if (trimmed.includes('@')) {
    return isValidEmailAddress(trimmed)
      ? null
      : 'Please enter a valid registered email address.';
  }
  return isValidAdminUserId(trimmed)
    ? null
    : 'Please enter a valid User ID or registered email address.';
}

/**
 * Pure policy check: verifies whether an already-verified session may access platform-wide
 * Master Admin controls. Always returns false when `verifiedByBackend` is false, email is
 * unverified, or status is not `'active'`.
 */
export function canManagePlatform(session: AuthorizedSessionRole): boolean {
  return (
    session.isAuthenticated &&
    session.verifiedByBackend &&
    session.emailVerified === true &&
    session.status === 'active' &&
    session.role === 'master_admin'
  );
}

/**
 * Pure policy check: verifies whether an already-verified session may administer a specific
 * clinicId. Clinic Admins are strictly restricted to their explicitly assigned clinic IDs.
 */
export function canAccessClinic(
  session: AuthorizedSessionRole,
  clinicId: string
): boolean {
  if (
    !session.isAuthenticated ||
    !session.verifiedByBackend ||
    session.emailVerified !== true ||
    session.status !== 'active' ||
    !clinicId
  ) {
    return false;
  }
  if (session.role === 'master_admin') {
    return true;
  }
  if (session.role === 'clinic_admin') {
    return session.assignedClinicIds.includes(clinicId);
  }
  return false;
}

const CLINIC_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,47}$/;

/**
 * Verifies two clinic identifiers match strictly after lowercase trimming.
 * Rejects malformed identifiers and never treats empty strings as equal.
 */
export function assertClinicIdMatch(
  expectedClinicId: string | null | undefined,
  candidateClinicId: string | null | undefined
): boolean {
  const expected = (expectedClinicId || '').trim().toLowerCase();
  const candidate = (candidateClinicId || '').trim().toLowerCase();
  if (!expected || !candidate) return false;
  if (!CLINIC_ID_PATTERN.test(expected) || !CLINIC_ID_PATTERN.test(candidate)) {
    return false;
  }
  return expected === candidate;
}

/**
 * Safe default: clinics without explicit NORTHFOLD_MANAGED configuration are SELF_MANAGED.
 */
export function isSelfManagedClinic(
  clinic: Pick<Clinic, 'managementService'> | null | undefined
): boolean {
  const mode: ManagementMode = clinic?.managementService?.mode ?? 'SELF_MANAGED';
  return mode !== 'NORTHFOLD_MANAGED';
}

/**
 * Returns true ONLY when a clinic has selected NORTHFOLD_MANAGED AND its owner explicitly
 * authorized Northfold operations (and, when specified, granted the requested scope).
 */
export function isNorthfoldAuthorizedForClinic(
  clinic: Pick<Clinic, 'managementService'> | null | undefined,
  scope?: ManagementAuthorizationScope
): boolean {
  const service = clinic?.managementService;
  if (!service || service.mode !== 'NORTHFOLD_MANAGED' || service.ownerAuthorized !== true) {
    return false;
  }
  if (!scope) return true;
  return Array.isArray(service.authorizationScope) && service.authorizationScope.includes(scope);
}

/**
 * Returns true ONLY for a verified, active clinic owner assigned to this exact clinicId.
 * If clinic.ownerUid is set, it must also match session.uid exactly (case-sensitive).
 */
export function isClinicOwner(
  session: AuthorizedSessionRole,
  clinic: Pick<Clinic, 'clinicId' | 'ownerUid'> | null | undefined
): boolean {
  if (!clinic || !clinic.clinicId) return false;
  if (
    !session.isAuthenticated ||
    !session.verifiedByBackend ||
    session.emailVerified !== true ||
    session.status !== 'active' ||
    session.role !== 'clinic_admin' ||
    session.isOwner !== true ||
    !session.uid
  ) {
    return false;
  }
  if (!session.assignedClinicIds.includes(clinic.clinicId)) {
    return false;
  }
  if (clinic.ownerUid && clinic.ownerUid !== session.uid) {
    return false;
  }
  return true;
}

/**
 * Only the clinic owner can switch SELF_MANAGED <-> NORTHFOLD_MANAGED or grant/revoke
 * Master Admin operational authorization. Master Admin cannot self-authorize.
 */
export function canOwnerAuthorizeService(
  session: AuthorizedSessionRole,
  clinic: Pick<Clinic, 'clinicId' | 'ownerUid'> | null | undefined
): boolean {
  return isClinicOwner(session, clinic);
}

/**
 * Master Admin operational access to clinic data (doctors, schedules, capacity, bookings, settings)
 * is strictly blocked unless the clinic is NORTHFOLD_MANAGED AND explicitly owner-authorized.
 */
export function canMasterOperateClinic(
  session: AuthorizedSessionRole,
  clinic: Pick<Clinic, 'clinicId' | 'managementService'> | null | undefined,
  scope?: ManagementAuthorizationScope
): boolean {
  if (!clinic || !canManagePlatform(session)) return false;
  return isNorthfoldAuthorizedForClinic(clinic, scope);
}

/**
 * Combined operational data access check for clinic-scoped CRUD.
 * - Assigned clinic admin / owner: allowed strictly for their own clinicId.
 * - Master Admin: allowed ONLY when NORTHFOLD_MANAGED + explicit owner authorization (+ scope).
 */
export function canOperateClinicData(
  session: AuthorizedSessionRole,
  clinic: Pick<Clinic, 'clinicId' | 'managementService'> | null | undefined,
  scope?: ManagementAuthorizationScope
): boolean {
  if (!clinic || !clinic.clinicId) return false;
  if (session.role === 'clinic_admin') {
    return canAccessClinic(session, clinic.clinicId);
  }
  if (session.role === 'master_admin') {
    return canMasterOperateClinic(session, clinic, scope);
  }
  return false;
}

/**
 * Platform governance billing check: only verified Master Admin may edit service charges
 * or payment statuses; clinic owners cannot modify their own billing fields.
 */
export function canManagePlatformBilling(session: AuthorizedSessionRole): boolean {
  return canManagePlatform(session);
}

/**
 * Resolves a Firebase Auth user's role exclusively from server-protected Firestore role documents
 * (`/master_admins/{uid}` and `/clinic_admins/{uid}`).
 *
 * SECURITY:
 * - Never trusts user email strings, display names, or localStorage flags.
 * - Requires `user.emailVerified === true` (matching Firestore Security Rules).
 * - Suspended or revoked role documents yield `verifiedByBackend: false` and `role: null`.
 */
const SAFE_ERROR_CODE_PATTERN = /^[a-z0-9/_-]{2,64}$/i;

/**
 * Extracts a safe, non-sensitive Firestore/Firebase error code (e.g. "permission-denied")
 * without exposing raw messages, credentials, or stack traces.
 */
export function extractFirestoreErrorCode(err: unknown): string {
  if (err && typeof err === 'object' && 'code' in err) {
    const raw = (err as { code?: unknown }).code;
    if (typeof raw === 'string') {
      const normalized = raw.trim().replace(/^firestore\//i, '').toLowerCase();
      if (SAFE_ERROR_CODE_PATTERN.test(normalized)) {
        return normalized;
      }
    }
  }
  return 'unknown-error';
}

/**
 * Returns a concise, actionable explanation for a non-sensitive Master Admin role read error code.
 */
export function formatRoleReadErrorHint(
  code: string | undefined,
  databaseId: string
): string | null {
  if (!code) return null;
  if (code === 'permission-denied') {
    return `Firestore read blocked (${code}). Ensure firestore.rules with match /master_admins/{adminUid} allow get is published to database ${databaseId}.`;
  }
  if (code === 'doc-not-found') {
    return `Document not found (${code}) at this UID in database ${databaseId}.`;
  }
  if (code === 'invalid-role-fields') {
    return `Document exists, but fields must match exact lowercase strings role: "master_admin" and status: "active" (${code}).`;
  }
  return `Firestore read error (${code}) on database ${databaseId}.`;
}

export async function resolveFirebaseSessionRole(
  user: User | null,
  db: Firestore
): Promise<AuthorizedSessionRole> {
  if (!user) return EMPTY_SESSION_ROLE;

  const base: AuthorizedSessionRole = {
    isAuthenticated: true,
    uid: user.uid,
    role: null,
    assignedClinicIds: [],
    verifiedByBackend: false,
    source: 'firestore_registry',
    email: user.email,
    emailVerified: Boolean(user.emailVerified),
  };

  // Require verified email before trusting any role assignment (mirrors firestore.rules)
  if (!user.emailVerified) {
    return base;
  }

  let masterReadError: string | undefined;

  // 1. Check `/master_admins/{uid}` (strictly non-writable from client browsers)
  try {
    const masterSnap = await getDoc(doc(db, 'master_admins', user.uid));
    if (masterSnap.exists()) {
      const data = masterSnap.data() as Partial<MasterAdmin>;
      if (data.role === 'master_admin' && data.status === 'active') {
        let assignedClinicIds: string[] = [];
        let isOwner = false;
        try {
          const clinicAdminSnap = await getDoc(doc(db, 'clinic_admins', user.uid));
          if (clinicAdminSnap.exists()) {
            const cData = clinicAdminSnap.data() as Partial<ClinicAdmin>;
            if (cData.role === 'clinic_admin' && cData.status === 'active' && Array.isArray(cData.assignedClinicIds)) {
              assignedClinicIds = cData.assignedClinicIds.filter(
                (id): id is string => typeof id === 'string' && id.length > 0
              );
              isOwner = cData.isOwner === true;
            }
          }
        } catch {
          // Non-fatal: user remains a verified master_admin without clinic_admin assignment.
        }
        return {
          ...base,
          role: 'master_admin',
          username: typeof data.username === 'string' ? data.username : undefined,
          assignedClinicIds,
          isOwner,
          verifiedByBackend: true,
          status: 'active',
        };
      }
      if (data.role === 'master_admin' && (data.status === 'suspended' || data.status === 'revoked')) {
        return { ...base, status: data.status };
      }
      masterReadError = 'invalid-role-fields';
    } else {
      masterReadError = 'doc-not-found';
    }
  } catch (err) {
    // Permission denied, unavailable, or collection absent — fail closed and keep error code
    masterReadError = extractFirestoreErrorCode(err);
  }

  // 2. Check `/clinic_admins/{uid}` (writable only by verified Master Admin per firestore.rules)
  try {
    const clinicAdminSnap = await getDoc(doc(db, 'clinic_admins', user.uid));
    if (clinicAdminSnap.exists()) {
      const data = clinicAdminSnap.data() as Partial<ClinicAdmin>;
      const assigned = Array.isArray(data.assignedClinicIds)
        ? data.assignedClinicIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
        : [];
      if (data.role === 'clinic_admin' && data.status === 'active' && assigned.length > 0) {
        return {
          ...base,
          role: 'clinic_admin',
          username: typeof data.username === 'string' ? data.username : undefined,
          assignedClinicIds: assigned,
          isOwner: data.isOwner === true,
          verifiedByBackend: true,
          status: 'active',
        };
      }
      if (data.role === 'clinic_admin' && (data.status === 'suspended' || data.status === 'revoked')) {
        return { ...base, status: data.status };
      }
    }
  } catch {
    // Permission denied or collection absent — fail closed
  }

  return masterReadError ? { ...base, roleReadError: masterReadError } : base;
}

export interface AuthSetupStatus {
  masterUsernameConfigured: boolean;
  masterUsernameMatchesExpected: boolean;
  masterEmailMappingConfigured: boolean;
  masterUidConfigured: boolean;
  legacyAdminMappingConfigured: boolean;
  clinicDirectoryConfigured: boolean;
  databaseId: string;
  projectId: string;
}

export interface MasterBootstrapCheckResult {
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

export type MasterBootstrapCheckStatus =
  | 'verified'
  | 'backend_unavailable'
  | 'denied'
  | 'error';

export interface MasterBootstrapCheckOutcome {
  status: MasterBootstrapCheckStatus;
  httpStatus: number | null;
  result: MasterBootstrapCheckResult | null;
  error: string | null;
}

export function isStaticHostingApiUnavailable(
  contentType: string,
  httpStatus: number,
  bodyText = ''
): boolean {
  const ct = contentType.toLowerCase();
  const isJson = ct.includes('application/json');
  if (isJson) return false;
  // Netlify static hosting intercepts POST requests to non-form routes with
  // HTTP 400 text/plain "Bad request, missing form".
  if (
    httpStatus === 400 &&
    ct.includes('text/plain') &&
    bodyText.toLowerCase().includes('bad request, missing form')
  ) {
    return true;
  }
  // Only SPA rewrite (200 HTML) or missing static route (404/405) indicates no backend API.
  // Never treat 401, 403, 429, or 5xx responses as unavailable.
  return httpStatus === 200 || httpStatus === 404 || httpStatus === 405;
}

/**
 * Classifies the response from `/api/auth/master/bootstrap-check`.
 *
 * SECURITY INVARIANTS:
 * - HTTP 401 or 403 ALWAYS resolves to `'denied'` (even if body is not JSON).
 * - HTTP 5xx / 429 / malformed JSON resolves to `'error'` (fail-closed).
 * - Only non-JSON 200/404/405 (or Netlify's static POST 400 "Bad request, missing form") resolves to `'backend_unavailable'`.
 */
export function classifyMasterBootstrapResponse(input: {
  ok: boolean;
  httpStatus: number;
  contentType: string;
  data: unknown;
  bodyText?: string;
}): MasterBootstrapCheckOutcome {
  const { ok, httpStatus, contentType, data, bodyText = '' } = input;

  if (httpStatus === 401 || httpStatus === 403) {
    const errMsg =
      data && typeof data === 'object' && typeof (data as { error?: unknown }).error === 'string'
        ? (data as { error: string }).error
        : 'Server rejected Master Admin authorization.';
    return {
      status: 'denied',
      httpStatus,
      result:
        data && typeof data === 'object' && typeof (data as { tokenVerified?: unknown }).tokenVerified === 'boolean'
          ? (data as MasterBootstrapCheckResult)
          : null,
      error: errMsg,
    };
  }

  if (isStaticHostingApiUnavailable(contentType, httpStatus, bodyText)) {
    return {
      status: 'backend_unavailable',
      httpStatus,
      result: null,
      error: null,
    };
  }

  const isJson = contentType.toLowerCase().includes('application/json');
  if (!isJson) {
    return {
      status: 'error',
      httpStatus,
      result: null,
      error: 'Unexpected non-JSON response from verification server.',
    };
  }

  if (!ok) {
    const errMsg =
      data && typeof data === 'object' && typeof (data as { error?: unknown }).error === 'string'
        ? (data as { error: string }).error
        : 'Server verification failed.';
    return {
      status: 'error',
      httpStatus,
      result: null,
      error: errMsg,
    };
  }

  const parsed = data as Partial<MasterBootstrapCheckResult> | null;
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    typeof parsed.tokenVerified !== 'boolean' ||
    typeof parsed.allServerChecksPassed !== 'boolean'
  ) {
    return {
      status: 'error',
      httpStatus,
      result: null,
      error: 'Malformed verification response from server.',
    };
  }

  if (parsed.tokenVerified && parsed.allServerChecksPassed) {
    return {
      status: 'verified',
      httpStatus,
      result: parsed as MasterBootstrapCheckResult,
      error: null,
    };
  }

  return {
    status: 'denied',
    httpStatus,
    result: parsed as MasterBootstrapCheckResult,
    error: null,
  };
}

/**
 * Dual-layer Master Admin activation policy:
 * 1. ALWAYS requires verified active `/master_admins/{uid}` Firestore RBAC (`canManagePlatform`).
 * 2. When a backend API is reachable, ALWAYS requires `status === 'verified'` with valid server checks.
 * 3. Any real backend HTTP 401/403 (`'denied'`) or server/network `'error'` ALWAYS blocks access.
 * 4. Only `'backend_unavailable'` (static Firebase Hosting) may proceed using Firestore RBAC alone.
 */
export function canActivateMasterPortal(
  sessionRole: AuthorizedSessionRole,
  bootstrapOutcome: MasterBootstrapCheckOutcome | null
): boolean {
  if (!canManagePlatform(sessionRole)) {
    return false;
  }
  if (!bootstrapOutcome) {
    return false;
  }
  if (bootstrapOutcome.status === 'verified') {
    return (
      bootstrapOutcome.result?.tokenVerified === true &&
      bootstrapOutcome.result?.allServerChecksPassed === true
    );
  }
  if (bootstrapOutcome.status === 'backend_unavailable') {
    return true;
  }
  return false;
}

export async function fetchAuthSetupStatus(): Promise<AuthSetupStatus | null> {
  try {
    const res = await fetch('/api/auth/setup-status', {
      method: 'GET',
      cache: 'no-store',
    });
    const contentType = res.headers.get('content-type') || '';
    if (!res.ok || !contentType.toLowerCase().includes('application/json')) return null;
    return (await res.json()) as AuthSetupStatus;
  } catch {
    return null;
  }
}

export async function requestMasterBootstrapCheck(
  user: User
): Promise<MasterBootstrapCheckOutcome> {
  try {
    const idToken = await user.getIdToken();
    const res = await fetch('/api/auth/master/bootstrap-check', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${idToken}`,
      },
      cache: 'no-store',
    });
    const contentType = res.headers.get('content-type') || '';
    const isJson = contentType.toLowerCase().includes('application/json');
    const data = isJson ? await res.json().catch(() => null) : null;
    const bodyText = isJson ? '' : await res.text().catch(() => '');
    return classifyMasterBootstrapResponse({
      ok: res.ok,
      httpStatus: res.status,
      contentType,
      data,
      bodyText,
    });
  } catch (err) {
    return {
      status: 'error',
      httpStatus: null,
      result: null,
      error: err instanceof Error ? err.message : 'Unable to reach verification server.',
    };
  }
}

export async function resolveMasterLoginEmail(userId: string): Promise<string> {
  const res = await fetch('/api/auth/master/resolve-login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userId: userId.trim() }),
  });
  const contentType = res.headers.get('content-type') || '';
  const isJson = contentType.toLowerCase().includes('application/json');
  const bodyText = isJson ? '' : await res.text().catch(() => '');
  if (isStaticHostingApiUnavailable(contentType, res.status, bodyText) || !isJson) {
    throw new Error(
      'Custom User ID sign-in requires a backend server and is unavailable on static hosting. Please sign in with your registered verified email address or Google account.'
    );
  }
  const data = (await res.json().catch(() => ({}))) as { email?: string; error?: string };
  if (!res.ok || !data.email) {
    throw new Error(data.error || 'Invalid Master Admin User ID or password.');
  }
  return data.email;
}

export async function resolveClinicLoginEmail(
  clinicId: string,
  userId: string
): Promise<string> {
  const res = await fetch('/api/auth/clinic/resolve-login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      clinicId: clinicId.trim().toLowerCase(),
      userId: userId.trim(),
    }),
  });
  const contentType = res.headers.get('content-type') || '';
  const isJson = contentType.toLowerCase().includes('application/json');
  const bodyText = isJson ? '' : await res.text().catch(() => '');
  if (isStaticHostingApiUnavailable(contentType, res.status, bodyText) || !isJson) {
    throw new Error(
      'Custom User ID sign-in requires a backend server and is unavailable on static hosting. Please sign in with your registered verified email address or Google account.'
    );
  }
  const data = (await res.json().catch(() => ({}))) as { email?: string; error?: string };
  if (!res.ok || !data.email) {
    throw new Error(data.error || 'Invalid Clinic Admin User ID or password.');
  }
  return data.email;
}

export function mapFirebaseAuthError(err: unknown, lang: 'en' | 'bn'): string {
  const msg = err instanceof Error ? err.message : String(err || 'Authentication failed.');
  if (msg.includes('auth/operation-not-allowed')) {
    return lang === 'bn'
      ? 'Firebase Console-এ Email/Password Sign-In চালু নেই। Google Sign-In ব্যবহার করুন অথবা Firebase Authentication-এ Email/Password চালু করুন।'
      : 'Email/Password sign-in is not enabled in Firebase Console yet. Use Google Sign-In or enable Email/Password in Firebase Authentication.';
  }
  if (
    msg.includes('auth/invalid-credential') ||
    msg.includes('auth/wrong-password') ||
    msg.includes('auth/user-not-found')
  ) {
    return lang === 'bn'
      ? 'ভুল User ID / ইমেইল অথবা পাসওয়ার্ড।'
      : 'Invalid User ID / email or password.';
  }
  if (msg.includes('auth/too-many-requests')) {
    return lang === 'bn'
      ? 'অনেকবার ভুল চেষ্টা হয়েছে। কিছুক্ষণ অপেক্ষা করে আবার চেষ্টা করুন।'
      : 'Too many failed attempts. Please wait a few minutes and try again.';
  }
  if (msg.includes('auth/network-request-failed')) {
    return lang === 'bn'
      ? 'ইন্টারনেট সংযোগ পরীক্ষা করে আবার চেষ্টা করুন।'
      : 'Network error. Please check your internet connection and try again.';
  }
  if (msg.includes('auth/invalid-email')) {
    return lang === 'bn'
      ? 'সঠিক ইমেইল ঠিকানা দিন।'
      : 'Please enter a valid registered email address.';
  }
  return msg;
}

/**
 * Legacy inactive stub retained for backwards compatibility with Phase 1 imports.
 */
export const phase1InactiveRoleService: RoleAuthorizationService = {
  async resolveSessionRole(uid: string | null): Promise<AuthorizedSessionRole> {
    if (!uid) return EMPTY_SESSION_ROLE;
    return {
      isAuthenticated: true,
      uid,
      role: null,
      assignedClinicIds: [],
      verifiedByBackend: false,
      source: 'phase1_unactivated',
    };
  },

  async getMasterAdminRecord(_uid: string): Promise<MasterAdmin | null> {
    return null;
  },

  async getClinicAdminRecord(_uid: string): Promise<ClinicAdmin | null> {
    return null;
  },

  async assignClinicAdmin(): Promise<void> {
    throw new Error(
      'Clinic Admin role assignment requires a verified Master Admin session and deployed Firestore rules.'
    );
  },

  async revokeClinicAdminAccess(): Promise<void> {
    throw new Error(
      'Clinic Admin role revocation requires a verified Master Admin session and deployed Firestore rules.'
    );
  },
};
