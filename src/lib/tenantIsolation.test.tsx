import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { PatientPortal } from '../components/PatientPortal';
import { TenantStateView } from '../components/TenantStateView';
import {
  applyLegacyClinicSettings,
  getLegacyRootClinic,
  isLegacySurakshaClinic,
  resolveClinicSyncBySlug,
} from './clinicConfig';
import { buildRoutePath, parseRouteFromPathname } from './routeUtils';
import { TenantProvider, useTenant } from './tenantContext';
import type { ClinicSettings } from '../types';

function renderTenantProbe(initialSlug: string | null): string {
  function Probe() {
    const t = useTenant();
    return (
      <div
        data-status={t.status}
        data-slug={t.slug ?? ''}
        data-source={t.source}
        data-legacy={String(t.isLegacyRoot)}
        data-clinic-id={t.clinic?.clinicId ?? ''}
        data-clinic-name={t.clinic?.name ?? ''}
      />
    );
  }
  return renderToStaticMarkup(
    <TenantProvider key={initialSlug ?? '__root__'} initialSlug={initialSlug}>
      <Probe />
    </TenantProvider>
  );
}

const FORBIDDEN_SURAKSHA_MARKERS = [
  'Surokkha',
  'সুরক্ষা',
  '7003198854',
  '9433731858',
  'Court More',
  'Bagbazar',
  'Chandannagar',
  'Kalyan Chatterjee',
  'Mainak Sarkar',
  'Verify Your Booking',
  'Closed: Sunday',
  'সাপ্তাহিক ছুটি: রবিবার',
];

