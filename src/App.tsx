import { useCallback, useEffect, useMemo, useState } from 'react';
import { onAuthStateChanged, signOut, type User } from 'firebase/auth';
import { collection, doc, getDoc, getDocs, limit, query } from 'firebase/firestore';
import { AdminDashboard } from './components/AdminDashboard';
import { AdminLogin } from './components/AdminLogin';
import { ClinicAdminPortal } from './components/ClinicAdminPortal';
import { DoctorBookingPage } from './components/DoctorBookingPage';
import { ErrorBoundary } from './components/ErrorBoundary';
import { MasterAdminPortal } from './components/MasterAdminPortal';
import { PatientPortal } from './components/PatientPortal';
import { TenantStateView } from './components/TenantStateView';
import { VerifyBookingPage } from './components/VerifyBookingPage';
import { canAccessClinic, resolveFirebaseSessionRole } from './lib/authRoleService';
import { mergeClinicDirectory } from './lib/bookingService';
import {
  applyLegacyClinicSettings,
  isLegacySurakshaClinic,
  normalizeClinicSlug,
} from './lib/clinicConfig';
import { auth, db, testFirestoreConnection } from './lib/firebase';
import {
  buildRoutePath,
  parseRouteFromPathname,
  type AppRouteState,
} from './lib/routeUtils';
import type { DoctorPhotoImportDraft } from './lib/saasServiceInterfaces';
import { TenantProvider, useTenant } from './lib/tenantContext';
import type { ClinicSettings, DailySlot, Doctor, Holiday, Language, Schedule } from './types';

function readCurrentRoute(): AppRouteState {
  return parseRouteFromPathname(window.location.pathname, window.location.hash);
}

interface AppInnerProps {
  route: AppRouteState;
  navigate: (next: AppRouteState, replace?: boolean) => void;
}

