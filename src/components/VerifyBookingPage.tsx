import { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Calendar,
  CheckCircle2,
  Clock,
  Loader2,
  ShieldCheck,
  Stethoscope,
} from 'lucide-react';
import { lookupVerificationByToken } from '../lib/bookingService';
import { CLINIC_INFO, INITIAL_DOCTORS } from '../lib/clinicData';
import { formatReadableDate } from '../lib/dateUtils';
import { statusLabel } from '../lib/i18n';
import type { BookingVerification, Language } from '../types';

interface Props {
  token: string;
  lang: Language;
  onToggleLang: () => void;
  onBack: () => void;
}

export function VerifyBookingPage({ token, lang, onToggleLang, onBack }: Props) {
  const [loading, setLoading] = useState(true);
  const [record, setRecord] = useState<BookingVerification | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    lookupVerificationByToken(token)
      .then((res) => {
        if (!cancelled) setRecord(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(
            err instanceof Error
              ? err.message
              : 'Could not verify this booking reference right now.'
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  const statusColor =
    record?.bookingStatus === 'cancelled'
      ? 'text-red-700 bg-red-50 border-red-200'
      : record?.bookingStatus === 'no_show'
      ? 'text-amber-800 bg-amber-50 border-amber-200'
      : record?.bookingStatus === 'completed'
      ? 'text-[#0B3B66] bg-[#E8F1FA] border-[#B8D4EF]'
      : 'text-[#15803D] bg-emerald-50 border-emerald-200';

  return (
    <div className="min-h-screen flex flex-col bg-[#F4F8FC] text-[#0F2238]">
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-sm border-b border-slate-200">
        <div className="max-w-xl mx-auto px-4 h-16 flex items-center justify-between gap-4">
          <button
            type="button"
            onClick={onBack}
            className="min-h-[44px] inline-flex items-center gap-2 text-sm font-semibold text-[#0B3B66] hover:underline whitespace-nowrap"
          >
            <ArrowLeft className="w-4 h-4 shrink-0" />
            <span>{lang === 'bn' ? 'হোম পেজ' : 'Clinic Home'}</span>
          </button>
          <button
            type="button"
            onClick={onToggleLang}
            className="min-h-[40px] px-4 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-[#0B3B66] hover:bg-[#F4F8FC]"
          >
            {lang === 'bn' ? 'English' : 'বাংলা'}
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-xl w-full mx-auto px-4 py-6 sm:py-10">
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="bg-[#0B3B66] text-white px-6 py-5">
            <div className="flex items-center gap-2 text-[#CFE3F6] text-xs font-semibold">
              <ShieldCheck className="w-4 h-4 shrink-0" />
              <span>
                {lang === 'bn' ? 'বুকিং যাচাইকরণ' : 'Appointment Verification'}
              </span>
            </div>
            <h1 className="mt-1.5 text-lg sm:text-xl font-bold leading-snug">
              {lang === 'bn' ? CLINIC_INFO.clinicNameBn : CLINIC_INFO.clinicName}
            </h1>
            <p className="text-xs text-[#DCEBF8] mt-1">
              {lang === 'bn' ? CLINIC_INFO.addressBn : CLINIC_INFO.address}
            </p>
          </div>

          <div className="p-6">
            {loading ? (
              <div className="py-12 flex flex-col items-center justify-center gap-3 text-sm text-slate-600">
                <Loader2 className="w-6 h-6 animate-spin text-[#0B3B66]" />
                <span>
                  {lang === 'bn' ? 'বুকিং যাচাই করা হচ্ছে...' : 'Verifying appointment...'}
                </span>
              </div>
            ) : error ? (
              <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-red-900 text-sm flex items-start gap-2.5">
                <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold">
                    {lang === 'bn' ? 'যাচাই করা যায়নি' : 'Verification Error'}
                  </p>
                  <p className="text-xs mt-1 leading-relaxed">{error}</p>
                </div>
              </div>
            ) : !record ? (
              <div className="py-8 text-center space-y-2">
                <AlertCircle className="w-8 h-8 text-amber-600 mx-auto" />
                <h2 className="text-base font-bold text-[#0F2238]">
                  {lang === 'bn'
                    ? 'কোনো অ্যাপয়েন্টমেন্ট পাওয়া যায়নি'
                    : 'Appointment Reference Not Found'}
                </h2>
                <p className="text-xs text-slate-600 leading-relaxed max-w-sm mx-auto">
                  {lang === 'bn'
                    ? 'এই QR কোডটি সঠিক নয় বা মেয়াদোত্তীর্ণ হয়েছে। সহায়তার জন্য 7003198854 নম্বরে কল করুন।'
                    : 'This QR reference could not be matched. Please check your slip or call 7003198854.'}
                </p>
              </div>
            ) : (
              <div className="space-y-6">
                <div className="flex items-center justify-between gap-3">
                  <span className="inline-flex items-center gap-1.5 text-sm font-bold text-[#15803D]">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>
                      {lang === 'bn' ? 'বৈধ বুকিং' : 'Valid Booking'}
                    </span>
                  </span>
                  <span
                    className={`px-3 py-1 rounded-lg border text-xs font-bold ${statusColor}`}
                  >
                    {statusLabel(record.bookingStatus, lang)}
                  </span>
                </div>

                {/* Serial & Ref */}
                <div className="grid grid-cols-2 gap-4 rounded-xl bg-[#F4F8FC] border border-[#CFE0F2] p-5">
                  <div>
                    <p className="text-xs font-medium text-slate-600">
                      {lang === 'bn' ? 'আপনার সিরিয়াল নম্বর' : 'Serial Number'}
                    </p>
                    <p className="text-4xl font-bold text-[#0B3B66] font-mono tabular-nums mt-1">
                      #{String(record.serialNumber).padStart(2, '0')}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-xs font-medium text-slate-600">
                      {lang === 'bn' ? 'রেফারেন্স আইডি' : 'Confirmation ID'}
                    </p>
                    <p className="text-sm sm:text-base font-bold text-[#0F2238] font-mono tabular-nums mt-2 break-all">
                      {record.confirmationId}
                    </p>
                  </div>
                </div>

                {/* Strictly Non-PII Details */}
                <dl className="divide-y divide-slate-100 text-sm">
                  <div className="py-3 flex items-start justify-between gap-4">
                    <dt className="text-slate-600 inline-flex items-center gap-1.5 shrink-0">
                      <Stethoscope className="w-4 h-4 text-[#0B3B66]" />
                      <span>{lang === 'bn' ? 'ডাক্তার' : 'Doctor'}</span>
                    </dt>
                    <dd className="text-right">
                      <div className="font-bold text-[#0F2238]">
                        {lang === 'bn'
                          ? INITIAL_DOCTORS.find((d) => d.doctorId === record.doctorId)?.nameBn ||
                            record.doctorName
                          : record.doctorName}
                      </div>
                      <div className="text-xs text-slate-600">
                        {lang === 'bn'
                          ? INITIAL_DOCTORS.find((d) => d.doctorId === record.doctorId)
                              ?.specialtyBn || record.doctorSpecialty
                          : record.doctorSpecialty}
                      </div>
                    </dd>
                  </div>
                  <div className="py-3 flex items-start justify-between gap-4">
                    <dt className="text-slate-600 inline-flex items-center gap-1.5 shrink-0">
                      <Calendar className="w-4 h-4 text-[#0B3B66]" />
                      <span>{lang === 'bn' ? 'তারিখ' : 'Date'}</span>
                    </dt>
                    <dd className="font-semibold text-[#0F2238] text-right tabular-nums">
                      {formatReadableDate(record.appointmentDate, lang)}
                    </dd>
                  </div>
                  <div className="py-3 flex items-start justify-between gap-4">
                    <dt className="text-slate-600 inline-flex items-center gap-1.5 shrink-0">
                      <Clock className="w-4 h-4 text-[#0B3B66]" />
                      <span>{lang === 'bn' ? 'সময়' : 'Session & Time'}</span>
                    </dt>
                    <dd className="font-semibold text-[#0F2238] text-right">
                      {record.sessionLabel} · {record.appointmentTime}
                    </dd>
                  </div>
                </dl>

                <p className="text-xs text-slate-500 bg-[#F8FAFC] border border-slate-200 rounded-lg p-3 leading-relaxed">
                  {lang === 'bn'
                    ? 'গোপনীয়তার স্বার্থে এই QR যাচাইকরণ পেজে রোগীর মোবাইল নম্বর বা ব্যক্তিগত তথ্য দেখানো হয় না।'
                    : 'For patient privacy, this verification page only displays the doctor, date, time, serial number, and status — no phone numbers or personal details are exposed.'}
                </p>
              </div>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
