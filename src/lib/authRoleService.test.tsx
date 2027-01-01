import assert from 'node:assert/strict';
import fs from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  assertClinicIdMatch,
  canAccessClinic,
  canActivateMasterPortal,
  canManagePlatform,
  canManagePlatformBilling,
  canMasterOperateClinic,
  canOperateClinicData,
  canOwnerAuthorizeService,
  classifyMasterBootstrapResponse,
  EMPTY_SESSION_ROLE,
  extractFirestoreErrorCode,
  formatRoleReadErrorHint,
  GENERIC_PASSWORD_RESET_MESSAGE_BN,
  GENERIC_PASSWORD_RESET_MESSAGE_EN,
  isClinicOwner,
  isNorthfoldAuthorizedForClinic,
  isSelfManagedClinic,
  isStaticHostingApiUnavailable,
  isValidAdminUserId,
  isValidEmailAddress,
  MASTER_ADMIN_HANDLE,
  validatePasswordResetInput,
} from './authRoleService';
import { resolveClinicSyncBySlug } from './clinicConfig';
import { buildRoutePath, parseRouteFromPathname } from './routeUtils';
import type { AuthorizedSessionRole } from '../types';

function makeSession(overrides: Partial<AuthorizedSessionRole>): AuthorizedSessionRole {
  return {
    isAuthenticated: true,
    uid: 'uid-test-1234',
    role: null,
    assignedClinicIds: [],
    verifiedByBackend: false,
    source: 'firestore_registry',
    email: 'user@example.com',
    emailVerified: true,
    status: 'active',
    ...overrides,
  };
}

