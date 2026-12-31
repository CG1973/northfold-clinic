import { useState, type FormEvent } from 'react';
import {
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
} from 'firebase/auth';
import { AlertCircle, CheckCircle2, Loader2, Lock, ShieldCheck } from 'lucide-react';
import { auth, googleProvider } from '../lib/firebase';
import type { Language } from '../types';

interface Props {
  lang: Language;
  onToggleLang: () => void;
}

export function AdminLogin({ lang, onToggleLang }: Props) {
  const [userId, setUserId] = useState('');
  const [password, setPassword] = useState('');
  const [mode, setMode] = useState<'login' | 'reset'>('login');
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function resolveEmailOnServer(inputUserId: string): Promise<string> {
    const res = await fetch('/api/admin/resolve-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: inputUserId.trim() }),
    });
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      throw new Error(
        lang === 'bn'
          ? 'লাইভ Firebase Hosting সাইটে কাস্টম User ID লগইন API চালু নেই। অনুগ্রহ করে নিচের "অনুমোদিত Google অ্যাকাউন্ট দিয়ে লগইন" বাটনটি ব্যবহার করুন।'
          : 'Custom User ID login API is not available on static Firebase Hosting. Please use "Sign In with Authorized Google Account" below.'
      );
    }
    const data = (await res.json().catch(() => ({}))) as { email?: string; error?: string };
    if (!res.ok || !data.email) {
      throw new Error(data.error || 'Invalid administrator User ID.');
    }
    return data.email;
  }

  async function handlePasswordLogin(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setLoading(true);
    try {
      const trimmed = userId.trim();
      const looksLikeEmail = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed);
      const email = looksLikeEmail ? trimmed : await resolveEmailOnServer(trimmed);
      await signInWithEmailAndPassword(auth, email, password);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Login failed.';
      if (msg.includes('auth/operation-not-allowed')) {
        setError(
          lang === 'bn'
            ? 'Firebase Console-এ Email/Password Sign-In চালু করা হয়নি। অনুগ্রহ করে নিচে Google Sign-In ব্যবহার করুন অথবা Firebase Authentication-এ Email/Password চালু করুন।'
            : 'Email/Password sign-in is not enabled in Firebase Console yet. Use Google Sign-In below or enable Email/Password in Firebase Authentication.'
        );
      } else if (msg.includes('auth/invalid-credential') || msg.includes('auth/wrong-password')) {
        setError(
          lang === 'bn' ? 'ভুল User ID বা পাসওয়ার্ড।' : 'Invalid administrator User ID or password.'
        );
      } else if (msg.includes('auth/too-many-requests')) {
        setError(
          lang === 'bn'
            ? 'অনেকবার ভুল চেষ্টা হয়েছে। কিছুক্ষণ অপেক্ষা করে আবার চেষ্টা করুন।'
            : 'Too many failed attempts. Please wait a few minutes and try again.'
        );
      } else if (msg.includes('auth/network-request-failed')) {
        setError(
          lang === 'bn'
            ? 'ইন্টারনেট সংযোগ পরীক্ষা করে আবার চেষ্টা করুন।'
            : 'Network error. Please check your internet connection and try again.'
        );
      } else if (msg.includes('auth/invalid-email')) {
        setError(
          lang === 'bn'
            ? 'সার্ভারে কনফিগার করা অ্যাডমিন ইমেইল সঠিক নয়।'
            : 'The configured administrator email on the server is invalid.'
        );
      } else {
        setError(msg);
      }
    } finally {
      setLoading(false);
    }
  }

  async function handleResetPassword(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const trimmed = userId.trim();
    if (!trimmed) {
      setError(
        lang === 'bn'
          ? 'অনুগ্রহ করে অ্যাডমিন User ID বা নিবন্ধিত ইমেইল দিন।'
          : 'Please enter your Admin User ID or registered email address.'
      );
      return;
    }
    setLoading(true);
    try {
      const looksLikeEmail = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed);
      if (looksLikeEmail) {
        await sendPasswordResetEmail(auth, trimmed).catch(() => {});
      } else {
        const email = await resolveEmailOnServer(trimmed).catch(() => '');
        if (email) {
          await sendPasswordResetEmail(auth, email).catch(() => {});
        }
      }
      setNotice(
        lang === 'bn'
          ? 'তথ্যগুলো অনুমোদিত অ্যাকাউন্টের সাথে মিললে নিবন্ধিত ইমেইলে পাসওয়ার্ড রিসেট লিঙ্ক পাঠানো হয়েছে।'
          : 'If an authorized account matches those details, a password reset link has been sent to the registered email address.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send reset email.');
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
      const msg = err instanceof Error ? err.message : 'Google sign-in failed.';
      if (!msg.includes('popup-closed-by-user')) {
        setError(msg);
      }
    } finally {
      setGoogleLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#EEF2F6] flex flex-col">
      <header className="bg-[#072947] text-white px-4 sm:px-6 h-16 flex items-center justify-between">
        <div className="flex items-center gap-2.5 min-w-0">
          <ShieldCheck className="w-5 h-5 text-[#9EC0DF] shrink-0" />
          <span className="text-sm sm:text-base font-bold tracking-tight truncate">
            {lang === 'bn' ? 'সুরক্ষা অ্যাডমিন পোর্টাল' : 'Surokkha Admin Portal'}
          </span>
        </div>
        <button
          type="button"
          onClick={onToggleLang}
          className="min-h-[38px] px-3.5 py-1.5 rounded-lg border border-white/25 bg-white/10 text-xs font-semibold text-white hover:bg-white/20"
        >
          {lang === 'bn' ? 'English' : 'বাংলা'}
        </button>
      </header>

      <main className="flex-1 flex items-center justify-center p-4 sm:p-6">
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-6 sm:p-8">
          <div className="flex items-center gap-3 mb-5">
            <div className="w-10 h-10 rounded-lg bg-[#E3EFF9] text-[#0B3B66] flex items-center justify-center shrink-0">
              <Lock className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-xl font-bold text-[#0F2238]">
                {lang === 'bn' ? 'অ্যাডমিন লগইন' : 'Admin Login'}
              </h1>
              <p className="text-xs text-slate-600">
                {lang === 'bn'
                  ? 'শুধুমাত্র অনুমোদিত ক্লিনিক অ্যাডমিনিস্ট্রেটরের জন্য'
                  : 'Authorized clinic administrator access only'}
              </p>
            </div>
          </div>

          {mode === 'login' ? (
            <form onSubmit={handlePasswordLogin} className="space-y-4">
              <div>
                <label htmlFor="admin-user-id" className="block text-xs font-semibold text-slate-700 mb-1">
                  {lang === 'bn'
                    ? 'নিবন্ধিত ইমেইল অথবা অ্যাডমিন User ID'
                    : 'Registered Email or Admin User ID'}
                </label>
                <input
                  id="admin-user-id"
                  type="text"
                  autoComplete="username"
                  required
                  value={userId}
                  onChange={(e) => setUserId(e.target.value)}
                  placeholder="admin@example.com"
                  className="w-full min-h-[44px] px-3.5 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-[#0B3B66]"
                />
                <p className="text-[11px] text-slate-500 mt-1">
                  {lang === 'bn'
                    ? 'স্ট্যাটিক Firebase Hosting-এ নিবন্ধিত ইমেইল বা Google Sign-In সরাসরি কাজ করে।'
                    : 'On static Firebase Hosting, registered email or Google Sign-In works directly without a backend.'}
                </p>
              </div>

              <div>
                <label htmlFor="admin-password" className="block text-xs font-semibold text-slate-700 mb-1">
                  {lang === 'bn' ? 'পাসওয়ার্ড' : 'Password'}
                </label>
                <input
                  id="admin-password"
                  type="password"
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full min-h-[44px] px-3.5 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-[#0B3B66]"
                />
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full min-h-[46px] rounded-lg bg-[#0B3B66] text-white text-sm font-semibold hover:bg-[#0E4D85] transition-colors flex items-center justify-center gap-2 disabled:opacity-70"
              >
                {loading && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>{lang === 'bn' ? 'লগইন করুন' : 'Sign In'}</span>
              </button>

              <div className="text-right">
                <button
                  type="button"
                  onClick={() => {
                    setMode('reset');
                    setError(null);
                    setNotice(null);
                  }}
                  className="text-xs font-medium text-[#0B3B66] hover:underline"
                >
                  {lang === 'bn' ? 'পাসওয়ার্ড ভুলে গেছেন?' : 'Forgot password?'}
                </button>
              </div>
            </form>
          ) : (
            <form onSubmit={handleResetPassword} className="space-y-4">
              <p className="text-xs text-slate-600 leading-relaxed">
                {lang === 'bn'
                  ? 'আপনার অ্যাডমিন User ID দিন। সার্ভার যাচাইয়ের পর নিবন্ধিত ইমেইলে পাসওয়ার্ড রিসেট লিঙ্ক পাঠানো হবে।'
                  : 'Enter your Admin User ID. After server verification, a password reset email will be sent to the authorized email.'}
              </p>
              <div>
                <label htmlFor="reset-user-id" className="block text-xs font-semibold text-slate-700 mb-1">
                  {lang === 'bn'
                    ? 'নিবন্ধিত ইমেইল অথবা অ্যাডমিন User ID'
                    : 'Registered Email or Admin User ID'}
                </label>
                <input
                  id="reset-user-id"
                  type="text"
                  required
                  value={userId}
                  onChange={(e) => setUserId(e.target.value)}
                  className="w-full min-h-[44px] px-3.5 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-[#0B3B66]"
                />
              </div>
              <button
                type="submit"
                disabled={loading}
                className="w-full min-h-[46px] rounded-lg bg-[#0B3B66] text-white text-sm font-semibold hover:bg-[#0E4D85] transition-colors flex items-center justify-center gap-2 disabled:opacity-70"
              >
                {loading && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>{lang === 'bn' ? 'রিসেট লিঙ্ক পাঠান' : 'Send Reset Link'}</span>
              </button>
              <div className="text-center">
                <button
                  type="button"
                  onClick={() => {
                    setMode('login');
                    setError(null);
                    setNotice(null);
                  }}
                  className="text-xs font-medium text-[#0B3B66] hover:underline"
                >
                  {lang === 'bn' ? 'লগইনে ফিরুন' : 'Back to Login'}
                </button>
              </div>
            </form>
          )}

          <div className="relative my-6">
            <div className="border-t border-slate-200" />
            <span className="absolute left-1/2 -translate-x-1/2 -top-2.5 bg-white px-2.5 text-[11px] text-slate-500">
              {lang === 'bn' ? 'অথবা' : 'or'}
            </span>
          </div>

          <button
            type="button"
            disabled={googleLoading}
            onClick={handleGoogleLogin}
            className="w-full min-h-[46px] px-4 rounded-lg border border-slate-300 bg-white text-sm font-semibold text-[#0F2238] hover:bg-slate-50 transition-colors flex items-center justify-center gap-2 disabled:opacity-70"
          >
            {googleLoading && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>
              {lang === 'bn'
                ? 'অনুমোদিত Google অ্যাকাউন্ট দিয়ে লগইন'
                : 'Sign In with Authorized Google Account'}
            </span>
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
      </main>
    </div>
  );
}