async function run() {
  // 1. Root URL "/" -> Legacy Suraksha
  const rootRoute = parseRouteFromPathname('/');
  assert.deepEqual(rootRoute, { view: 'patient', clinicSlug: null });
  assert.equal(buildRoutePath(rootRoute), '/');
  const rootProbeHtml = renderTenantProbe(rootRoute.clinicSlug);
  assert.ok(rootProbeHtml.includes('data-status="ready"'));
  assert.ok(rootProbeHtml.includes('data-slug="suraksha"'));
  assert.ok(rootProbeHtml.includes('data-source="legacy_root"'));
  assert.ok(rootProbeHtml.includes('data-legacy="true"'));
  assert.ok(rootProbeHtml.includes('data-clinic-id="suraksha"'));

  const legacySuraksha = getLegacyRootClinic();
  assert.equal(isLegacySurakshaClinic(legacySuraksha), true);
  const surakshaPortalHtml = renderToStaticMarkup(
    <PatientPortal
      clinic={legacySuraksha}
      doctors={[]}
      schedules={[]}
      slotsById={{}}
      holidays={[]}
      lang="en"
      onToggleLang={() => {}}
      onSelectDoctor={() => {}}
    />
  );
  assert.ok(surakshaPortalHtml.includes("Surokkha Doctor&#x27;s Clinic"));
  assert.ok(surakshaPortalHtml.includes('7003198854'));
  assert.ok(surakshaPortalHtml.includes('Verify Your Booking'));

  // 2. "/c/suraksha" (including trailing slash / uppercase) -> Suraksha
  const srkRoute = parseRouteFromPathname('/c/suraksha');
  assert.deepEqual(srkRoute, { view: 'patient', clinicSlug: 'suraksha' });
  assert.equal(buildRoutePath(srkRoute), '/c/suraksha');
  assert.deepEqual(parseRouteFromPathname('/c/suraksha/'), {
    view: 'patient',
    clinicSlug: 'suraksha',
  });
  const srkProbeHtml = renderTenantProbe(srkRoute.clinicSlug);
  assert.ok(srkProbeHtml.includes('data-status="ready"'));
  assert.ok(srkProbeHtml.includes('data-source="url_slug"'));
  assert.ok(srkProbeHtml.includes('data-legacy="true"'));
  assert.ok(srkProbeHtml.includes('data-clinic-id="suraksha"'));

  // 3. "/c/suniti" -> Suniti Polyclinic, STRICT isolation, ZERO Suraksha data
  const sunitiRoute = parseRouteFromPathname('/c/suniti');
  assert.deepEqual(sunitiRoute, { view: 'patient', clinicSlug: 'suniti' });
  assert.equal(buildRoutePath(sunitiRoute), '/c/suniti');
  assert.deepEqual(parseRouteFromPathname('/C/Suniti/'), {
    view: 'patient',
    clinicSlug: 'Suniti',
  });

  const sunitiProbeHtml = renderTenantProbe(sunitiRoute.clinicSlug);
  assert.ok(sunitiProbeHtml.includes('data-status="ready"'));
  assert.ok(sunitiProbeHtml.includes('data-slug="suniti"'));
  assert.ok(sunitiProbeHtml.includes('data-source="url_slug"'));
  assert.ok(sunitiProbeHtml.includes('data-legacy="false"'));
  assert.ok(sunitiProbeHtml.includes('data-clinic-id="suniti"'));
  assert.ok(sunitiProbeHtml.includes('data-clinic-name="Suniti Polyclinic"'));

  const sunitiClinic = resolveClinicSyncBySlug('suniti');
  assert.ok(sunitiClinic);
  assert.equal(isLegacySurakshaClinic(sunitiClinic), false);

  // Even if legacy settings were mistakenly passed, applyLegacyClinicSettings must ignore them
  const fakeLegacySettings: ClinicSettings = {
    clinicName: "Surokkha Doctor's Clinic & Medicine Shop",
    clinicNameBn: 'সুরক্ষা ডক্টরস ক্লিনিক অ্যান্ড মেডিসিন শপ',
    address: 'Court More, Bagbazar, Chandannagar',
    addressBn: 'কোর্ট মোড়, বাগবাজার, চন্দননগর',
    appointmentPhone: '7003198854',
    medicinePhone: '9433731858',
    hours: '10:00 AM – 10:00 PM',
    weeklyHoliday: 'Sunday',
    initialized: true,
  };
  const guardedSuniti = applyLegacyClinicSettings(sunitiClinic, fakeLegacySettings);
  assert.equal(guardedSuniti.name, 'Suniti Polyclinic');
  assert.equal(guardedSuniti.phone, '');
  assert.equal(guardedSuniti.address, '');

  const sunitiHtmlEn = renderToStaticMarkup(
    <PatientPortal
      clinic={guardedSuniti}
      doctors={[]}
      schedules={[]}
      slotsById={{}}
      holidays={[]}
      lang="en"
      onToggleLang={() => {}}
      onSelectDoctor={() => {}}
    />
  );
  assert.ok(sunitiHtmlEn.includes('Suniti Polyclinic'));
  assert.ok(sunitiHtmlEn.includes('Doctor Directory Coming Soon'));
  for (const forbidden of FORBIDDEN_SURAKSHA_MARKERS) {
    assert.equal(
      sunitiHtmlEn.includes(forbidden),
      false,
      `Suniti EN HTML leaked Suraksha marker: "${forbidden}"`
    );
  }

  const sunitiHtmlBn = renderToStaticMarkup(
    <PatientPortal
      clinic={guardedSuniti}
      doctors={[]}
      schedules={[]}
      slotsById={{}}
      holidays={[]}
      lang="bn"
      onToggleLang={() => {}}
      onSelectDoctor={() => {}}
    />
  );
  assert.ok(sunitiHtmlBn.includes('সুনীতি পলিক্লিনিক'));
  for (const forbidden of FORBIDDEN_SURAKSHA_MARKERS) {
    assert.equal(
      sunitiHtmlBn.includes(forbidden),
      false,
      `Suniti BN HTML leaked Suraksha marker: "${forbidden}"`
    );
  }

  // 4. "/c/suniti/doctor/:doctorId" -> Suniti doctor route, unavailable-doctor state, zero Suraksha leak
  const sunitiDocRoute = parseRouteFromPathname(
    '/c/suniti/doctor/doc-kalyan-chatterjee'
  );
  assert.deepEqual(sunitiDocRoute, {
    view: 'doctor',
    clinicSlug: 'suniti',
    doctorId: 'doc-kalyan-chatterjee',
  });
  assert.equal(
    buildRoutePath(sunitiDocRoute),
    '/c/suniti/doctor/doc-kalyan-chatterjee'
  );
  const unavailableHtml = renderToStaticMarkup(
    <TenantStateView
      kind="doctor-unavailable"
      slug="suniti"
      clinic={sunitiClinic}
      doctorId="doc-kalyan-chatterjee"
      lang="en"
      onGoHome={() => {}}
    />
  );
  assert.ok(unavailableHtml.includes('Doctor Not Available'));
  assert.ok(unavailableHtml.includes('Suniti Polyclinic'));
  assert.equal(unavailableHtml.includes('Surokkha'), false);
  assert.equal(unavailableHtml.includes('7003198854'), false);

  // 5. "/c/unknown" & malformed / nested "/c/*" routes -> invalid state, NEVER Suraksha
  const unknownRoute = parseRouteFromPathname('/c/unknown');
  assert.deepEqual(unknownRoute, { view: 'patient', clinicSlug: 'unknown' });
  const unknownProbeHtml = renderTenantProbe(unknownRoute.clinicSlug);
  assert.ok(unknownProbeHtml.includes('data-status="invalid"'));
  assert.ok(unknownProbeHtml.includes('data-clinic-id=""'));
  assert.ok(unknownProbeHtml.includes('data-legacy="false"'));

  const bareCRoute = parseRouteFromPathname('/c/');
  assert.deepEqual(bareCRoute, { view: 'invalid-tenant', clinicSlug: '' });

  const nestedUnknown = parseRouteFromPathname('/c/suniti/some/unexpected/page');
  assert.deepEqual(nestedUnknown, {
    view: 'invalid-tenant',
    clinicSlug: 'suniti',
  });

  const malformedProbeHtml = renderTenantProbe('BAD SLUG!');
  assert.ok(malformedProbeHtml.includes('data-status="invalid"'));
  assert.ok(malformedProbeHtml.includes('data-clinic-id=""'));

  const invalidHtml = renderToStaticMarkup(
    <TenantStateView
      kind="invalid"
      slug="unknown"
      lang="en"
      onGoHome={() => {}}
    />
  );
  assert.ok(invalidHtml.includes('Clinic Not Found'));
  assert.equal(invalidHtml.includes('Surokkha'), false);

  // 6. End-to-end render of the actual <App /> component for each route (path & hash)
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

  (globalThis as Record<string, unknown>).window = mkWindow('/c/suniti');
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

  const appModule = await import('../App');
  const AppComponent = appModule.default;

  const renderAppAt = (pathname: string, hash = ''): string => {
    (globalThis as Record<string, unknown>).window = mkWindow(pathname, hash);
    return renderToStaticMarkup(<AppComponent />);
  };

  const appRootHtml = renderAppAt('/');
  assert.ok(appRootHtml.includes("Surokkha Doctor&#x27;s Clinic"));
  assert.ok(appRootHtml.includes('7003198854'));
  assert.ok(appRootHtml.includes('Kalyan Chatterjee'));
  assert.equal(appRootHtml.includes('Add Doctor from Photo / PDF (Phase 1 Preview)'), false);

  const appSurakshaHtml = renderAppAt('/c/suraksha');
  assert.ok(appSurakshaHtml.includes("Surokkha Doctor&#x27;s Clinic"));
  assert.ok(appSurakshaHtml.includes('7003198854'));
  assert.ok(appSurakshaHtml.includes('Kalyan Chatterjee'));

  const appSunitiHtml = renderAppAt('/c/suniti');
  assert.ok(appSunitiHtml.includes('Suniti Polyclinic'));
  assert.ok(appSunitiHtml.includes('Doctor Directory Coming Soon'));
  assert.ok(appSunitiHtml.includes('Add Doctor from Photo / PDF (Phase 1 Preview)'));
  for (const forbidden of FORBIDDEN_SURAKSHA_MARKERS) {
    assert.equal(
      appSunitiHtml.includes(forbidden),
      false,
      `<App /> at /c/suniti leaked Suraksha marker: "${forbidden}"`
    );
  }

  // Hash-route Preview checks
  const hashSunitiHtml = renderAppAt('/', '#/c/suniti');
  assert.ok(hashSunitiHtml.includes('Suniti Polyclinic'));
  assert.ok(hashSunitiHtml.includes('Doctor Directory Coming Soon'));
  for (const forbidden of FORBIDDEN_SURAKSHA_MARKERS) {
    assert.equal(
      hashSunitiHtml.includes(forbidden),
      false,
      `<App /> at #/c/suniti leaked Suraksha marker: "${forbidden}"`
    );
  }

  const hashSunitiDocHtml = renderAppAt('/', '#/c/suniti/doctor/test123');
  assert.ok(hashSunitiDocHtml.includes('Doctor Not Available'));
  assert.ok(hashSunitiDocHtml.includes('Suniti Polyclinic'));
  assert.ok(hashSunitiDocHtml.includes('test123'));
  for (const forbidden of FORBIDDEN_SURAKSHA_MARKERS) {
    assert.equal(
      hashSunitiDocHtml.includes(forbidden),
      false,
      `<App /> at #/c/suniti/doctor/test123 leaked Suraksha marker: "${forbidden}"`
    );
  }

  const hashUnknownHtml = renderAppAt('/', '#/c/unknown');
  assert.ok(hashUnknownHtml.includes('Clinic Not Found'));
  assert.equal(hashUnknownHtml.includes('Surokkha'), false);

  const hashSurakshaHtml = renderAppAt('/', '#/c/suraksha');
  assert.ok(hashSurakshaHtml.includes("Surokkha Doctor&#x27;s Clinic"));

  const appSunitiTestDocHtml = renderAppAt('/c/suniti/doctor/test123');
  assert.ok(appSunitiTestDocHtml.includes('Doctor Not Available'));
  assert.ok(appSunitiTestDocHtml.includes('Suniti Polyclinic'));
  assert.ok(appSunitiTestDocHtml.includes('test123'));
  for (const forbidden of FORBIDDEN_SURAKSHA_MARKERS) {
    assert.equal(
      appSunitiTestDocHtml.includes(forbidden),
      false,
      `<App /> at /c/suniti/doctor/test123 leaked Suraksha marker: "${forbidden}"`
    );
  }

  const appSunitiDottedDocHtml = renderAppAt('/c/suniti/doctor/test.123');
  assert.ok(appSunitiDottedDocHtml.includes('Doctor Not Available'));
  assert.ok(appSunitiDottedDocHtml.includes('Suniti Polyclinic'));
  assert.ok(appSunitiDottedDocHtml.includes('test.123'));
  assert.equal(appSunitiDottedDocHtml.includes('Surokkha'), false);

  const appSunitiDocHtml = renderAppAt('/c/suniti/doctor/doc-kalyan-chatterjee');
  assert.ok(appSunitiDocHtml.includes('Doctor Not Available'));
  assert.ok(appSunitiDocHtml.includes('Suniti Polyclinic'));
  for (const forbidden of FORBIDDEN_SURAKSHA_MARKERS) {
    assert.equal(
      appSunitiDocHtml.includes(forbidden),
      false,
      `<App /> at /c/suniti/doctor/... leaked Suraksha marker: "${forbidden}"`
    );
  }

  const appUnknownHtml = renderAppAt('/c/unknown');
  assert.ok(appUnknownHtml.includes('Clinic Not Found'));
  assert.equal(appUnknownHtml.includes('Surokkha'), false);

  const appUnknownDocHtml = renderAppAt('/c/unknown/doctor/test123');
  assert.ok(appUnknownDocHtml.includes('Clinic Not Found'));
  assert.equal(appUnknownDocHtml.includes('Surokkha'), false);

  const appBareCHtml = renderAppAt('/c/');
  assert.ok(appBareCHtml.includes('Clinic Not Found'));
  assert.equal(appBareCHtml.includes('Surokkha'), false);

  const appNestedHtml = renderAppAt('/c/suniti/unexpected/path');
  assert.ok(appNestedHtml.includes('Clinic Not Found'));
  assert.equal(appNestedHtml.includes('Surokkha'), false);

  // Confirm existing routes remain intact
  assert.deepEqual(parseRouteFromPathname('/doctor/doc-kalyan-chatterjee'), {
    view: 'doctor',
    doctorId: 'doc-kalyan-chatterjee',
    clinicSlug: null,
  });
  assert.deepEqual(parseRouteFromPathname('/admin'), { view: 'admin-login' });
  assert.deepEqual(parseRouteFromPathname('/admin/dashboard'), {
    view: 'admin-dashboard',
  });
  assert.deepEqual(parseRouteFromPathname('/master'), {
    view: 'master-placeholder',
  });
  assert.deepEqual(parseRouteFromPathname('/masters'), {
    view: 'master-placeholder',
  });

  // Short memorable URL aliases
  assert.deepEqual(parseRouteFromPathname('/suniti'), {
    view: 'patient',
    clinicSlug: 'suniti',
  });
  assert.deepEqual(parseRouteFromPathname('/suniti/admin'), {
    view: 'clinic-admin-login',
    clinicSlug: 'suniti',
  });
  assert.deepEqual(parseRouteFromPathname('/suniti-admin'), {
    view: 'clinic-admin-login',
    clinicSlug: 'suniti',
  });
  assert.deepEqual(parseRouteFromPathname('/suniti/admin/dashboard'), {
    view: 'clinic-admin-dashboard',
    clinicSlug: 'suniti',
  });
  assert.deepEqual(parseRouteFromPathname('/suniti/doctor/doc-1'), {
    view: 'doctor',
    clinicSlug: 'suniti',
    doctorId: 'doc-1',
  });
  assert.deepEqual(parseRouteFromPathname('/suniti/unknown/nested'), {
    view: 'invalid-tenant',
    clinicSlug: 'suniti',
  });
  assert.deepEqual(parseRouteFromPathname('/suraksha'), {
    view: 'patient',
    clinicSlug: 'suraksha',
  });
  assert.deepEqual(parseRouteFromPathname('/surokkha'), {
    view: 'patient',
    clinicSlug: 'suraksha',
  });
  assert.deepEqual(parseRouteFromPathname('/surokkha/admin'), {
    view: 'clinic-admin-login',
    clinicSlug: 'suraksha',
  });
  assert.deepEqual(parseRouteFromPathname('/suraksha-admin'), {
    view: 'clinic-admin-login',
    clinicSlug: 'suraksha',
  });
  assert.deepEqual(parseRouteFromPathname('/', '#/suniti'), {
    view: 'patient',
    clinicSlug: 'suniti',
  });
  assert.deepEqual(parseRouteFromPathname('/', '#/masters'), {
    view: 'master-placeholder',
  });

  const appShortSunitiHtml = renderAppAt('/suniti');
  assert.ok(appShortSunitiHtml.includes('Suniti Polyclinic'));
  assert.ok(appShortSunitiHtml.includes('Doctor Directory Coming Soon'));
  for (const forbidden of FORBIDDEN_SURAKSHA_MARKERS) {
    assert.equal(
      appShortSunitiHtml.includes(forbidden),
      false,
      `<App /> at /suniti leaked Suraksha marker: "${forbidden}"`
    );
  }

  console.log('ALL TENANT ISOLATION TESTS PASSED');
  process.exit(0);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});

