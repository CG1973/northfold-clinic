import { useEffect, useState, type FormEvent } from 'react';
import {
  onAuthStateChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  Loader2,
  Lock,
  LogOut,
  ShieldCheck,
} from 'lucide-react';
import {
  canActivateMasterPortal,
  canManagePlatform,
  EMPTY_SESSION_ROLE,
  fetchAuthSetupStatus,
  formatRoleReadErrorHint,
  GENERIC_PASSWORD_RESET_MESSAGE_BN,
  GENERIC_PASSWORD_RESET_MESSAGE_EN,
  isValidEmailAddress,
  mapFirebaseAuthError,
  MASTER_ADMIN_HANDLE,
  requestMasterBootstrapCheck,
  resolveFirebaseSessionRole,
  resolveMasterLoginEmail,
  validatePasswordResetInput,
  type AuthSetupStatus,
  type MasterBootstrapCheckOutcome,
} from '../lib/authRoleService';
import { MasterClinicManager } from './MasterClinicManager';
import { auth, db, googleProvider } from '../lib/firebase';
import type { AuthorizedSessionRole, Language } from '../types';

interface Props {
  lang: Language;
  onToggleLang: () => void;
  onBack: () => void;
  onOpenClinicAdmin?: (slug: string) => void;
}

/**
 * Dedicated Master Admin Authentication Portal (`/master`).
 *
 * SECURITY GUARANTEES:
 * - Separate from all Clinic Admin portals.
 * - No hardcoded passwords or credentials anywhere in frontend code.
 * - Typing "northfoldadmin" or signing in with any email NEVER grants Master Admin access by itself.
 * - Access requires a verified Firebase Auth account (`emailVerified === true`) AND a server-protected
 *   `/master_admins/{uid}` document with `role: "master_admin"` and `status: "active"`.
 */