async function run() {
  // 1. Master Admin handle constant (identifier only, never a password or credential)
  assert.equal(MASTER_ADMIN_HANDLE, 'northfoldadmin');

  // 2. Policy checks: unauthenticated & unverified MUST fail closed
  assert.equal(canManagePlatform(EMPTY_SESSION_ROLE), false);
  assert.equal(canAccessClinic(EMPTY_SESSION_ROLE, 'suraksha'), false);
  assert.equal(canAccessClinic(EMPTY_SESSION_ROLE, 'suniti'), false);

  // Spoofed/unverified Master Admin session MUST fail closed
  assert.equal(
    canManagePlatform(
      makeSession({
        role: 'master_admin',
        emailVerified: false,
        verifiedByBackend: true,
        status: 'active',
      })
    ),
    false
  );
  assert.equal(
    canManagePlatform(
      makeSession({
        role: 'master_admin',
        emailVerified: true,
        verifiedByBackend: false,
        status: 'active',
      })
    ),
    false
  );
  assert.equal(
    canManagePlatform(
      makeSession({
        role: 'master_admin',
        emailVerified: true,
        verifiedByBackend: true,
        status: 'suspended',
      })
    ),
    false
  );
  assert.equal(
    canManagePlatform(
      makeSession({
        role: 'master_admin',
        emailVerified: true,
        verifiedByBackend: true,
        status: 'revoked',
      })
    ),
    false
  );

  // Verified active Master Admin can manage platform & clinics
  const verifiedMaster = makeSession({
    role: 'master_admin',
    username: 'northfoldadmin',
    emailVerified: true,
    verifiedByBackend: true,
    status: 'active',
  });
  assert.equal(canManagePlatform(verifiedMaster), true);
  assert.equal(canAccessClinic(verifiedMaster, 'suraksha'), true);
  assert.equal(canAccessClinic(verifiedMaster, 'suniti'), true);
  assert.equal(canAccessClinic(verifiedMaster, ''), false);

  // 3. Cross-clinic isolation: Clinic A admin MUST NOT access Clinic B or Master Platform
  const sunitiAdmin = makeSession({
    role: 'clinic_admin',
    assignedClinicIds: ['suniti'],
    emailVerified: true,
    verifiedByBackend: true,
    status: 'active',
  });
  assert.equal(canManagePlatform(sunitiAdmin), false);
  assert.equal(canAccessClinic(sunitiAdmin, 'suniti'), true);
  assert.equal(canAccessClinic(sunitiAdmin, 'suraksha'), false);
  assert.equal(canAccessClinic(sunitiAdmin, 'other-clinic'), false);

  const surakshaAdmin = makeSession({
    role: 'clinic_admin',
    assignedClinicIds: ['suraksha'],
    emailVerified: true,
    verifiedByBackend: true,
    status: 'active',
  });
  assert.equal(canManagePlatform(surakshaAdmin), false);
  assert.equal(canAccessClinic(surakshaAdmin, 'suraksha'), true);
  assert.equal(canAccessClinic(surakshaAdmin, 'suniti'), false);

  // Suspended / unverified Clinic Admin MUST fail closed
  assert.equal(
    canAccessClinic(
      makeSession({
        role: 'clinic_admin',
        assignedClinicIds: ['suniti'],
        emailVerified: false,
        verifiedByBackend: true,
        status: 'active',
      }),
      'suniti'
    ),
    false
  );
  assert.equal(
    canAccessClinic(
      makeSession({
        role: 'clinic_admin',
        assignedClinicIds: ['suniti'],
        emailVerified: true,
        verifiedByBackend: true,
        status: 'revoked',
      }),
      'suniti'
    ),
    false
  );

  // Empty assignedClinicIds grants nothing
  assert.equal(
    canAccessClinic(
      makeSession({
        role: 'clinic_admin',
        assignedClinicIds: [],
        emailVerified: true,
        verifiedByBackend: true,
        status: 'active',
      }),
      'suniti'
    ),
    false
  );

  // 4. Input validators & non-enumerating password reset messaging
  assert.equal(isValidAdminUserId('northfoldadmin'), true);
  assert.equal(isValidAdminUserId('suniti.admin_01'), true);
  assert.equal(isValidAdminUserId('a'), false);
  assert.equal(isValidAdminUserId('bad user!'), false);
  assert.equal(isValidEmailAddress('admin@clinic.example'), true);
  assert.equal(isValidEmailAddress('not-an-email'), false);

  assert.equal(validatePasswordResetInput('northfoldadmin'), null);
  assert.equal(validatePasswordResetInput('admin@clinic.example'), null);
  assert.ok(validatePasswordResetInput('') !== null);
  assert.ok(validatePasswordResetInput('bad@') !== null);
  assert.ok(validatePasswordResetInput('a'.repeat(161)) !== null);
  assert.ok(GENERIC_PASSWORD_RESET_MESSAGE_EN.toLowerCase().includes('if an authorized account'));
  assert.ok(GENERIC_PASSWORD_RESET_MESSAGE_BN.includes('অনুমোদিত'));

  // 5. Route parsing & building for separate Master Admin and Clinic Admin portals
  const masterRoute = parseRouteFromPathname('/master');
  assert.deepEqual(masterRoute, { view: 'master-placeholder' });
  assert.equal(buildRoutePath(masterRoute), '/master');
  assert.deepEqual(parseRouteFromPathname('/', '#/master'), { view: 'master-placeholder' });

  const sunitiAdminRoute = parseRouteFromPathname('/c/suniti/admin');
  assert.deepEqual(sunitiAdminRoute, { view: 'clinic-admin-login', clinicSlug: 'suniti' });
  assert.equal(buildRoutePath(sunitiAdminRoute), '/c/suniti/admin');
  assert.deepEqual(parseRouteFromPathname('/', '#/c/suniti/admin'), {
    view: 'clinic-admin-login',
    clinicSlug: 'suniti',
  });

  const sunitiAdminDash = parseRouteFromPathname('/c/suniti/admin/dashboard');
  assert.deepEqual(sunitiAdminDash, {
    view: 'clinic-admin-dashboard',
    clinicSlug: 'suniti',
  });
  assert.equal(buildRoutePath(sunitiAdminDash), '/c/suniti/admin/dashboard');

  const surakshaAdminRoute = parseRouteFromPathname('/c/suraksha/admin');
  assert.deepEqual(surakshaAdminRoute, {
    view: 'clinic-admin-login',
    clinicSlug: 'suraksha',
  });
  assert.equal(buildRoutePath(surakshaAdminRoute), '/c/suraksha/admin');

  // Legacy /admin route preserved
  assert.deepEqual(parseRouteFromPathname('/admin'), { view: 'admin-login' });
  assert.deepEqual(parseRouteFromPathname('/admin/dashboard'), {
    view: 'admin-dashboard',
  });

  // 6. SSR isolation checks on MasterAdminPortal & ClinicAdminPortal (no Suraksha leakage on Suniti)
  const mkWindow = (pathname: string, hash = '') => ({
    location: {
      pathname,
      hash,
      search: '',
      hostname: 'localhost',
      origin: 'http://localhost:3000',
      href: `http://localhost:3000${pathname}${hash}`,
    },
    history: { replaceState() {}, pushState() {} },
    addEventListener() {},
    removeEventListener() {},
    scrollTo() {},
    atob: globalThis.atob.bind(globalThis),
    btoa: globalThis.btoa.bind(globalThis),
  });
  (globalThis as Record<string, unknown>).window = mkWindow('/c/suniti/admin');
  (globalThis as Record<string, unknown>).document = {
    title: '',
    documentElement: { style: { setProperty() {} } },
    createElement() {
      return {};
    },
  };
  (globalThis as Record<string, unknown>).localStorage = {
    getItem() {
      return 'en';
    },
    setItem() {},
  };

  const { MasterAdminPortal } = await import('../components/MasterAdminPortal');
  const { ClinicAdminPortal } = await import('../components/ClinicAdminPortal');

  const masterHtml = renderToStaticMarkup(
    <MasterAdminPortal lang="en" onToggleLang={() => {}} onBack={() => {}} />
  );
  assert.ok(masterHtml.includes('Master Admin Portal'));
  assert.ok(masterHtml.includes('northfoldadmin'));
  assert.equal(masterHtml.includes('Surokkha'), false);

  const sunitiClinic = resolveClinicSyncBySlug('suniti');
  assert.ok(sunitiClinic);
  const sunitiAdminHtml = renderToStaticMarkup(
    <ClinicAdminPortal
      clinic={sunitiClinic}
      lang="en"
      onToggleLang={() => {}}
      onBackToClinic={() => {}}
    />
  );
  assert.ok(sunitiAdminHtml.includes('Suniti Polyclinic'));
  assert.equal(sunitiAdminHtml.includes('Surokkha'), false);
  assert.equal(sunitiAdminHtml.includes('7003198854'), false);
  assert.equal(sunitiAdminHtml.includes('northfoldadmin'), false);

  // 7. Static security scan across auth source files (no hardcoded passwords or secret literals)
  const filesToScan = [
    'src/lib/authRoleService.ts',
    'src/components/MasterAdminPortal.tsx',
    'src/components/ClinicAdminPortal.tsx',
    'src/components/AdminLogin.tsx',
    'server.ts',
  ];
  const forbiddenSecretPatterns: RegExp[] = [
    /password\s*[:=]\s*['"`][^'"`]{4,}['"`]/i,
    /passcode\s*[:=]\s*['"`][^'"`]{4,}['"`]/i,
    /chayan\.sg@gmail\.com/i,
    /BEGIN PRIVATE KEY/,
    /AIza[0-9A-Za-z\-_]{20,}/,
  ];
  for (const file of filesToScan) {
    const content = fs.readFileSync(file, 'utf8');
    for (const pattern of forbiddenSecretPatterns) {
      assert.equal(
        pattern.test(content),
        false,
        `Security scan failed in ${file}: matched forbidden pattern ${pattern}`
      );
    }
  }

  // 8. Static verification that firestore.rules contains strict multi-clinic RBAC locks
  const rules = fs.readFileSync('firestore.rules', 'utf8');
  assert.ok(rules.includes('function isMasterAdmin()'));
  assert.ok(rules.includes('function isClinicAdminFor(clinicId)'));
  assert.ok(rules.includes('function canAdministerClinic(clinicId)'));
  assert.ok(rules.includes('match /master_admins/{adminUid}'));
  assert.ok(rules.includes('match /clinic_admins/{adminUid}'));
  assert.ok(rules.includes('match /clinics/{clinicId}'));
  assert.ok(rules.includes('request.auth.token.email_verified == true'));
  assert.equal(/match\s+\/master_admins\/\{adminUid\}[\s\S]{0,200}allow\s+create,\s*update,\s*delete:\s*if\s+false;/.test(rules), true);

  // 9. Static hosting fallback vs real backend HTTP 401/403 denials (strictly fail-closed)
  assert.equal(isStaticHostingApiUnavailable('text/html; charset=utf-8', 200), true);
  assert.equal(isStaticHostingApiUnavailable('text/html', 404), true);
  assert.equal(isStaticHostingApiUnavailable('text/html', 405), true);
  assert.equal(isStaticHostingApiUnavailable('text/html', 401), false);
  assert.equal(isStaticHostingApiUnavailable('text/html', 403), false);
  assert.equal(isStaticHostingApiUnavailable('text/html', 500), false);
  assert.equal(isStaticHostingApiUnavailable('application/json', 200), false);
  assert.equal(isStaticHostingApiUnavailable('application/json', 404), false);

  const denied401Json = classifyMasterBootstrapResponse({
    ok: false,
    httpStatus: 401,
    contentType: 'application/json',
    data: { error: 'Token expired.' },
  });
  assert.equal(denied401Json.status, 'denied');

  const denied403Json = classifyMasterBootstrapResponse({
    ok: false,
    httpStatus: 403,
    contentType: 'application/json',
    data: {
      authorized: false,
      role: null,
      tokenVerified: true,
      allServerChecksPassed: false,
    },
  });
  assert.equal(denied403Json.status, 'denied');

  // Even non-JSON 401/403 MUST be classified as denied, never backend_unavailable
  assert.equal(
    classifyMasterBootstrapResponse({
      ok: false,
      httpStatus: 401,
      contentType: 'text/html',
      data: null,
    }).status,
    'denied'
  );
  assert.equal(
    classifyMasterBootstrapResponse({
      ok: false,
      httpStatus: 403,
      contentType: 'text/plain',
      data: null,
    }).status,
    'denied'
  );

  // Static hosting SPA rewrite (200 HTML / 404 HTML) -> backend_unavailable
  const staticRewrite = classifyMasterBootstrapResponse({
    ok: true,
    httpStatus: 200,
    contentType: 'text/html; charset=utf-8',
    data: null,
  });
  assert.equal(staticRewrite.status, 'backend_unavailable');
  assert.equal(
    classifyMasterBootstrapResponse({
      ok: false,
      httpStatus: 404,
      contentType: 'text/html',
      data: null,
    }).status,
    'backend_unavailable'
  );
  // Netlify static hosting intercepts POST requests with 400 text/plain "Bad request, missing form"
  assert.equal(
    classifyMasterBootstrapResponse({
      ok: false,
      httpStatus: 400,
      contentType: 'text/plain; charset=utf-8',
      data: null,
      bodyText: 'Bad request, missing form',
    }).status,
    'backend_unavailable'
  );
  // Any other 400 response MUST fail closed
  assert.equal(
    classifyMasterBootstrapResponse({
      ok: false,
      httpStatus: 400,
      contentType: 'text/plain; charset=utf-8',
      data: null,
      bodyText: 'Invalid token format',
    }).status,
    'error'
  );
  assert.equal(
    classifyMasterBootstrapResponse({
      ok: false,
      httpStatus: 400,
      contentType: 'application/json',
      data: { error: 'Bad request' },
    }).status,
    'error'
  );

  // 500 HTML / malformed JSON / 200 with failed checks MUST fail closed
  const serverErr = classifyMasterBootstrapResponse({
    ok: false,
    httpStatus: 500,
    contentType: 'text/html',
    data: null,
  });
  assert.equal(serverErr.status, 'error');

  const malformed = classifyMasterBootstrapResponse({
    ok: true,
    httpStatus: 200,
    contentType: 'application/json',
    data: { ok: true },
  });
  assert.equal(malformed.status, 'error');

  const partialPass = classifyMasterBootstrapResponse({
    ok: true,
    httpStatus: 200,
    contentType: 'application/json',
    data: { tokenVerified: true, allServerChecksPassed: false },
  });
  assert.equal(partialPass.status, 'denied');

  const verifiedOutcome = classifyMasterBootstrapResponse({
    ok: true,
    httpStatus: 200,
    contentType: 'application/json',
    data: {
      tokenVerified: true,
      uid: 'uid-test-1234',
      emailVerified: true,
      masterUsernameConfigured: true,
      masterUsernameMatchesExpected: true,
      masterEmailConfigured: true,
      masterEmailMatches: true,
      masterUidConfigured: true,
      masterUidMatches: true,
      allServerChecksPassed: true,
      firestoreDocPath: 'master_admins/uid-test-1234',
      databaseId: 'ai-studio-716ddfac-fc92-48a2-9c08-90bc7e40d5fe',
    },
  });
  assert.equal(verifiedOutcome.status, 'verified');

  // Gate matrix for canActivateMasterPortal
  assert.equal(canActivateMasterPortal(verifiedMaster, verifiedOutcome), true);
  assert.equal(canActivateMasterPortal(verifiedMaster, staticRewrite), true);
  assert.equal(canActivateMasterPortal(verifiedMaster, denied401Json), false);
  assert.equal(canActivateMasterPortal(verifiedMaster, denied403Json), false);
  assert.equal(canActivateMasterPortal(verifiedMaster, serverErr), false);
  assert.equal(canActivateMasterPortal(verifiedMaster, null), false);

  // Static hosting NEVER bypasses Firestore /master_admins/{uid} RBAC
  assert.equal(canActivateMasterPortal(EMPTY_SESSION_ROLE, staticRewrite), false);
  assert.equal(canActivateMasterPortal(sunitiAdmin, staticRewrite), false);
  assert.equal(
    canActivateMasterPortal(
      makeSession({
        role: 'master_admin',
        emailVerified: false,
        verifiedByBackend: true,
        status: 'active',
      }),
      staticRewrite
    ),
    false
  );
  assert.equal(
    canActivateMasterPortal(
      makeSession({
        role: 'master_admin',
        emailVerified: true,
        verifiedByBackend: false,
        status: 'active',
      }),
      staticRewrite
    ),
    false
  );
  assert.equal(
    canActivateMasterPortal(
      makeSession({
        role: 'master_admin',
        emailVerified: true,
        verifiedByBackend: true,
        status: 'revoked',
      }),
      staticRewrite
    ),
    false
  );

  // 10. AdminLogin SSR sanity (direct email + Google Sign-In guidance preserved)
  const { AdminLogin } = await import('../components/AdminLogin');
  const adminLoginHtml = renderToStaticMarkup(
    <AdminLogin lang="en" onToggleLang={() => {}} />
  );
  assert.ok(adminLoginHtml.includes('Registered Email or Admin User ID'));
  assert.ok(adminLoginHtml.includes('Sign In with Authorized Google Account'));

  // 11. Firestore role read error diagnostic helpers (fail-closed, non-sensitive)
  assert.equal(extractFirestoreErrorCode({ code: 'permission-denied' }), 'permission-denied');
  assert.equal(extractFirestoreErrorCode({ code: 'firestore/unavailable' }), 'unavailable');
  assert.equal(extractFirestoreErrorCode({ code: 'secret token value with spaces!' }), 'unknown-error');
  assert.equal(extractFirestoreErrorCode(new Error('network down')), 'unknown-error');
  assert.ok(
    formatRoleReadErrorHint('permission-denied', 'ai-studio-db')?.includes('match /master_admins/{adminUid}')
  );
  assert.ok(formatRoleReadErrorHint('doc-not-found', 'ai-studio-db')?.includes('doc-not-found'));
  assert.ok(
    formatRoleReadErrorHint('invalid-role-fields', 'ai-studio-db')?.includes('master_admin')
  );
  assert.equal(formatRoleReadErrorHint(undefined, 'ai-studio-db'), null);
  assert.equal(
    canManagePlatform(
      makeSession({ role: null, verifiedByBackend: false, roleReadError: 'permission-denied' })
    ),
    false
  );
  assert.equal(
    canActivateMasterPortal(
      makeSession({ role: null, verifiedByBackend: false, roleReadError: 'permission-denied' }),
      verifiedOutcome
    ),
    false
  );

  // 12. Phase 1 Multi-Clinic Owner & Management Service Authorization Matrix
  assert.equal(assertClinicIdMatch('suraksha', 'SURAKSHA'), true);
  assert.equal(assertClinicIdMatch('suraksha', 'suniti'), false);
  assert.equal(assertClinicIdMatch('', ''), false);
  assert.equal(assertClinicIdMatch('../suraksha', '../suraksha'), false);

  const surakshaSelfManaged = {
    clinicId: 'suraksha',
    ownerUid: 'owner-srk',
    managementService: {
      mode: 'SELF_MANAGED' as const,
      ownerAuthorized: false,
      authorizationScope: [] as ('doctors' | 'schedules' | 'capacity' | 'bookings' | 'settings')[],
      serviceChargeAmount: 0,
      serviceChargeCurrency: 'INR' as const,
      billingCycle: 'none' as const,
      paymentStatus: 'not_applicable' as const,
    },
  };
  const sunitiUnauthorized = {
    clinicId: 'suniti',
    ownerUid: 'owner-sun',
    managementService: {
      mode: 'NORTHFOLD_MANAGED' as const,
      ownerAuthorized: false,
      authorizationScope: ['doctors', 'schedules'] as ('doctors' | 'schedules' | 'capacity' | 'bookings' | 'settings')[],
      serviceChargeAmount: 2500,
      serviceChargeCurrency: 'INR' as const,
      billingCycle: 'monthly' as const,
      paymentStatus: 'pending' as const,
    },
  };
  const sunitiAuthorized = {
    clinicId: 'suniti',
    ownerUid: 'owner-sun',
    managementService: {
      ...sunitiUnauthorized.managementService,
      ownerAuthorized: true,
    },
  };

  const srkOwner = makeSession({
    uid: 'owner-srk',
    role: 'clinic_admin',
    assignedClinicIds: ['suraksha'],
    verifiedByBackend: true,
    isOwner: true,
  });
  const srkUnverifiedOwner = makeSession({
    uid: 'owner-srk',
    role: 'clinic_admin',
    assignedClinicIds: ['suraksha'],
    verifiedByBackend: false,
    isOwner: true,
  });
  const srkStaff = makeSession({
    uid: 'staff-srk',
    role: 'clinic_admin',
    assignedClinicIds: ['suraksha'],
    verifiedByBackend: true,
    isOwner: false,
  });
  const sunOwner = makeSession({
    uid: 'owner-sun',
    role: 'clinic_admin',
    assignedClinicIds: ['suniti'],
    verifiedByBackend: true,
    isOwner: true,
  });

  // Safe default & mode checks
  assert.equal(isSelfManagedClinic({}), true);
  assert.equal(isSelfManagedClinic(surakshaSelfManaged), true);
  assert.equal(isSelfManagedClinic(sunitiAuthorized), false);
  assert.equal(isNorthfoldAuthorizedForClinic(surakshaSelfManaged), false);
  assert.equal(isNorthfoldAuthorizedForClinic(sunitiUnauthorized), false);
  assert.equal(isNorthfoldAuthorizedForClinic(sunitiAuthorized, 'doctors'), true);
  assert.equal(isNorthfoldAuthorizedForClinic(sunitiAuthorized, 'bookings'), false);

  // Only verified assigned owner can authorize/revoke management service
  assert.equal(isClinicOwner(srkOwner, surakshaSelfManaged), true);
  assert.equal(isClinicOwner(srkUnverifiedOwner, surakshaSelfManaged), false);
  assert.equal(canOwnerAuthorizeService(srkOwner, surakshaSelfManaged), true);
  assert.equal(canOwnerAuthorizeService(srkStaff, surakshaSelfManaged), false);
  assert.equal(canOwnerAuthorizeService(sunOwner, surakshaSelfManaged), false);
  assert.equal(canOwnerAuthorizeService(verifiedMaster, surakshaSelfManaged), false);

  // Master Admin blocked on SELF_MANAGED and unauthorized NORTHFOLD_MANAGED
  assert.equal(canMasterOperateClinic(verifiedMaster, surakshaSelfManaged), false);
  assert.equal(canMasterOperateClinic(verifiedMaster, sunitiUnauthorized), false);
  assert.equal(canMasterOperateClinic(verifiedMaster, sunitiAuthorized, 'doctors'), true);
  assert.equal(canMasterOperateClinic(verifiedMaster, sunitiAuthorized, 'settings'), false);
  assert.equal(canOperateClinicData(verifiedMaster, surakshaSelfManaged), false);
  assert.equal(canOperateClinicData(verifiedMaster, sunitiAuthorized, 'schedules'), true);

  // Strict clinic isolation on operational data
  assert.equal(canOperateClinicData(srkOwner, surakshaSelfManaged, 'bookings'), true);
  assert.equal(canOperateClinicData(srkOwner, sunitiAuthorized, 'bookings'), false);
  assert.equal(canOperateClinicData(sunOwner, sunitiAuthorized, 'bookings'), true);
  assert.equal(canOperateClinicData(sunOwner, surakshaSelfManaged, 'bookings'), false);

  // Billing strictly Master Admin only
  assert.equal(canManagePlatformBilling(verifiedMaster), true);
  assert.equal(canManagePlatformBilling(srkOwner), false);
  assert.equal(canManagePlatformBilling(sunOwner), false);

  // 13. Phase 2 static firestore.rules verification (tenant isolation, NORTHFOLD_MANAGED, immutable audits, custom prefixes)
  const requiredPhase2RuleTokens = [
    'function isClinicOwnerFor(clinicId)',
    'function isNorthfoldAnyAuthorizedFor(clinicId)',
    'function isNorthfoldAuthorizedFor(clinicId, scope)',
    'function canOperateClinicData(clinicId, scope)',
    'function isValidTenantConfirmationId(val)',
    'function isValidAuthorizationScopeList(listVal)',
    'function isValidManagementService(svc)',
    'function managementAuthFieldsUnchanged(nextSvc, prevSvc)',
    'function managementBillingFieldsUnchanged(nextSvc, prevSvc)',
    'function isNoClinicHoliday(clinicId, dateStr, docId)',
    'function isValidTenantAuditLog(data, clinicId)',
    'function isValidServiceAuthorizationEvent(data, clinicId)',
    'function isValidTenantAppointment(data, clinicId)',
    'function isValidTenantDoctor(data, clinicId)',
    'function isValidTenantSchedule(data, clinicId)',
    'function isValidTenantDailySlot(data, clinicId)',
    'function isValidTenantBookingLookup(data, clinicId)',
    'function isValidTenantBookingVerification(data, clinicId)',
    'function isValidTenantBookingLock(data, clinicId)',
    'function isValidPublicClinicProfile(data, clinicId)',
    'function isValidPrivateBillingRecord(data, clinicId)',
    'function isSurakshaLegacyAdmin()',
    'function canOperateSurakshaRoot(scope)',
    'function canOperateSurakshaRootAnyScope(scopeA, scopeB)',
    'match /platform_audit_logs/{logId}',
    'match /service_authorization_history/{eventId}',
    'match /public_profile/{profileId}',
    'match /private_billing/{recordId}',
  ];
  for (const token of requiredPhase2RuleTokens) {
    assert.ok(rules.includes(token), `Missing Phase 2 rule guard: ${token}`);
  }
  assert.equal(
    /match\s+\/platform_audit_logs\/\{logId\}[\s\S]{0,400}allow\s+update,\s*delete:\s*if\s+false;/.test(rules),
    true
  );
  assert.equal(
    /match\s+\/service_authorization_history\/\{eventId\}[\s\S]{0,1200}allow\s+update,\s*delete:\s*if\s+false;/.test(rules),
    true
  );
  // canAdministerClinic must no longer grant unconditional isMasterAdmin() access
  assert.equal(
    /function\s+canAdministerClinic\(clinicId\)\s*\{[\s\S]{0,260}isNorthfoldAnyAuthorizedFor\(clinicId\)/.test(rules),
    true
  );
  // Legacy Suraksha isAdmin() must NOT contain hardcoded email fallback or unconditional isMasterAdmin()
  assert.equal(rules.includes('chayan.sg@gmail.com'), false, 'firestore.rules must not contain hardcoded email fallback');
  const isAdminFnMatch = rules.match(/function\s+isAdmin\(\)\s*\{[\s\S]*?\n\s*\}/);
  assert.ok(isAdminFnMatch, 'isAdmin function must exist');
  assert.equal(isAdminFnMatch[0].includes("isNorthfoldAnyAuthorizedFor('suraksha')"), true);
  assert.equal(/isMasterAdmin\(\)\s*\|\|/.test(isAdminFnMatch[0]), false, 'isAdmin must not allow unconditional isMasterAdmin()');
  // /clinics/{clinicId} allow get must be restricted to Master Admin or assigned clinic admin
  assert.equal(
    /match\s+\/clinics\/\{clinicId\}\s*\{[\s\S]{0,220}allow\s+get:\s*if\s+isValidId\(clinicId\)\s*&&\s*\(isMasterAdmin\(\)\s*\|\|\s*isClinicAdminFor\(clinicId\)\);/.test(rules),
    true,
    '/clinics/{clinicId} allow get must be restricted'
  );
  // Tenant booking lookups/verifications/locks must use 2-arg clinic-bound validators
  assert.equal(
    /match\s+\/booking_verifications\/\{verifyId\}[\s\S]{0,500}isValidTenantBookingVerification\(incoming\(\),\s*clinicId\)/.test(rules),
    true
  );
  assert.equal(
    /match\s+\/booking_lookups\/\{lookupId\}[\s\S]{0,500}isValidTenantBookingLookup\(incoming\(\),\s*clinicId\)/.test(rules),
    true
  );
  assert.equal(
    /match\s+\/booking_locks\/\{lockId\}[\s\S]{0,1200}isValidTenantBookingLock\(incoming\(\),\s*clinicId\)[\s\S]{0,900}confirmationId[\s\S]{0,300}serialNumber/.test(rules),
    true
  );
  // Security review hardening assertions:
  // 1. isClinicOwnerFor MUST fail closed when clinic doc is missing or ownerUid is null
  const ownerFnMatch = rules.match(/function\s+isClinicOwnerFor\(clinicId\)\s*\{[\s\S]*?\n\s*\}/);
  assert.ok(ownerFnMatch, 'isClinicOwnerFor function must exist');
  assert.equal(ownerFnMatch[0].includes('!exists('), false, 'isClinicOwnerFor must not allow missing clinic doc');
  assert.equal(ownerFnMatch[0].includes('== null ||'), false, 'isClinicOwnerFor must not allow null ownerUid');
  assert.equal(ownerFnMatch[0].includes('exists(/databases/$(database)/documents/clinics/$(clinicId))'), true);
  assert.equal(ownerFnMatch[0].includes("get('ownerUid', null) == request.auth.uid"), true);
  // 2. Additional Phase 2 review guards
  for (const token of [
    'function clinicIsActive(clinicId)',
    'function canOperateClinicAnyScope(clinicId, scopeA, scopeB)',
    'function matchesClinicBookingPrefix(clinicId, confirmationId)',
    'function isValidTenantHoliday(data, clinicId)',
    'function isValidTenantClinicSettings(data, clinicId)',
    'function isValidTenantBookingCounter(data, clinicId)',
    'incoming().logId == logId',
    'incoming().eventId == eventId',
    "incoming().get('actorRole', 'clinic_admin') == 'clinic_admin'",
    "incoming().get('actorRole', 'master_admin') == 'master_admin'",
    'incoming().lastSerial >= existing().lastSerial',
    'incoming().clinicId == existing().clinicId',
  ]) {
    assert.ok(rules.includes(token), `Missing security-review rule guard: ${token}`);
  }

  console.log('ALL AUTH & RBAC SECURITY TESTS PASSED');
  process.exit(0);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
