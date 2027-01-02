import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  onAuthStateChanged,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import { collection, doc, getDoc, getDocs, limit, query } from 'firebase/firestore';
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  Lock,
  ShieldCheck,
} from 'lucide-react';
import {
  canAccessClinic,
  EMPTY_SESSION_ROLE,
  GENERIC_PASSWORD_RESET_MESSAGE_BN,
  GENERIC_PASSWORD_RESET_MESSAGE_EN,
  isValidEmailAddress,
  mapFirebaseAuthError,
  resolveClinicLoginEmail,
  resolveFirebaseSessionRole,
  validatePasswordResetInput,
} from '../lib/authRoleService';
import { resolveClinicCollectionPaths } from '../lib/clinicCollectionPaths';
import { auth, db, googleProvider } from '../lib/firebase';
import type { DoctorPhotoImportDraft } from '../lib/saasServiceInterfaces';
import type {
  AuthorizedSessionRole,
  Clinic,
  ClinicSettings,
  DailySlot,
  Doctor,
  Holiday,
  Language,
  Schedule,
} from '../types';
import { AdminDashboard } from './AdminDashboard';

interface Props {
  clinic: Clinic;
  lang: Language;
  onToggleLang: () => void;
  onBackToClinic: () => void;
  photoDrafts?: DoctorPhotoImportDraft[];
  onAddPhotoDrafts?: (drafts: DoctorPhotoImportDraft[]) => void;
  onRemovePhotoDraft?: (key: string) => void;
}

/**
 * Clinic-Scoped Admin Authentication & Portal (`/c/:slug/admin`).
 *
 * SECURITY:
 * - Shows ONLY the active clinic's identity (zero cross-clinic branding leakage).
 * - Enforces strict `canAccessClinic(sessionRole, clinic.clinicId)` backed by Firestore
 *   `/clinic_admins/{uid}` (or `/master_admins/{uid}`).
 * - Blocks Clinic A's administrator from accessing Clinic B's portal or data.
 */