function AppInner({ route, navigate }: AppInnerProps) {
  const tenant = useTenant();

  const [lang, setLang] = useState<Language>(() => {
    try {
      const saved = localStorage.getItem('surokkha_lang');
      return saved === 'en' ? 'en' : 'bn';
    } catch {
      return 'bn';
    }
  });

  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [isAuthorizedAdmin, setIsAuthorizedAdmin] = useState(false);
  const [surakshaHealthWarning, setSurakshaHealthWarning] = useState<string | null>(null);
  const [adminCheckLoading, setAdminCheckLoading] = useState(false);

  const [dbDoctors, setDbDoctors] = useState<Doctor[]>([]);
  const [dbSchedules, setDbSchedules] = useState<Schedule[]>([]);
  const [slotsById, setSlotsById] = useState<Record<string, DailySlot>>({});
  const [holidays, setHolidays] = useState<Holiday[]>([]);
  const [settings, setSettings] = useState<ClinicSettings | null>(null);
  const [tenantDoctors, setTenantDoctors] = useState<Doctor[]>([]);
  const [tenantSchedules, setTenantSchedules] = useState<Schedule[]>([]);
  const [tenantSlotsById, setTenantSlotsById] = useState<Record<string, DailySlot>>({});
  const [tenantHolidays, setTenantHolidays] = useState<Holiday[]>([]);
  const [photoDraftsByClinic, setPhotoDraftsByClinic] = useState<
    Record<string, DoctorPhotoImportDraft[]>
  >({});

  const addPhotoDrafts = useCallback((drafts: DoctorPhotoImportDraft[]) => {
    if (!drafts.length) return;
    setPhotoDraftsByClinic((prev) => {
      const next = { ...prev };
      for (const draft of drafts) {
        const list = next[draft.clinicId] || [];
        next[draft.clinicId] = [draft, ...list];
      }
      return next;
    });
  }, []);

  const removePhotoDraft = useCallback((clinicId: string, key: string) => {
    setPhotoDraftsByClinic((prev) => ({
      ...prev,
      [clinicId]: (prev[clinicId] || []).filter(
        (d) => (d.draftId || d.importedAt) !== key
      ),
    }));
  }, []);

  const toggleLang = useCallback(() => {
    setLang((prev) => {
      const next = prev === 'bn' ? 'en' : 'bn';
      try {
        localStorage.setItem('surokkha_lang', next);
      } catch {
        // Ignore storage restrictions
      }
      return next;
    });
  }, []);

  const expectedSlug =
    route.view === 'patient' ||
    route.view === 'doctor' ||
    route.view === 'clinic-admin-login' ||
    route.view === 'clinic-admin-dashboard'
      ? route.clinicSlug
      : null;
  const normalizedExpectedSlug =
    expectedSlug === null ? null : normalizeClinicSlug(expectedSlug);

  // Hard isolation check: resolved tenant MUST match the route slug before any data is trusted.
  const tenantMatchesRoute =
    expectedSlug === null
      ? tenant.source === 'legacy_root' || tenant.source === 'hostname'
      : normalizedExpectedSlug !== null &&
        tenant.source === 'url_slug' &&
        tenant.slug === normalizedExpectedSlug;

  const isLegacyTenantReady =
    tenant.status === 'ready' &&
    tenantMatchesRoute &&
    isLegacySurakshaClinic(tenant.clinic);

  const isLegacyClinicAdminRoute =
    (route.view === 'clinic-admin-login' || route.view === 'clinic-admin-dashboard') &&
    isLegacyTenantReady;

  const isLegacyRoute =
    route.view === 'admin-login' ||
    route.view === 'admin-dashboard' ||
    route.view === 'verify' ||
    isLegacyTenantReady;

  useEffect(() => {
    if (!isLegacyRoute) return;
    testFirestoreConnection();
  }, [isLegacyRoute]);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (currentUser) => {
      setUser(currentUser);
      setAuthReady(true);

      if (!currentUser) {
        setIsAuthorizedAdmin(false);
        setSurakshaHealthWarning(null);
        return;
      }

      // Preserve existing Phase 1 legacy admin access strictly for the live Suraksha dashboard.
      // The new multi-clinic role architecture in src/lib/authRoleService.ts never grants roles
      // based on browser-supplied email and stays inactive until backend rules are ready.
      setAdminCheckLoading(true);
      try {
        const verifiedRole = await resolveFirebaseSessionRole(currentUser, db);
        const hasClinicAdminForSuraksha =
          verifiedRole.assignedClinicIds.includes('suraksha') &&
          verifiedRole.status === 'active';
        if (canAccessClinic(verifiedRole, 'suraksha')) {
          setIsAuthorizedAdmin(true);
          if (!hasClinicAdminForSuraksha) {
            let hasLegacyAdminDoc = false;
            try {
              const adminDoc = await getDoc(doc(db, 'admins', currentUser.uid));
              hasLegacyAdminDoc = adminDoc.exists();
            } catch {
              hasLegacyAdminDoc = false;
            }
            if (!hasLegacyAdminDoc && verifiedRole.role === 'master_admin') {
              setSurakshaHealthWarning(
                lang === 'bn'
                  ? `আপনি Master Admin হিসেবে ঢুকেছেন, কিন্তু Surokkha ক্লিনিকে আপনার UID Owner/Admin হিসেবে যুক্ত নয়। তাই ডাক্তার/সময়সূচি/ওয়াক-ইন বুকিংয়ে permission error আসবে — /master → Surokkha → Owner → "Use my account" → Assign Owner করুন।`
                  : `Signed in as Master Admin only, and your UID is not assigned to Surokkha in /clinic_admins. Writes to doctors, schedules, fees, and walk-in bookings will fail with permission-denied until you assign your account in /master → Surokkha → Owner.`
              );
            } else {
              setSurakshaHealthWarning(null);
            }
          } else {
            setSurakshaHealthWarning(null);
          }
        } else if (currentUser.email === 'chayan.sg@gmail.com' && currentUser.emailVerified) {
          // Legacy Phase 1 compatibility strictly for existing Suraksha root dashboard
          setIsAuthorizedAdmin(true);
          setSurakshaHealthWarning(
            lang === 'bn'
              ? `আপনার অ্যাকাউন্ট (${currentUser.uid}) Firestore-এর /clinic_admins-এ Surokkha ক্লিনিকে যুক্ত নয়। /master → Surokkha → Owner থেকে আপনার UID যুক্ত করুন, নাহলে ওয়াক-ইন বুকিং ও সেভ কাজ করবে না।`
              : `Your account (${currentUser.uid}) is not assigned to Surokkha in /clinic_admins yet. Open /master → Surokkha → Owner and assign your account to enable walk-in bookings and saves.`
          );
        } else {
          const adminDoc = await getDoc(doc(db, 'admins', currentUser.uid));
          setIsAuthorizedAdmin(adminDoc.exists());
          setSurakshaHealthWarning(null);
        }
      } catch {
        setIsAuthorizedAdmin(false);
        setSurakshaHealthWarning(null);
      } finally {
        setAdminCheckLoading(false);
      }
    });
    return unsub;
  }, [lang]);

  // Strict route protection redirects between /admin and /admin/dashboard
  useEffect(() => {
    if (!authReady || adminCheckLoading) return;
    if (route.view === 'admin-dashboard' && !user) {
      navigate({ view: 'admin-login' }, true);
    } else if (route.view === 'admin-login' && user && isAuthorizedAdmin) {
      navigate({ view: 'admin-dashboard' }, true);
    } else if (isLegacyClinicAdminRoute && user && isAuthorizedAdmin) {
      navigate({ view: 'admin-dashboard' }, true);
    }
  }, [authReady, adminCheckLoading, route.view, isLegacyClinicAdminRoute, user, isAuthorizedAdmin, navigate]);

  const loadPublicClinicData = useCallback(async () => {
    if (!isLegacyRoute) return;
    try {
      const [docSnap, schedSnap, slotSnap, holidaySnap, settingsSnap] = await Promise.all([
        getDocs(query(collection(db, 'doctors'), limit(50))),
        getDocs(query(collection(db, 'schedules'), limit(100))),
        getDocs(query(collection(db, 'daily_slots'), limit(250))),
        getDocs(query(collection(db, 'holidays'), limit(100))),
        getDoc(doc(db, 'clinic_settings', 'main')),
      ]);

      setDbDoctors(docSnap.docs.map((d) => d.data() as Doctor));
      setDbSchedules(schedSnap.docs.map((d) => d.data() as Schedule));
      const map: Record<string, DailySlot> = {};
      for (const sDoc of slotSnap.docs) {
        const sData = sDoc.data() as DailySlot;
        map[sData.slotId] = sData;
      }
      setSlotsById(map);
      setHolidays(holidaySnap.docs.map((d) => d.data() as Holiday));
      setSettings(settingsSnap.exists() ? (settingsSnap.data() as ClinicSettings) : null);
    } catch (err) {
      console.error('Failed loading public clinic data:', err);
    }
  }, [isLegacyRoute]);

  useEffect(() => {
    if (!isLegacyRoute) return;
    loadPublicClinicData();
  }, [isLegacyRoute, loadPublicClinicData, route.view]);

  // Zero-setup directory applies strictly to verified legacy root Suraksha clinic; never to other tenants.
  const { doctors: mergedDoctors, schedules: mergedSchedules } = useMemo(() => {
    if (!isLegacyRoute) {
      return { doctors: [] as Doctor[], schedules: [] as Schedule[] };
    }
    return mergeClinicDirectory(dbDoctors, dbSchedules);
  }, [isLegacyRoute, dbDoctors, dbSchedules]);

  const activeClinic = useMemo(() => {
    if (!tenant.clinic || !tenantMatchesRoute) return null;
    if (isLegacySurakshaClinic(tenant.clinic)) {
      return applyLegacyClinicSettings(tenant.clinic, settings);
    }
    return tenant.clinic;
  }, [tenant.clinic, tenantMatchesRoute, settings]);

  // Strictly isolated public doctor/schedule/slot/holiday loader for non-legacy tenant clinics (e.g. /suniti).
  // NEVER touches root Suraksha collections or INITIAL_DOCTORS.
  const loadTenantPublicData = useCallback(async () => {
    if (!activeClinic || isLegacySurakshaClinic(activeClinic)) {
      setTenantDoctors([]);
      setTenantSchedules([]);
      setTenantSlotsById({});
      setTenantHolidays([]);
      return;
    }
    const clinicId = activeClinic.clinicId;
    try {
      const [docSnap, schedSnap, slotSnap, holidaySnap] = await Promise.all([
        getDocs(query(collection(db, 'clinics', clinicId, 'doctors'), limit(150))),
        getDocs(query(collection(db, 'clinics', clinicId, 'schedules'), limit(250))),
        getDocs(query(collection(db, 'clinics', clinicId, 'daily_slots'), limit(300))),
        getDocs(query(collection(db, 'clinics', clinicId, 'holidays'), limit(150))),
      ]);
      const loadedDocs = docSnap.docs
        .map((d) => d.data() as Doctor)
        .sort(
          (a, b) =>
            (a.displayOrder ?? 999) - (b.displayOrder ?? 999) ||
            a.name.localeCompare(b.name)
        );
      setTenantDoctors(loadedDocs);
      setTenantSchedules(schedSnap.docs.map((d) => d.data() as Schedule));
      const slotMap: Record<string, DailySlot> = {};
      for (const sDoc of slotSnap.docs) {
        const sData = sDoc.data() as DailySlot;
        slotMap[sData.slotId] = sData;
      }
      setTenantSlotsById(slotMap);
      setTenantHolidays(holidaySnap.docs.map((d) => d.data() as Holiday));
    } catch (err) {
      console.error(`Failed loading tenant clinic data for ${clinicId}:`, err);
      setTenantDoctors([]);
      setTenantSchedules([]);
      setTenantSlotsById({});
      setTenantHolidays([]);
    }
  }, [activeClinic]);

  useEffect(() => {
    if (!activeClinic || isLegacySurakshaClinic(activeClinic)) {
      setTenantDoctors([]);
      setTenantSchedules([]);
      setTenantSlotsById({});
      setTenantHolidays([]);
      return;
    }
    if (route.view !== 'patient' && route.view !== 'doctor') return;
    void loadTenantPublicData();
  }, [activeClinic, route.view, loadTenantPublicData]);

  // Dedicated Master Admin Authentication Portal (`/master`)
  if (route.view === 'master-placeholder') {
    return (
      <MasterAdminPortal
        lang={lang}
        onToggleLang={toggleLang}
        onBack={() => navigate({ view: 'patient', clinicSlug: null })}
        onOpenClinicAdmin={(slug) =>
          normalizeClinicSlug(slug) === 'suraksha'
            ? navigate({ view: 'admin-login' })
            : navigate({ view: 'clinic-admin-login', clinicSlug: slug })
        }
      />
    );
  }

  if (route.view === 'invalid-tenant') {
    return (
      <TenantStateView
        kind="invalid"
        slug={route.clinicSlug}
        message={
          route.clinicSlug
            ? `No registered clinic page was found for "/c/${route.clinicSlug}".`
            : 'Invalid clinic identifier in URL.'
        }
        lang={lang}
        onGoHome={() => navigate({ view: 'patient', clinicSlug: null })}
      />
    );
  }

  if (route.view === 'verify') {
    return (
      <VerifyBookingPage
        token={route.token}
        lang={lang}
        onToggleLang={toggleLang}
        onBack={() => navigate({ view: 'patient', clinicSlug: null })}
      />
    );
  }

  if (
    route.view === 'admin-login' ||
    route.view === 'admin-dashboard' ||
    isLegacyClinicAdminRoute
  ) {
    if (!authReady || adminCheckLoading) {
      return (
        <div className="min-h-screen bg-[#EEF2F6] flex items-center justify-center text-sm text-[#072947] font-medium">
          {lang === 'bn' ? 'যাচাই করা হচ্ছে...' : 'Checking authorization...'}
        </div>
      );
    }

    if (!user) {
      return (
        <AdminLogin
          lang={lang}
          onToggleLang={toggleLang}
        />
      );
    }

    if (!isAuthorizedAdmin) {
      return (
        <div className="min-h-screen bg-[#EEF2F6] flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-white border border-slate-200 rounded-xl p-6 text-center space-y-4">
            <h1 className="text-xl font-bold text-[#0F2238]">
              {lang === 'bn' ? 'অনুমতি নেই' : 'Access Denied'}
            </h1>
            <p className="text-sm text-slate-600 leading-relaxed">
              {user.email === 'chayan.sg@gmail.com' && !user.emailVerified
                ? lang === 'bn'
                  ? 'আপনার অ্যাডমিন ইমেইলটি এখনও যাচাই (verify) করা হয়নি। অনুগ্রহ করে Google Sign-In ব্যবহার করুন অথবা Firebase Authentication-এ ইমেইল যাচাই করুন।'
                  : 'Your administrator email is not verified yet. Please sign in with Google Sign-In or verify this email address in Firebase Authentication.'
                : lang === 'bn'
                ? `(${user.email || 'এই অ্যাকাউন্ট'}) ক্লিনিক অ্যাডমিন হিসেবে অনুমোদিত নয়।`
                : `${user.email || 'This account'} is not authorized to access the Surokkha Admin Dashboard.`}
            </p>
            <div className="flex gap-2 justify-center">
              <button
                type="button"
                onClick={async () => {
                  await signOut(auth);
                  navigate({ view: 'admin-login' }, true);
                }}
                className="min-h-[42px] px-4 rounded-lg bg-[#072947] text-white text-sm font-semibold"
              >
                {lang === 'bn' ? 'লগআউট করুন' : 'Sign Out'}
              </button>
              <button
                type="button"
                onClick={() => navigate({ view: 'patient', clinicSlug: null })}
                className="min-h-[42px] px-4 rounded-lg border border-slate-300 text-sm font-semibold text-[#0F2238]"
              >
                {lang === 'bn' ? 'বুকিং সাইটে যান' : 'Patient Portal'}
              </button>
            </div>
          </div>
        </div>
      );
    }

    return (
      <AdminDashboard
        clinic={activeClinic ?? undefined}
        user={user}
        doctors={mergedDoctors}
        schedules={mergedSchedules}
        slotsById={slotsById}
        holidays={holidays}
        settings={settings}
        clinicHealthWarning={surakshaHealthWarning}
        lang={lang}
        onToggleLang={toggleLang}
        onLoggedOut={() => navigate({ view: 'admin-login' }, true)}
        onRefreshPublic={loadPublicClinicData}
      />
    );
  }

  // Tenant resolution states for patient & doctor routes (also guards against stale-slug frames)
  if (tenant.status === 'invalid') {
    return (
      <TenantStateView
        kind="invalid"
        slug={tenant.slug ?? expectedSlug}
        message={tenant.errorMessage}
        lang={lang}
        onGoHome={() => navigate({ view: 'patient', clinicSlug: null })}
      />
    );
  }

  if (tenant.status === 'suspended') {
    return (
      <TenantStateView
        kind="suspended"
        slug={tenant.slug ?? expectedSlug}
        clinic={tenant.clinic}
        message={tenant.errorMessage}
        lang={lang}
        onGoHome={() => navigate({ view: 'patient', clinicSlug: null })}
      />
    );
  }

  if (tenant.status === 'loading' || !tenantMatchesRoute || !activeClinic) {
    return (
      <TenantStateView
        kind="loading"
        slug={expectedSlug ?? tenant.slug}
        lang={lang}
        onGoHome={() => navigate({ view: 'patient', clinicSlug: null })}
      />
    );
  }

  // Dedicated Clinic-Scoped Admin Portal (`/c/:slug/admin`)
  if (route.view === 'clinic-admin-login' || route.view === 'clinic-admin-dashboard') {
    return (
      <ClinicAdminPortal
        clinic={activeClinic}
        lang={lang}
        onToggleLang={toggleLang}
        onBackToClinic={() =>
          navigate({ view: 'patient', clinicSlug: route.clinicSlug })
        }
        photoDrafts={photoDraftsByClinic[activeClinic.clinicId] || []}
        onAddPhotoDrafts={addPhotoDrafts}
        onRemovePhotoDraft={(key) =>
          removePhotoDraft(activeClinic.clinicId, key)
        }
      />
    );
  }

  if (route.view === 'doctor') {
    const selectedDoctor = isLegacyTenantReady
      ? mergedDoctors.find((d) => d.doctorId === route.doctorId)
      : tenantDoctors.find((d) => d.doctorId === route.doctorId);

    if (!selectedDoctor) {
      return (
        <TenantStateView
          kind="doctor-unavailable"
          slug={activeClinic.slug}
          clinic={activeClinic}
          doctorId={route.doctorId}
          lang={lang}
          onGoHome={() =>
            navigate({
              view: 'patient',
              clinicSlug: route.clinicSlug,
            })
          }
        />
      );
    }

    return (
      <DoctorBookingPage
        clinic={activeClinic}
        doctor={selectedDoctor}
        schedules={isLegacyTenantReady ? mergedSchedules : tenantSchedules}
        slotsById={isLegacyTenantReady ? slotsById : tenantSlotsById}
        holidays={isLegacyTenantReady ? holidays : tenantHolidays}
        lang={lang}
        onToggleLang={toggleLang}
        onBack={() =>
          navigate({
            view: 'patient',
            clinicSlug: route.clinicSlug,
          })
        }
        onBookingCompleted={isLegacyTenantReady ? loadPublicClinicData : loadTenantPublicData}
      />
    );
  }

  return (
    <PatientPortal
      clinic={activeClinic}
      doctors={isLegacyTenantReady ? mergedDoctors : tenantDoctors}
      schedules={isLegacyTenantReady ? mergedSchedules : tenantSchedules}
      slotsById={isLegacyTenantReady ? slotsById : tenantSlotsById}
      holidays={isLegacyTenantReady ? holidays : tenantHolidays}
      lang={lang}
      onToggleLang={toggleLang}
      photoDrafts={photoDraftsByClinic[activeClinic.clinicId] || []}
      onAddPhotoDrafts={addPhotoDrafts}
      onRemovePhotoDraft={(key) =>
        removePhotoDraft(activeClinic.clinicId, key)
      }
      onSelectDoctor={(doctorId) =>
        navigate({
          view: 'doctor',
          doctorId,
          clinicSlug: route.clinicSlug,
        })
      }
    />
  );
}

