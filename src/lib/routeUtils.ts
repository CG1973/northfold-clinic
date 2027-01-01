export type AppRouteState =
  | { view: 'patient'; clinicSlug: string | null }
  | { view: 'doctor'; doctorId: string; clinicSlug: string | null }
  | { view: 'verify'; token: string }
  | { view: 'admin-login' }
  | { view: 'admin-dashboard' }
  | { view: 'clinic-admin-login'; clinicSlug: string }
  | { view: 'clinic-admin-dashboard'; clinicSlug: string }
  | { view: 'master-placeholder' }
  | { view: 'invalid-tenant'; clinicSlug: string };

function safeDecodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * Pure URL route parser shared by App.tsx and automated tests.
 *
 * Isolation guarantee:
 * Any URL starting with `/c` or `/c/` NEVER falls back to the legacy root Suraksha route.
 */
export function parseRouteFromPathname(
  rawPathname: string,
  rawHash = ''
): AppRouteState {
  const hashPath =
    rawHash &&
    /^#\/(?:c|master|masters|admin|suniti|suniti-admin|suraksha|suraksha-admin|surokkha|surokkha-admin)(\/|$)/i.test(
      rawHash
    )
      ? rawHash.slice(1).split('?')[0]
      : '';
  const path = ((hashPath || rawPathname || '/').replace(/\/+$/, '')) || '/';

  if (/^\/masters?(\/|$)/i.test(path)) {
    return { view: 'master-placeholder' };
  }
  if (path === '/admin/dashboard') {
    return { view: 'admin-dashboard' };
  }
  if (path === '/admin' || /^\/admin(\/|$)/i.test(path)) {
    return { view: 'admin-login' };
  }

  const verifyMatch = path.match(/^\/verify\/([a-fA-F0-9]{16,64})$/);
  if (verifyMatch) {
    return { view: 'verify', token: verifyMatch[1].toLowerCase() };
  }

  // Short memorable aliases for known clinics (strictly scoped; never cross-leak)
  const shortAdminDashMatch = path.match(
    /^\/(suniti|suraksha|surokkha)(?:\/admin|-admin)\/dashboard$/i
  );
  if (shortAdminDashMatch) {
    const rawAlias = shortAdminDashMatch[1].toLowerCase();
    return {
      view: 'clinic-admin-dashboard',
      clinicSlug: rawAlias === 'surokkha' ? 'suraksha' : rawAlias,
    };
  }

  const shortAdminMatch = path.match(
    /^\/(suniti|suraksha|surokkha)(?:\/admin|-admin)$/i
  );
  if (shortAdminMatch) {
    const rawAlias = shortAdminMatch[1].toLowerCase();
    return {
      view: 'clinic-admin-login',
      clinicSlug: rawAlias === 'surokkha' ? 'suraksha' : rawAlias,
    };
  }

  const shortDoctorMatch = path.match(
    /^\/(suniti|suraksha|surokkha)\/doctor\/([^/]+)$/i
  );
  if (shortDoctorMatch) {
    const rawAlias = shortDoctorMatch[1].toLowerCase();
    return {
      view: 'doctor',
      clinicSlug: rawAlias === 'surokkha' ? 'suraksha' : rawAlias,
      doctorId: safeDecodeSegment(shortDoctorMatch[2]),
    };
  }

  const shortRootMatch = path.match(/^\/(suniti|suraksha|surokkha)$/i);
  if (shortRootMatch) {
    const rawAlias = shortRootMatch[1].toLowerCase();
    return {
      view: 'patient',
      clinicSlug: rawAlias === 'surokkha' ? 'suraksha' : rawAlias,
    };
  }

  const shortAnyOtherMatch = path.match(/^\/(suniti|suraksha|surokkha)\/.+$/i);
  if (shortAnyOtherMatch) {
    const rawAlias = shortAnyOtherMatch[1].toLowerCase();
    return {
      view: 'invalid-tenant',
      clinicSlug: rawAlias === 'surokkha' ? 'suraksha' : rawAlias,
    };
  }

  // Strictly isolate all `/c` routes before checking legacy routes
  if (/^\/c$/i.test(path)) {
    return { view: 'invalid-tenant', clinicSlug: '' };
  }

  const tenantAdminDashMatch = path.match(/^\/c\/([^/]+)\/admin\/dashboard$/i);
  if (tenantAdminDashMatch) {
    return {
      view: 'clinic-admin-dashboard',
      clinicSlug: safeDecodeSegment(tenantAdminDashMatch[1]),
    };
  }

  const tenantAdminMatch = path.match(/^\/c\/([^/]+)\/admin$/i);
  if (tenantAdminMatch) {
    return {
      view: 'clinic-admin-login',
      clinicSlug: safeDecodeSegment(tenantAdminMatch[1]),
    };
  }

  const tenantDoctorMatch = path.match(/^\/c\/([^/]+)\/doctor\/([^/]+)$/i);
  if (tenantDoctorMatch) {
    return {
      view: 'doctor',
      clinicSlug: safeDecodeSegment(tenantDoctorMatch[1]),
      doctorId: safeDecodeSegment(tenantDoctorMatch[2]),
    };
  }

  const tenantRootMatch = path.match(/^\/c\/([^/]+)$/i);
  if (tenantRootMatch) {
    return {
      view: 'patient',
      clinicSlug: safeDecodeSegment(tenantRootMatch[1]),
    };
  }

  const tenantAnyOtherMatch = path.match(/^\/c\/([^/]+)\/.+$/i);
  if (tenantAnyOtherMatch) {
    return {
      view: 'invalid-tenant',
      clinicSlug: safeDecodeSegment(tenantAnyOtherMatch[1]),
    };
  }

  const doctorMatch = path.match(/^\/doctor\/([a-zA-Z0-9_-]+)$/);
  if (doctorMatch) {
    return { view: 'doctor', doctorId: doctorMatch[1], clinicSlug: null };
  }

  return { view: 'patient', clinicSlug: null };
}

export function buildRoutePath(next: AppRouteState): string {
  if (next.view === 'master-placeholder') return '/master';
  if (next.view === 'admin-dashboard') return '/admin/dashboard';
  if (next.view === 'admin-login') return '/admin';
  if (next.view === 'clinic-admin-dashboard') {
    return `/c/${encodeURIComponent(next.clinicSlug)}/admin/dashboard`;
  }
  if (next.view === 'clinic-admin-login') {
    return `/c/${encodeURIComponent(next.clinicSlug)}/admin`;
  }
  if (next.view === 'verify') return `/verify/${next.token}`;
  if (next.view === 'invalid-tenant') {
    return next.clinicSlug ? `/c/${encodeURIComponent(next.clinicSlug)}` : '/c';
  }
  if (next.view === 'doctor') {
    const encodedDoctorId = encodeURIComponent(next.doctorId);
    if (next.clinicSlug !== null) {
      return `/c/${encodeURIComponent(next.clinicSlug)}/doctor/${encodedDoctorId}`;
    }
    return `/doctor/${encodedDoctorId}`;
  }
  if (next.clinicSlug !== null) {
    return `/c/${encodeURIComponent(next.clinicSlug)}`;
  }
  return '/';
}