export function ClinicAdminPortal({
  clinic,
  lang,
  onToggleLang,
  onBackToClinic,
  photoDrafts = [],
  onAddPhotoDrafts,
  onRemovePhotoDraft,
}: Props) {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [sessionRole, setSessionRole] = useState<AuthorizedSessionRole>(EMPTY_SESSION_ROLE);
  const [roleLoading, setRoleLoading] = useState(false);

  const [mode, setMode] = useState<'login' | 'reset'>('login');
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [slotsById, setSlotsById] = useState<Record<string, DailySlot>>({});
  const [holidays, setHolidays] = useState<Holiday[]>([]);
  const [settings, setSettings] = useState<ClinicSettings | null>(null);
  const [clinicHealthWarning, setClinicHealthWarning] = useState<string | null>(null);
  const [tenantDataLoaded, setTenantDataLoaded] = useState(false);

  const clinicName = lang === 'bn' && clinic.nameBn ? clinic.nameBn : clinic.name;
  const clinicScopedDrafts = photoDrafts.filter((d) => d.clinicId === clinic.clinicId);

  const loadTenantAdminData = useCallback(async () => {
    const paths = resolveClinicCollectionPaths(clinic);
    try {
      const [docSnap, schedSnap, slotSnap, holidaySnap, settingsSnap] = await Promise.all([
        getDocs(query(collection(db, paths.doctors), limit(150))),
        getDocs(query(collection(db, paths.schedules), limit(250))),
        getDocs(query(collection(db, paths.dailySlots), limit(300))),
        getDocs(query(collection(db, paths.holidays), limit(150))),
        getDoc(doc(db, paths.settings, paths.settingsDocId)),
      ]);

      const loadedDocs = docSnap.docs
        .map((d) => d.data() as Doctor)
        .sort(
          (a, b) =>
            (a.displayOrder ?? 999) - (b.displayOrder ?? 999) ||
            a.name.localeCompare(b.name)
        );
      setDoctors(loadedDocs);
      setSchedules(schedSnap.docs.map((d) => d.data() as Schedule));
      const map: Record<string, DailySlot> = {};
      for (const sDoc of slotSnap.docs) {
        const sData = sDoc.data() as DailySlot;
        map[sData.slotId] = sData;
      }
      setSlotsById(map);
      setHolidays(holidaySnap.docs.map((d) => d.data() as Holiday));
      setSettings(settingsSnap.exists() ? (settingsSnap.data() as ClinicSettings) : null);

      // Authenticated governance health check for this tenant (explains permission-denied causes clearly)
      try {
        const govSnap = await getDoc(doc(db, 'clinics', clinic.clinicId));
        if (!govSnap.exists()) {
          setClinicHealthWarning(
            lang === 'bn'
              ? `Firestore-এ "/clinics/${clinic.clinicId}" ডকুমেন্টটি এখনও নেই — তাই রোগীরা অ্যাপয়েন্টমেন্ট বুক করতে পারবে না (permission-denied)। /master পেজে গিয়ে "${clinic.name}" রেজিস্টার করুন (status: active, prefix: ${clinic.bookingPrefix || 'SUN'})।`
              : `Firestore document "/clinics/${clinic.clinicId}" does not exist yet — patient bookings will fail with permission-denied. Open /master and register "${clinic.name}" (status: active, prefix: ${clinic.bookingPrefix || 'SUN'}).`
          );
        } else {
          const gov = govSnap.data() as {
            status?: string;
            bookingPrefix?: string;
            managementService?: { mode?: string; ownerAuthorized?: boolean; authorizationScope?: string[] };
          };
          const warnings: string[] = [];
          if (gov.status !== 'active') {
            warnings.push(
              lang === 'bn'
                ? `ক্লিনিকের status এখন "${gov.status || 'missing'}" (বুকিং চালু করতে "active" হতে হবে)।`
                : `Clinic status is "${gov.status || 'missing'}" (must be "active" for bookings).`
            );
          }
          const expectedPrefix = (clinic.bookingPrefix || '').trim().toUpperCase();
          if (expectedPrefix && typeof gov.bookingPrefix === 'string' && gov.bookingPrefix.trim().toUpperCase() !== expectedPrefix) {
            warnings.push(
              lang === 'bn'
                ? `Booking Prefix মিলছে না: Firestore-এ "${gov.bookingPrefix}", অ্যাপে "${expectedPrefix}"। /master → Manage থেকে ঠিক করুন।`
                : `Booking Prefix mismatch: Firestore has "${gov.bookingPrefix}", app expects "${expectedPrefix}". Fix in /master → Manage.`
            );
          }
          const isMasterOnly =
            sessionRole.role === 'master_admin' &&
            !sessionRole.assignedClinicIds.includes(clinic.clinicId);
          const northfoldAuthorized =
            gov.managementService?.mode === 'NORTHFOLD_MANAGED' &&
            gov.managementService?.ownerAuthorized === true;
          if (isMasterOnly && !northfoldAuthorized) {
            warnings.push(
              lang === 'bn'
                ? `আপনি Master Admin হিসেবে ঢুকেছেন, কিন্তু এই ক্লিনিকে আপনার UID Owner/Admin হিসেবে যুক্ত নয় (এবং Northfold Ops locked)। তাই ডাক্তার/সময়সূচি/ওয়াক-ইন বুকিংয়ে permission error আসবে — /master → Owner থেকে আপনার UID যুক্ত করুন।`
                : `Signed in as Master Admin only, and this clinic is not authorized for Northfold Ops (nor is your UID assigned in /clinic_admins). Writes to doctors, schedules, and walk-in bookings will fail with permission-denied until assigned in /master → Owner.`
            );
          }
          setClinicHealthWarning(warnings.length > 0 ? warnings.join(' ') : null);
        }
      } catch (govErr) {
        console.warn(`Could not read /clinics/${clinic.clinicId} health check:`, govErr);
        setClinicHealthWarning(null);
      }
    } catch (err) {
      console.error(`Failed loading tenant admin data for ${clinic.clinicId}:`, err);
    } finally {
      setTenantDataLoaded(true);
    }
  }, [clinic, lang, sessionRole.assignedClinicIds, sessionRole.role]);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (currentUser) => {
      setUser(currentUser);
      setAuthReady(true);
      if (!currentUser) {
        setSessionRole(EMPTY_SESSION_ROLE);
        setTenantDataLoaded(false);
        return;
      }
      setRoleLoading(true);
      try {
        const resolved = await resolveFirebaseSessionRole(currentUser, db);
        setSessionRole(resolved);
      } finally {
        setRoleLoading(false);
      }
    });
    return unsub;
  }, [clinic.clinicId]);

  const authorizedForThisClinic = canAccessClinic(sessionRole, clinic.clinicId);

  useEffect(() => {
    if (!user || !authorizedForThisClinic) return;
    void loadTenantAdminData();
  }, [user, authorizedForThisClinic, loadTenantAdminData]);

  async function handleLogin(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setLoading(true);
    try {
      const trimmed = identifier.trim();
      const email = isValidEmailAddress(trimmed)
        ? trimmed
        : await resolveClinicLoginEmail(clinic.clinicId, trimmed);
      await signInWithEmailAndPassword(auth, email, password);
      setPassword('');
    } catch (err) {
      setError(mapFirebaseAuthError(err, lang));
    } finally {
      setLoading(false);
    }
  }

  async function handleReset(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const validationErr = validatePasswordResetInput(identifier);
    if (validationErr) {
      setError(validationErr);
      return;
    }
    setLoading(true);
    try {
      const trimmed = identifier.trim();
      if (isValidEmailAddress(trimmed)) {
        await sendPasswordResetEmail(auth, trimmed).catch(() => {});
      } else {
        const email = await resolveClinicLoginEmail(clinic.clinicId, trimmed).catch(() => '');
        if (email) {
          await sendPasswordResetEmail(auth, email).catch(() => {});
        }
      }
      setNotice(
        lang === 'bn'
          ? GENERIC_PASSWORD_RESET_MESSAGE_BN
          : GENERIC_PASSWORD_RESET_MESSAGE_EN
      );
    } catch (err) {
      setError(mapFirebaseAuthError(err, lang));
    } finally {
      setLoading(false);
    }
  }

  async function handleGoogleLogin() {
    setError(null);
    setNotice(null);
    setGoogleLoading(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (!msg.includes('popup-closed-by-user')) {
        setError(mapFirebaseAuthError(err, lang));
      }
    } finally {
      setGoogleLoading(false);
    }
  }

  if (authReady && !roleLoading && user && authorizedForThisClinic) {
    if (!tenantDataLoaded) {
      return (
        <div className="min-h-screen bg-[var(--clinic-surface,#F4F8FC)] flex items-center justify-center p-6">
          <div className="flex items-center gap-2.5 text-sm font-medium text-slate-700">
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>
              {lang === 'bn'
                ? `${clinicName} ড্যাশবোর্ড লোড হচ্ছে...`
                : `Loading ${clinicName} dashboard...`}
            </span>
          </div>
        </div>
      );
    }

    return (
      <AdminDashboard
        clinic={clinic}
        user={user}
        doctors={doctors}
        schedules={schedules}
        slotsById={slotsById}
        holidays={holidays}
        settings={settings}
        lang={lang}
        onToggleLang={onToggleLang}
        onLoggedOut={() => {
          void signOut(auth);
        }}
        onRefreshPublic={loadTenantAdminData}
        clinicHealthWarning={clinicHealthWarning}
        photoDrafts={clinicScopedDrafts}
        onAddPhotoDrafts={onAddPhotoDrafts}
        onRemovePhotoDraft={onRemovePhotoDraft}
      />
    );
  }

  return (
    <div className="min-h-screen bg-[var(--clinic-surface,#F4F8FC)] flex flex-col">
      <header className="bg-[var(--clinic-primary,#0B3B66)] text-white px-4 sm:px-6 h-16 flex items-center justify-between">
        <div className="flex items-center gap-2.5 min-w-0">
          <ShieldCheck className="w-5 h-5 text-white/80 shrink-0" />
          <div className="min-w-0">
            <span className="block text-sm sm:text-base font-bold truncate">
              {clinicName} — {lang === 'bn' ? 'অ্যাডমিন পোর্টাল' : 'Admin Portal'}
            </span>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onBackToClinic}
            className="min-h-[36px] px-3 rounded-lg border border-white/25 bg-white/10 text-xs font-medium text-white hover:bg-white/20"
          >
            {lang === 'bn' ? 'পোর্টাল' : 'Clinic Page'}
          </button>
          <button
            type="button"
            onClick={onToggleLang}
            className="min-h-[36px] px-3 rounded-lg border border-white/25 bg-white/10 text-xs font-semibold text-white hover:bg-white/20"
          >
            {lang === 'bn' ? 'English' : 'বাংলা'}
          </button>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center p-4 sm:p-6">
        {!authReady || roleLoading ? (
          <div className="flex items-center gap-2.5 text-sm font-medium text-slate-700">
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>Checking clinic authorization...</span>
          </div>
        ) : user && !authorizedForThisClinic ? (
          <div className="w-full max-w-md bg-white border border-red-200 rounded-2xl p-6 text-center space-y-4">
            <div className="w-12 h-12 rounded-full bg-red-100 text-red-700 flex items-center justify-center mx-auto">
              <Lock className="w-6 h-6" />
            </div>
            <h1 className="text-lg font-bold text-[#0F2238]">
              Access Denied — Cross-Clinic Protection
            </h1>
            <p className="text-xs text-slate-600 leading-relaxed">
              Your account (<span className="font-mono">{user.email || user.uid}</span>) is not
              authorized to administer <strong>{clinicName}</strong> ({clinic.clinicId}).
              {!user.emailVerified ? ' Your email address is also unverified.' : ''}
            </p>
            <div className="flex justify-center gap-2">
              <button
                type="button"
                onClick={() => signOut(auth)}
                className="min-h-[40px] px-4 rounded-lg bg-[var(--clinic-primary,#0B3B66)] text-white text-xs font-semibold"
              >
                Sign Out
              </button>
              <button
                type="button"
                onClick={onBackToClinic}
                className="min-h-[40px] px-4 rounded-lg border border-slate-300 text-xs font-semibold text-slate-800"
              >
                Back to Clinic
              </button>
            </div>
          </div>
        ) : (
          <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 shadow-sm">
            <div className="flex items-center gap-3 mb-5">
              <div className="w-10 h-10 rounded-lg bg-slate-100 text-[var(--clinic-primary,#0B3B66)] flex items-center justify-center shrink-0">
                <Lock className="w-5 h-5" />
              </div>
              <div>
                <h1 className="text-lg font-bold text-[#0F2238]">
                  {mode === 'reset' ? 'Reset Clinic Admin Password' : 'Clinic Admin Sign In'}
                </h1>
                <p className="text-xs text-slate-600">
                  {clinicName} · <span className="font-mono">{clinic.clinicId}</span>
                </p>
              </div>
            </div>

            {mode === 'login' ? (
              <form onSubmit={handleLogin} className="space-y-4">
                <div>
                  <label htmlFor="clinic-admin-id" className="block text-xs font-semibold text-slate-700 mb-1">
                    Registered Email or Clinic Admin User ID
                  </label>
                  <input
                    id="clinic-admin-id"
                    type="text"
                    autoComplete="username"
                    required
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    placeholder="admin@clinic.example"
                    className="w-full min-h-[44px] px-3.5 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--clinic-primary,#0B3B66)]"
                  />
                  <p className="text-[11px] text-slate-500 mt-1">
                    Use your registered verified email (or Google Sign-In) on static Firebase Hosting. Custom User IDs require the backend server.
                  </p>
                </div>
                <div>
                  <label htmlFor="clinic-admin-pw" className="block text-xs font-semibold text-slate-700 mb-1">
                    Password
                  </label>
                  <input
                    id="clinic-admin-pw"
                    type="password"
                    autoComplete="current-password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full min-h-[44px] px-3.5 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--clinic-primary,#0B3B66)]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={loading}
                  className="w-full min-h-[46px] rounded-lg bg-[var(--clinic-primary,#0B3B66)] text-white text-sm font-semibold hover:bg-[var(--clinic-accent,#0E4D85)] flex items-center justify-center gap-2 disabled:opacity-70"
                >
                  {loading && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>Sign In</span>
                </button>
                <div className="text-right">
                  <button
                    type="button"
                    onClick={() => {
                      setMode('reset');
                      setError(null);
                      setNotice(null);
                    }}
                    className="text-xs font-medium text-[var(--clinic-primary,#0B3B66)] hover:underline"
                  >
                    Forgot password?
                  </button>
                </div>
              </form>
            ) : (
              <form onSubmit={handleReset} className="space-y-4">
                <p className="text-xs text-slate-600 leading-relaxed">
                  Enter your Clinic Admin User ID or registered Firebase Auth email to request a
                  secure password reset link.
                </p>
                <input
                  type="text"
                  required
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  className="w-full min-h-[44px] px-3.5 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--clinic-primary,#0B3B66)]"
                />
                <button
                  type="submit"
                  disabled={loading}
                  className="w-full min-h-[46px] rounded-lg bg-[var(--clinic-primary,#0B3B66)] text-white text-sm font-semibold hover:bg-[var(--clinic-accent,#0E4D85)] flex items-center justify-center gap-2 disabled:opacity-70"
                >
                  {loading && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>Send Reset Link</span>
                </button>
                <div className="text-center">
                  <button
                    type="button"
                    onClick={() => {
                      setMode('login');
                      setError(null);
                      setNotice(null);
                    }}
                    className="text-xs font-medium text-[var(--clinic-primary,#0B3B66)] hover:underline"
                  >
                    Back to Sign In
                  </button>
                </div>
              </form>
            )}

            <div className="relative my-5">
              <div className="border-t border-slate-200" />
              <span className="absolute left-1/2 -translate-x-1/2 -top-2.5 bg-white px-2 text-[11px] text-slate-500">
                or
              </span>
            </div>

            <button
              type="button"
              disabled={googleLoading}
              onClick={handleGoogleLogin}
              className="w-full min-h-[44px] px-4 rounded-lg border border-slate-300 bg-white text-sm font-semibold text-[#0F2238] hover:bg-slate-50 flex items-center justify-center gap-2 disabled:opacity-70"
            >
              {googleLoading && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>Sign In with Authorized Google Account</span>
            </button>

            {error && (
              <div className="mt-4 p-3 rounded-lg bg-red-50 border border-red-200 text-red-800 text-xs flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}
            {notice && (
              <div className="mt-4 p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{notice}</span>
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
