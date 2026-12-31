import { AlertTriangle, Loader2, ShieldOff, UserX } from 'lucide-react';
import type { Clinic, Language } from '../types';

interface Props {
  kind: 'loading' | 'invalid' | 'suspended' | 'doctor-unavailable';
  slug?: string | null;
  clinic?: Clinic | null;
  doctorId?: string | null;
  message?: string | null;
  actionLabel?: string;
  lang: Language;
  onGoHome: () => void;
}

export function TenantStateView({
  kind,
  slug,
  clinic,
  doctorId,
  message,
  actionLabel,
  lang,
  onGoHome,
}: Props) {
  if (kind === 'loading') {
    return (
      <div className="min-h-screen bg-[#F4F8FC] flex items-center justify-center p-6">
        <div className="max-w-sm w-full bg-white border border-slate-200 rounded-xl p-6 text-center space-y-3">
          <Loader2 className="w-7 h-7 text-[#0B3B66] animate-spin mx-auto" />
          <h1 className="text-base font-semibold text-[#0F2238]">
            {lang === 'bn' ? 'ক্লিনিক তথ্য লোড হচ্ছে...' : 'Loading clinic portal...'}
          </h1>
          {slug && (
            <p className="text-xs font-mono text-slate-500">/c/{slug}</p>
          )}
        </div>
      </div>
    );
  }

  if (kind === 'doctor-unavailable') {
    const clinicLabel = clinic
      ? lang === 'bn' && clinic.nameBn
        ? clinic.nameBn
        : clinic.name
      : slug || '';

    return (
      <div className="min-h-screen bg-[var(--clinic-surface,#F4F8FC)] flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white border border-slate-200 rounded-xl p-7 text-center space-y-4">
          <div className="w-12 h-12 rounded-full bg-slate-100 text-[#0B3B66] flex items-center justify-center mx-auto">
            <UserX className="w-6 h-6" />
          </div>
          <h1 className="text-xl font-bold text-[#0F2238]">
            {lang === 'bn' ? 'ডাক্তার উপলব্ধ নন' : 'Doctor Not Available'}
          </h1>
          {clinicLabel && (
            <p className="text-sm font-semibold text-slate-700">{clinicLabel}</p>
          )}
          {doctorId && (
            <p className="text-xs font-mono text-slate-500 bg-slate-50 border border-slate-200 rounded-md px-3 py-1.5 inline-block">
              {doctorId}
            </p>
          )}
          <p className="text-sm text-slate-600 leading-relaxed">
            {message ||
              (lang === 'bn'
                ? 'এই ক্লিনিকে অনুরোধকৃত ডাক্তারটির তথ্য এখনও যুক্ত করা হয়নি বা বুকিংয়ের জন্য উপলব্ধ নয়।'
                : 'The requested doctor is not available at this clinic yet.')}
          </p>
          <div className="pt-1">
            <button
              type="button"
              onClick={onGoHome}
              className="min-h-[42px] px-5 rounded-lg bg-[var(--clinic-primary,#0B3B66)] text-white text-sm font-semibold hover:bg-[var(--clinic-accent,#0E4D85)] transition-colors"
            >
              {actionLabel ||
                (lang === 'bn' ? 'ক্লিনিক পাতায় ফিরুন' : 'Back to Clinic Portal')}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (kind === 'suspended') {
    const clinicLabel = clinic
      ? lang === 'bn' && clinic.nameBn
        ? clinic.nameBn
        : clinic.name
      : slug || '';

    return (
      <div className="min-h-screen bg-[#F4F8FC] flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white border border-amber-200 rounded-xl p-7 text-center space-y-4">
          <div className="w-12 h-12 rounded-full bg-amber-50 text-amber-700 flex items-center justify-center mx-auto">
            <ShieldOff className="w-6 h-6" />
          </div>
          <h1 className="text-xl font-bold text-[#0F2238]">
            {lang === 'bn'
              ? 'ক্লিনিক পোর্টাল সাময়িকভাবে বন্ধ'
              : 'Clinic Portal Unavailable'}
          </h1>
          {clinicLabel && (
            <p className="text-sm font-semibold text-slate-700">{clinicLabel}</p>
          )}
          <p className="text-sm text-slate-600 leading-relaxed">
            {message ||
              (lang === 'bn'
                ? 'এই ক্লিনিকটির অনলাইন বুকিং সেবা বর্তমানে সাময়িকভাবে স্থগিত রয়েছে।'
                : 'Online appointment booking for this clinic is temporarily suspended.')}
          </p>
          <div className="pt-1">
            <button
              type="button"
              onClick={onGoHome}
              className="min-h-[42px] px-5 rounded-lg bg-[#0B3B66] text-white text-sm font-semibold hover:bg-[#0E4D85] transition-colors"
            >
              {actionLabel || (lang === 'bn' ? 'মূল পাতায় ফিরুন' : 'Return Home')}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F4F8FC] flex items-center justify-center p-6">
      <div className="max-w-md w-full bg-white border border-slate-200 rounded-xl p-7 text-center space-y-4">
        <div className="w-12 h-12 rounded-full bg-rose-50 text-rose-700 flex items-center justify-center mx-auto">
          <AlertTriangle className="w-6 h-6" />
        </div>
        <h1 className="text-xl font-bold text-[#0F2238]">
          {lang === 'bn' ? 'ক্লিনিক খুঁজে পাওয়া যায়নি' : 'Clinic Not Found'}
        </h1>
        {slug && (
          <p className="text-xs font-mono text-slate-500 bg-slate-50 border border-slate-200 rounded-md px-3 py-1.5 inline-block">
            /c/{slug}
          </p>
        )}
        <p className="text-sm text-slate-600 leading-relaxed">
          {message ||
            (lang === 'bn'
              ? 'আপনি যে ক্লিনিক লিঙ্কটি খুলেছেন সেটি সঠিক নয় অথবা এখনও নিবন্ধিত হয়নি।'
              : 'The clinic link you opened is invalid or has not been registered yet.')}
        </p>
        <div className="pt-1">
          <button
            type="button"
            onClick={onGoHome}
            className="min-h-[42px] px-5 rounded-lg bg-[#0B3B66] text-white text-sm font-semibold hover:bg-[#0E4D85] transition-colors"
          >
            {actionLabel || (lang === 'bn' ? 'মূল পাতায় ফিরুন' : 'Return Home')}
          </button>
        </div>
      </div>
    </div>
  );
}