export function MasterAdminPortal({
  lang,
  onToggleLang,
  onBack,
  onOpenClinicAdmin,
}: Props) {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [sessionRole, setSessionRole] = useState<AuthorizedSessionRole>(EMPTY_SESSION_ROLE);
  const [roleLoading, setRoleLoading] = useState(false);
  const [setupStatus, setSetupStatus] = useState<AuthSetupStatus | null>(null);
  const [setupLoaded, setSetupLoaded] = useState(false);
  const [bootstrapOutcome, setBootstrapOutcome] = useState<MasterBootstrapCheckOutcome | null>(null);

  const [mode, setMode] = useState<'login' | 'reset' | 'setup'>('login');
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copiedUid, setCopiedUid] = useState(false);

  useEffect(() => {
    void fetchAuthSetupStatus()
      .then(setSetupStatus)
      .finally(() => setSetupLoaded(true));
  }, []);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (currentUser) => {
      setUser(currentUser);
      setAuthReady(true);
      if (!currentUser) {
        setSessionRole(EMPTY_SESSION_ROLE);
        setBootstrapOutcome(null);
        return;
      }
      setRoleLoading(true);
      try {
        const [resolved, outcome] = await Promise.all([
          resolveFirebaseSessionRole(currentUser, db),
          requestMasterBootstrapCheck(currentUser),
        ]);
        setSessionRole(resolved);
        setBootstrapOutcome(outcome);
      } finally {
        setRoleLoading(false);
      }
    });
    return unsub;
  }, []);

  const bootstrapCheck = bootstrapOutcome?.result ?? null;
  const bootstrapError = bootstrapOutcome?.error ?? null;
  const isStaticHostingMode = bootstrapOutcome?.status === 'backend_unavailable';
  const serverApiUnavailable = setupLoaded && setupStatus === null;

  // Security gate: ALWAYS requires verified active Firestore /master_admins/{uid}.
  // When backend API is reachable, ALSO requires cryptographically verified server checks.
  // Any real HTTP 401/403 denial or server/network error fails closed.
  const isVerifiedMaster = canActivateMasterPortal(sessionRole, bootstrapOutcome);

  async function handleMasterLogin(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setLoading(true);
    try {
      const trimmed = identifier.trim();
      const email = isValidEmailAddress(trimmed)
        ? trimmed
        : await resolveMasterLoginEmail(trimmed);
      await signInWithEmailAndPassword(auth, email, password);
      setPassword('');
    } catch (err) {
      setError(mapFirebaseAuthError(err, lang));
    } finally {
      setLoading(false);
    }
  }

  async function handleMasterReset(e: FormEvent) {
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
        await sendPasswordResetEmail(auth, trimmed).catch(() => {
          // Do not expose whether an account exists
        });
      } else {
        const email = await resolveMasterLoginEmail(trimmed).catch(() => '');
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

  async function handleSendVerification() {
    if (!user) return;
    setError(null);
    setNotice(null);
    try {
      await sendEmailVerification(user);
      setNotice(
        lang === 'bn'
          ? 'আপনার ইমেইলে যাচাইকরণ লিঙ্ক পাঠানো হয়েছে। যাচাইয়ের পর পুনরায় লগইন করুন।'
          : 'Verification email sent. Please verify your email address, then sign out and sign in again.'
      );
    } catch (err) {
      setError(mapFirebaseAuthError(err, lang));
    }
  }

  async function handleCopyUid() {
    if (!user?.uid) return;
    try {
      await navigator.clipboard.writeText(user.uid);
      setCopiedUid(true);
      setTimeout(() => setCopiedUid(false), 1800);
    } catch {
      // Ignore clipboard restrictions
    }
  }

  return (
    <div className="min-h-screen bg-slate-100 flex flex-col">
      <header className="bg-[#0F172A] text-white px-4 sm:px-6 h-16 flex items-center justify-between border-b border-slate-800">
        <div className="flex items-center gap-2.5 min-w-0">
          <ShieldCheck className="w-5 h-5 text-sky-400 shrink-0" />
          <div className="min-w-0">
            <span className="block text-sm sm:text-base font-bold tracking-tight truncate">
              {lang === 'bn' ? 'মাস্টার অ্যাডমিন পোর্টাল' : 'Master Admin Portal'}
            </span>
            <span className="hidden sm:block text-[11px] text-slate-400 leading-none">
              Platform Governance · Handle: {MASTER_ADMIN_HANDLE}
            </span>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onBack}
            className="min-h-[36px] px-3 rounded-lg border border-slate-700 bg-slate-800/80 text-xs font-medium text-slate-200 hover:bg-slate-700"
          >
            {lang === 'bn' ? 'হোম' : 'Home'}
          </button>
          <button
            type="button"
            onClick={onToggleLang}
            className="min-h-[36px] px-3 rounded-lg border border-slate-700 bg-slate-800/80 text-xs font-semibold text-white hover:bg-slate-700"
          >
            {lang === 'bn' ? 'English' : 'বাংলা'}
          </button>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center p-4 sm:p-6">
        {!authReady || roleLoading ? (
          <div className="flex items-center gap-2.5 text-sm font-medium text-slate-700">
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>
              {lang === 'bn'
                ? 'মাস্টার অ্যাডমিন অনুমতি যাচাই করা হচ্ছে...'
                : 'Verifying Master Admin authorization...'}
            </span>
          </div>
        ) : user && isVerifiedMaster ? (
          /* Verified Master Admin Console Shell */
          <div className="w-full max-w-4xl bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-sm">
            <div className="px-6 py-5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
              <div>
                <p className="text-xs font-semibold text-emerald-700 flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4" />
                  {isStaticHostingMode
                    ? 'Verified Master Admin Session (Firebase Auth + Firestore RBAC)'
                    : 'Verified Master Admin Session (Server UID + Firestore RBAC)'}
                </p>
                <h1 className="text-xl font-bold text-slate-900 mt-1">
                  Handle: {sessionRole.username || MASTER_ADMIN_HANDLE}
                </h1>
                <p className="text-xs text-slate-600 font-mono mt-0.5">
                  UID: {user.uid} · {user.email}
                </p>
              </div>
              <button
                type="button"
                onClick={() => signOut(auth)}
                className="min-h-[40px] px-4 rounded-lg border border-slate-300 bg-white text-sm font-semibold text-slate-800 hover:bg-slate-50 inline-flex items-center gap-1.5"
              >
                <LogOut className="w-4 h-4" />
                <span>{lang === 'bn' ? 'সাইন আউট' : 'Sign Out'}</span>
              </button>
            </div>

            <div className="p-6 space-y-5">
              <div className="rounded-xl border border-sky-200 bg-sky-50 p-4 text-xs text-sky-900 leading-relaxed">
                This Master Admin session is verified strictly against{' '}
                <code className="font-mono font-semibold">/master_admins/{user.uid}</code>
                {isStaticHostingMode
                  ? ' enforced by Firestore Security Rules (static hosting mode — no backend API detected).'
                  : ' and server-side Firebase ID token verification.'}{' '}
                No data migrations, billing changes, or automatic Firestore writes are triggered.
              </div>

              <MasterClinicManager
                actor={{ uid: user.uid, email: user.email }}
                lang={lang}
                onOpenClinicAdmin={onOpenClinicAdmin}
              />
            </div>
          </div>
        ) : user && !isVerifiedMaster ? (
          /* Signed in via Firebase Auth, but NOT authorized in /master_admins/{uid} */
          <div className="w-full max-w-xl bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 space-y-5">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-lg bg-amber-100 text-amber-800 flex items-center justify-center shrink-0">
                <Lock className="w-5 h-5" />
              </div>
              <div>
                <h1 className="text-lg font-bold text-slate-900">
                  {lang === 'bn'
                    ? 'মাস্টার অ্যাডমিন অনুমোদন পাওয়া যায়নি'
                    : 'Master Admin Access Not Authorized'}
                </h1>
                <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                  {!user.emailVerified
                    ? 'Your email address is not verified yet. Verify your email before role privileges can be checked.'
                    : 'Your Firebase account is signed in, but no active /master_admins record exists for this UID. Entering "northfoldadmin" or an email never grants access automatically.'}
                </p>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-slate-700">Your Verified Firebase Auth UID:</span>
                <button
                  type="button"
                  onClick={handleCopyUid}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 bg-white text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                >
                  {copiedUid ? <Check className="w-3 h-3 text-emerald-700" /> : <Copy className="w-3 h-3" />}
                  {copiedUid ? 'Copied' : 'Copy UID'}
                </button>
              </div>
              <p className="font-mono text-slate-900 break-all bg-white border border-slate-200 rounded px-2.5 py-2">
                {user.uid}
              </p>

              <div className="pt-1 space-y-1.5 border-t border-slate-200">
                <p className="font-semibold text-slate-800">Activation Verification Checklist:</p>
                <ul className="space-y-1 font-mono text-[11px]">
                  <li
                    className={
                      bootstrapCheck?.tokenVerified === true
                        ? 'text-emerald-700'
                        : isStaticHostingMode
                        ? 'text-slate-600'
                        : 'text-red-700'
                    }
                  >
                    {bootstrapCheck?.tokenVerified === true
                      ? '[PASS]'
                      : isStaticHostingMode
                      ? '[STATIC HOSTING]'
                      : bootstrapOutcome?.status === 'denied'
                      ? '[DENIED]'
                      : '[FAIL]'}{' '}
                    {isStaticHostingMode
                      ? 'Optional backend token check unavailable (Firestore RBAC enforced)'
                      : 'Server Firebase ID token signature verified'}
                  </li>
                  <li className={user.emailVerified ? 'text-emerald-700' : 'text-amber-700'}>
                    {user.emailVerified ? '[PASS]' : '[PENDING]'} Firebase email verified
                  </li>
                  {!isStaticHostingMode && (
                    <>
                      <li className={bootstrapCheck?.masterUsernameMatchesExpected ? 'text-emerald-700' : 'text-amber-700'}>
                        {bootstrapCheck?.masterUsernameMatchesExpected ? '[PASS]' : '[PENDING]'} MASTER_ADMIN_USERNAME equals &quot;northfoldadmin&quot;
                      </li>
                      <li className={bootstrapCheck?.masterEmailMatches ? 'text-emerald-700' : 'text-amber-700'}>
                        {bootstrapCheck?.masterEmailMatches ? '[PASS]' : '[PENDING]'} MASTER_ADMIN_EMAIL matches signed-in account
                      </li>
                      <li className={bootstrapCheck?.masterUidMatches ? 'text-emerald-700' : 'text-amber-700'}>
                        {bootstrapCheck?.masterUidMatches ? '[PASS]' : '[PENDING]'} MASTER_ADMIN_UID matches this UID
                      </li>
                    </>
                  )}
                  <li className={canManagePlatform(sessionRole) ? 'text-emerald-700' : 'text-amber-700'}>
                    {canManagePlatform(sessionRole) ? '[PASS]' : '[PENDING]'} Firestore master_admins/{user.uid} active
                  </li>
                </ul>
                {!canManagePlatform(sessionRole) && sessionRole.roleReadError && (
                  <p className="text-[11px] text-red-700 pt-1">
                    {formatRoleReadErrorHint(
                      sessionRole.roleReadError,
                      bootstrapCheck?.databaseId ||
                        setupStatus?.databaseId ||
                        'ai-studio-716ddfac-fc92-48a2-9c08-90bc7e40d5fe'
                    )}
                  </p>
                )}
                {bootstrapError && (
                  <p className="text-[11px] text-red-700 pt-1">{bootstrapError}</p>
                )}
              </div>

              <p className="text-slate-600 pt-1 border-t border-slate-200">
                Named Firestore database:{' '}
                <code className="font-mono font-semibold">
                  {bootstrapCheck?.databaseId || setupStatus?.databaseId || 'ai-studio-716ddfac-fc92-48a2-9c08-90bc7e40d5fe'}
                </code>
                . Create{' '}
                <code className="font-mono font-semibold">master_admins/{user.uid}</code> manually
                in Firebase Console with{' '}
                <code className="font-mono">
                  {'{ uid, username: "northfoldadmin", email, role: "master_admin", status: "active" }'}
                </code>{' '}
                plus server timestamps <code className="font-mono">createdAt</code> &amp;{' '}
                <code className="font-mono">updatedAt</code>.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              {!user.emailVerified && (
                <button
                  type="button"
                  onClick={handleSendVerification}
                  className="min-h-[42px] px-4 rounded-lg bg-[#0F172A] text-white text-xs font-semibold hover:bg-slate-800"
                >
                  Send Verification Email
                </button>
              )}
              <button
                type="button"
                onClick={() => signOut(auth)}
                className="min-h-[42px] px-4 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50"
              >
                {lang === 'bn' ? 'সাইন আউট' : 'Sign Out'}
              </button>
            </div>

            {error && (
              <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-800 text-xs flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}
            {notice && (
              <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{notice}</span>
              </div>
            )}
          </div>
        ) : (
          /* Unauthenticated Master Admin Login / Reset / Initial Setup */
          <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 shadow-sm">
            <div className="flex items-center gap-3 mb-5">
              <div className="w-10 h-10 rounded-lg bg-slate-900 text-white flex items-center justify-center shrink-0">
                <KeyRound className="w-5 h-5" />
              </div>
              <div>
                <h1 className="text-xl font-bold text-slate-900">
                  {mode === 'reset'
                    ? 'Reset Master Password'
                    : mode === 'setup'
                    ? 'Initial Master Admin Setup'
                    : 'Master Admin Sign In'}
                </h1>
                <p className="text-xs text-slate-600">
                  Platform owner access · User ID:{' '}
                  <span className="font-mono font-semibold">{MASTER_ADMIN_HANDLE}</span>
                </p>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-slate-100 text-xs font-semibold mb-5">
              <button
                type="button"
                onClick={() => {
                  setMode('login');
                  setError(null);
                  setNotice(null);
                }}
                className={`py-1.5 rounded-md ${
                  mode === 'login' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                Sign In
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('reset');
                  setError(null);
                  setNotice(null);
                }}
                className={`py-1.5 rounded-md ${
                  mode === 'reset' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                Reset
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('setup');
                  setError(null);
                  setNotice(null);
                }}
                className={`py-1.5 rounded-md ${
                  mode === 'setup' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                Setup
              </button>
            </div>

            {mode === 'login' && (
              <form onSubmit={handleMasterLogin} className="space-y-4">
                <div>
                  <label htmlFor="master-id" className="block text-xs font-semibold text-slate-700 mb-1">
                    {serverApiUnavailable
                      ? 'Registered Master Admin Email'
                      : 'Master User ID or Registered Email'}
                  </label>
                  <input
                    id="master-id"
                    type={serverApiUnavailable ? 'email' : 'text'}
                    autoComplete="username"
                    required
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    placeholder={
                      serverApiUnavailable ? 'name@example.com' : MASTER_ADMIN_HANDLE
                    }
                    className="w-full min-h-[44px] px-3.5 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-slate-900"
                  />
                  {serverApiUnavailable && (
                    <p className="text-[11px] text-slate-500 mt-1">
                      Static hosting mode: sign in with your verified Firebase Auth email or Google account.
                    </p>
                  )}
                </div>
                <div>
                  <label htmlFor="master-pw" className="block text-xs font-semibold text-slate-700 mb-1">
                    Password
                  </label>
                  <input
                    id="master-pw"
                    type="password"
                    autoComplete="current-password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full min-h-[44px] px-3.5 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-slate-900"
                  />
                </div>
                <button
                  type="submit"
                  disabled={loading}
                  className="w-full min-h-[46px] rounded-lg bg-[#0F172A] text-white text-sm font-semibold hover:bg-slate-800 flex items-center justify-center gap-2 disabled:opacity-70"
                >
                  {loading && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>Sign In to Master Portal</span>
                </button>
              </form>
            )}

            {mode === 'reset' && (
              <form onSubmit={handleMasterReset} className="space-y-4">
                <p className="text-xs text-slate-600 leading-relaxed">
                  {serverApiUnavailable
                    ? 'Enter your registered Firebase Auth email address to request a password reset link.'
                    : (
                      <>
                        Enter <code className="font-mono">{MASTER_ADMIN_HANDLE}</code> (requires{' '}
                        <code className="font-mono">MASTER_ADMIN_EMAIL</code> configured on the server)
                        or your registered Firebase Auth email.
                      </>
                    )}
                </p>
                <input
                  type={serverApiUnavailable ? 'email' : 'text'}
                  required
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  placeholder={
                    serverApiUnavailable
                      ? 'Registered Firebase Auth email'
                      : 'northfoldadmin or registered email'
                  }
                  className="w-full min-h-[44px] px-3.5 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-slate-900"
                />
                <button
                  type="submit"
                  disabled={loading}
                  className="w-full min-h-[46px] rounded-lg bg-[#0F172A] text-white text-sm font-semibold hover:bg-slate-800 flex items-center justify-center gap-2 disabled:opacity-70"
                >
                  {loading && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>Send Password Reset Link</span>
                </button>
              </form>
            )}

            {mode === 'setup' && (
              <div className="space-y-3 text-xs text-slate-700 leading-relaxed">
                <p>
                  Master Admin privileges can <strong>never</strong> be claimed from the browser.
                  Complete these steps once in Firebase Console:
                </p>
                <ol className="list-decimal pl-5 space-y-1.5">
                  <li>Create the Master Admin user in Firebase Authentication and verify its email.</li>
                  <li>
                    Set server secrets <code className="font-mono">MASTER_ADMIN_USERNAME=northfoldadmin</code>,{' '}
                    <code className="font-mono">MASTER_ADMIN_EMAIL</code>, and{' '}
                    <code className="font-mono">MASTER_ADMIN_UID</code> (your verified UID).
                  </li>
                  <li>
                    In Firestore database{' '}
                    <code className="font-mono">
                      {setupStatus?.databaseId || 'ai-studio-716ddfac-fc92-48a2-9c08-90bc7e40d5fe'}
                    </code>
                    , create <code className="font-mono">master_admins/{'{UID}'}</code> with{' '}
                    <code className="font-mono">role: "master_admin"</code> and{' '}
                    <code className="font-mono">status: "active"</code>.
                  </li>
                </ol>
                <div className="rounded-lg bg-slate-50 border border-slate-200 p-2.5 font-mono text-[11px] space-y-1">
                  <div>
                    MASTER_ADMIN_USERNAME === northfoldadmin:{' '}
                    {setupStatus?.masterUsernameMatchesExpected ? 'PASS' : 'PENDING'}
                  </div>
                  <div>
                    MASTER_ADMIN_EMAIL:{' '}
                    {setupStatus?.masterEmailMappingConfigured ? 'Configured' : 'Not set yet'}
                  </div>
                  <div>
                    MASTER_ADMIN_UID:{' '}
                    {setupStatus?.masterUidConfigured ? 'Pinned' : 'Not pinned yet'}
                  </div>
                  <div>
                    CLINIC_ADMIN_DIRECTORY_JSON:{' '}
                    {setupStatus?.clinicDirectoryConfigured ? 'Configured' : 'Not set yet'}
                  </div>
                </div>
              </div>
            )}

            {mode !== 'setup' && (
              <>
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
                  className="w-full min-h-[44px] px-4 rounded-lg border border-slate-300 bg-white text-sm font-semibold text-slate-900 hover:bg-slate-50 flex items-center justify-center gap-2 disabled:opacity-70"
                >
                  {googleLoading && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>Continue with Verified Google Account</span>
                </button>
              </>
            )}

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