export default function App() {
  const [route, setRoute] = useState<AppRouteState>(readCurrentRoute);

  const navigate = useCallback((next: AppRouteState, replace = false) => {
    setRoute(next);
    const targetPath = buildRoutePath(next);
    if (replace) {
      window.history.replaceState({}, '', targetPath);
    } else {
      window.history.pushState({}, '', targetPath);
    }
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, []);

  useEffect(() => {
    const onRouteChange = () => setRoute(readCurrentRoute());
    window.addEventListener('popstate', onRouteChange);
    window.addEventListener('hashchange', onRouteChange);
    return () => {
      window.removeEventListener('popstate', onRouteChange);
      window.removeEventListener('hashchange', onRouteChange);
    };
  }, []);

  const initialSlug =
    route.view === 'patient' ||
    route.view === 'doctor' ||
    route.view === 'clinic-admin-login' ||
    route.view === 'clinic-admin-dashboard'
      ? route.clinicSlug
      : route.view === 'invalid-tenant'
      ? route.clinicSlug
      : null;

  const providerKey = initialSlug === null ? '__legacy_root__' : `slug:${initialSlug.toLowerCase()}`;

  return (
    <ErrorBoundary>
      <TenantProvider key={providerKey} initialSlug={initialSlug}>
        <AppInner route={route} navigate={navigate} />
      </TenantProvider>
    </ErrorBoundary>
  );
}


