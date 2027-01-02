import { useMemo, useState } from 'react';
import {
  AlertCircle,
  Calendar,
  Camera,
  Clock,
  Mail,
  MapPin,
  MessageCircle,
  Phone,
  Search,
  Trash2,
} from 'lucide-react';
import { resolveNextAvailableSession } from '../lib/bookingService';
import {
  formatWeeklyClosedDays,
  isClinicNoticeActive,
  isLegacySurakshaClinic,
} from '../lib/clinicConfig';
import { formatReadableDate, formatWeekdays, getTodayIST } from '../lib/dateUtils';
import { t } from '../lib/i18n';
import type { DoctorPhotoImportDraft } from '../lib/saasServiceInterfaces';
import type {
  BookingLookupReceipt,
  Clinic,
  DailySlot,
  Doctor,
  Holiday,
  Language,
  Schedule,
} from '../types';
import { AppointmentSlipModal } from './AppointmentSlipModal';
import { BookingLookupSection } from './BookingLookupSection';
import { DoctorPhotoImportModal } from './DoctorPhotoImportModal';

interface Props {
  clinic: Clinic;
  doctors: Doctor[];
  schedules: Schedule[];
  slotsById: Record<string, DailySlot>;
  holidays: Holiday[];
  lang: Language;
  onToggleLang: () => void;
  onSelectDoctor: (doctorId: string) => void;
  photoDrafts?: DoctorPhotoImportDraft[];
  onAddPhotoDrafts?: (drafts: DoctorPhotoImportDraft[]) => void;
  onRemovePhotoDraft?: (key: string) => void;
}

export function PatientPortal({
  clinic,
  doctors,
  schedules,
  slotsById,
  holidays,
  lang,
  onToggleLang,
  onSelectDoctor,
  photoDrafts = [],
  onAddPhotoDrafts,
  onRemovePhotoDraft,
}: Props) {
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedSpecialty, setSelectedSpecialty] = useState('all');
  const [lookupSlip, setLookupSlip] = useState<BookingLookupReceipt | null>(null);
  const [photoImportOpen, setPhotoImportOpen] = useState(false);

  const isLegacyClinic = isLegacySurakshaClinic(clinic);
  const clinicPhotoDrafts = useMemo(
    () => photoDrafts.filter((d) => d.clinicId === clinic.clinicId),
    [photoDrafts, clinic.clinicId]
  );
  const clinicName = lang === 'bn' && clinic.nameBn ? clinic.nameBn : clinic.name;
  const clinicShortName =
    lang === 'bn'
      ? clinic.shortNameBn || clinic.nameBn || clinic.name
      : clinic.shortName || clinic.name;
  const clinicAddress =
    lang === 'bn' && clinic.addressBn ? clinic.addressBn : clinic.address;
  const clinicPhone = clinic.phone;
  const medicinePhone = clinic.medicinePhone || '';
  const whatsappNumber = clinic.whatsappNumber || '';
  const clinicEmail = clinic.email || '';
  const clinicDescription =
    lang === 'bn' && clinic.descriptionBn
      ? clinic.descriptionBn
      : clinic.description || '';
  const clinicHours =
    lang === 'bn' && clinic.openingHoursBn
      ? clinic.openingHoursBn
      : clinic.openingHours;
  const clinicClosedLabel = formatWeeklyClosedDays(clinic.weeklyClosedDays, lang);
  const additionalInfo =
    lang === 'bn' && clinic.additionalInfoBn
      ? clinic.additionalInfoBn
      : clinic.additionalInfo || '';
  const showLookup = true;
  const todayIso = getTodayIST();

  const activeNotices = useMemo(() => {
    if (!clinic.notices?.length) return [];
    return clinic.notices.filter((n) => isClinicNoticeActive(n, todayIso));
  }, [clinic.notices, todayIso]);

  const activeDoctors = useMemo(
    () => doctors.filter((d) => d.isActive).sort((a, b) => a.displayOrder - b.displayOrder),
    [doctors]
  );

  const specialties = useMemo(() => {
    const map = new Map<string, string>();
    for (const d of activeDoctors) {
      map.set(d.specialty, lang === 'bn' ? d.specialtyBn : d.specialty);
    }
    return Array.from(map.entries());
  }, [activeDoctors, lang]);

  const filteredDoctors = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return activeDoctors.filter((d) => {
      if (selectedSpecialty !== 'all' && d.specialty !== selectedSpecialty) return false;
      if (!q) return true;
      return (
        d.name.toLowerCase().includes(q) ||
        d.nameBn.toLowerCase().includes(q) ||
        d.specialty.toLowerCase().includes(q) ||
        d.specialtyBn.toLowerCase().includes(q) ||
        d.qualifications.toLowerCase().includes(q) ||
        (d.attachedHospital || '').toLowerCase().includes(q)
      );
    });
  }, [activeDoctors, selectedSpecialty, searchTerm]);

  const upcomingHolidays = useMemo(() => {
    const today = getTodayIST();
    return holidays
      .filter((h) => h.date >= today)
      .sort((a, b) => a.date.localeCompare(b.date))
      .slice(0, 3);
  }, [holidays]);

  const hasContactDetails = Boolean(
    clinicPhone || medicinePhone || whatsappNumber || clinicEmail || clinicHours || clinicClosedLabel
  );

  return (
    <div className="min-h-screen flex flex-col bg-[var(--clinic-surface,#F4F8FC)] text-[#0F2238] pb-20 md:pb-0">
      {/* Strict 3-Zone Top Navigation Bar */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-sm border-b border-slate-200 no-print">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-8">
          <a
            href="#top"
            className="inline-flex items-center gap-2.5 text-lg font-bold tracking-tight text-[var(--clinic-primary,#0B3B66)] whitespace-nowrap shrink-0"
          >
            {clinic?.branding.logoUrl && (
              <img
                src={clinic.branding.logoUrl}
                alt={clinicName}
                className="w-8 h-8 rounded-md object-cover shrink-0 border border-slate-200"
              />
            )}
            <span>{clinicShortName}</span>
          </a>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
            <a
              href="#doctors"
              className="hover:text-[var(--clinic-primary,#0B3B66)] transition-colors whitespace-nowrap shrink-0"
            >
              {t('navDoctors', lang)}
            </a>
            {showLookup && (
              <a
                href="#lookup"
                className="hover:text-[var(--clinic-primary,#0B3B66)] transition-colors whitespace-nowrap shrink-0"
              >
                {t('navLookup', lang)}
              </a>
            )}
            <a
              href="#contact"
              className="hover:text-[var(--clinic-primary,#0B3B66)] transition-colors whitespace-nowrap shrink-0"
            >
              {t('appointmentContact', lang)}
            </a>
          </nav>

          <button
            type="button"
            onClick={onToggleLang}
            className="min-h-[40px] px-4 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-[var(--clinic-primary,#0B3B66)] hover:bg-[#F4F8FC] transition-colors whitespace-nowrap shrink-0"
          >
            {lang === 'bn' ? 'English' : 'বাংলা'}
          </button>
        </div>
      </header>

      <main id="top" className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-5 sm:py-8 space-y-6 sm:space-y-8 no-print">
        {/* Clinic Header Banner */}
        <section className="rounded-xl bg-[var(--clinic-primary,#0B3B66)] text-white px-5 py-6 sm:px-8 sm:py-8 overflow-hidden">
          {clinic?.branding.bannerUrl && (
            <img
              src={clinic.branding.bannerUrl}
              alt={clinicName}
              className="w-full h-40 sm:h-52 object-cover rounded-lg mb-5 border border-white/15"
            />
          )}
          {clinicAddress && (
            <p className="text-xs sm:text-sm font-semibold tracking-wide text-[#CFE3F6]">
              {clinicAddress}
            </p>
          )}
          <h1 className="mt-1.5 text-xl sm:text-3xl font-bold tracking-tight text-balance leading-snug">
            {clinicName}
          </h1>
          {clinicDescription && (
            <p className="mt-2 text-sm text-[#E2EFFB] max-w-3xl leading-relaxed">
              {clinicDescription}
            </p>
          )}
          {hasContactDetails && (
            <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs sm:text-sm text-[#E2EFFB]">
              {clinicPhone && (
                <a
                  href={`tel:${clinicPhone}`}
                  className="inline-flex items-center gap-1.5 font-mono tabular-nums hover:underline"
                >
                  <Phone className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    {t('appointmentContact', lang)}: {clinicPhone}
                  </span>
                </a>
              )}
              {medicinePhone && (
                <a
                  href={`tel:${medicinePhone}`}
                  className="inline-flex items-center gap-1.5 font-mono tabular-nums hover:underline"
                >
                  <Phone className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    {t('medicineContact', lang)}: {medicinePhone}
                  </span>
                </a>
              )}
              {whatsappNumber && (
                <a
                  href={`https://wa.me/${whatsappNumber.replace(/\D/g, '')}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 font-mono tabular-nums hover:underline"
                >
                  <MessageCircle className="w-3.5 h-3.5 shrink-0" />
                  <span>WhatsApp: {whatsappNumber}</span>
                </a>
              )}
              {clinicEmail && (
                <a
                  href={`mailto:${clinicEmail}`}
                  className="inline-flex items-center gap-1.5 hover:underline"
                >
                  <Mail className="w-3.5 h-3.5 shrink-0" />
                  <span>{clinicEmail}</span>
                </a>
              )}
              {(clinicHours || clinicClosedLabel) && (
                <span className="inline-flex items-center gap-1.5 tabular-nums">
                  <Clock className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    {[clinicHours, clinicClosedLabel].filter(Boolean).join(' · ')}
                  </span>
                </span>
              )}
            </div>
          )}
        </section>

        {/* Active Custom Clinic Notices */}
        {activeNotices.length > 0 && (
          <div className="space-y-2.5">
            {activeNotices.map((notice) => (
              <div
                key={notice.id}
                className={
                  notice.tone === 'urgent'
                    ? 'bg-rose-50 border border-rose-200 rounded-xl p-4 text-sm text-rose-900 flex items-start gap-2.5'
                    : notice.tone === 'warning'
                    ? 'bg-amber-50 border border-amber-200 rounded-xl p-4 text-sm text-amber-900 flex items-start gap-2.5'
                    : 'bg-sky-50 border border-sky-200 rounded-xl p-4 text-sm text-sky-900 flex items-start gap-2.5'
                }
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <div>
                  <span className="font-semibold">
                    {lang === 'bn' && notice.titleBn ? notice.titleBn : notice.title}:{' '}
                  </span>
                  <span>
                    {lang === 'bn' && notice.messageBn ? notice.messageBn : notice.message}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Upcoming Declared Holidays Banner */}
        {upcomingHolidays.length > 0 && (
          <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-sm text-amber-900 flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <div>
              <span className="font-semibold">
                {lang === 'bn' ? 'আসন্ন ঘোষিত ছুটি: ' : 'Upcoming Declared Holidays: '}
              </span>
              {upcomingHolidays
                .map(
                  (h) =>
                    `${formatReadableDate(h.date, lang)} (${
                      lang === 'bn' && h.reasonBn ? h.reasonBn : h.reason
                    })`
                )
                .join(' · ')}
            </div>
          </div>
        )}

        {/* CHOOSE YOUR DOCTOR */}
        <section id="doctors" className="space-y-5">
          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
            <div>
              <h2 className="text-2xl sm:text-3xl font-bold text-[#0F2238]">
                {t('chooseYourDoctor', lang)}
              </h2>
              <p className="text-sm text-slate-600 mt-1">
                {activeDoctors.length === 0
                  ? lang === 'bn'
                    ? 'এই ক্লিনিকের ডাক্তার তালিকা এখনও যুক্ত করা হয়নি।'
                    : 'No doctors have been published for this clinic yet.'
                  : lang === 'bn'
                  ? `মোট ${activeDoctors.length} জন বিশেষজ্ঞ ডাক্তার · কোনো লগইন ছাড়াই সরাসরি তারিখ বেছে সিরিয়াল নম্বর পান`
                  : `${activeDoctors.length} specialists · Select a doctor, choose any upcoming date, and get your serial number instantly`}
              </p>
            </div>
            {activeDoctors.length > 0 && (
              <div className="flex flex-col sm:flex-row gap-2.5 w-full lg:w-auto">
                <div className="relative flex-1 sm:w-64">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    placeholder={t('searchDoctor', lang)}
                    className="w-full min-h-[44px] pl-9 pr-3.5 rounded-lg border border-slate-300 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-[var(--clinic-primary,#0B3B66)]"
                  />
                </div>
                <select
                  value={selectedSpecialty}
                  onChange={(e) => setSelectedSpecialty(e.target.value)}
                  className="min-h-[44px] px-3.5 rounded-lg border border-slate-300 bg-white text-sm text-[#0F2238] focus:outline-none focus:ring-2 focus:ring-[var(--clinic-primary,#0B3B66)]"
                >
                  <option value="all">{t('allSpecialties', lang)}</option>
                  {specialties.map(([val, label]) => (
                    <option key={val} value={val}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {activeDoctors.length === 0 ? (
            <div className="space-y-4">
              <div className="bg-white border border-slate-200 rounded-xl p-8 text-center space-y-3">
                <p className="text-base font-semibold text-[#0F2238]">
                  {lang === 'bn'
                    ? 'ডাক্তার তালিকা শীঘ্রই যুক্ত করা হবে'
                    : 'Doctor Directory Coming Soon'}
                </p>
                <p className="text-sm text-slate-600 max-w-lg mx-auto">
                  {lang === 'bn'
                    ? 'এই ক্লিনিকটির ডাক্তার ও চেম্বার সময়সূচি এখনও প্রকাশ করা হয়নি। ক্লিনিক অ্যাডমিন ডাক্তার যোগ করার পর এখানে সরাসরি বুকিং চালু হবে।'
                    : 'This clinic has not published its doctor list and chamber schedules yet. Online booking will open here once the clinic administrator adds them.'}
                </p>
                {!isLegacyClinic && onAddPhotoDrafts && (
                  <div className="pt-2">
                    <button
                      type="button"
                      onClick={() => setPhotoImportOpen(true)}
                      className="min-h-[42px] px-4 py-2 rounded-lg bg-[var(--clinic-primary,#0B3B66)] text-white text-sm font-semibold hover:bg-[var(--clinic-accent,#0E4D85)] inline-flex items-center gap-2"
                    >
                      <Camera className="w-4 h-4" />
                      <span>
                        {lang === 'bn'
                          ? 'ছবি / PDF থেকে ডাক্তার যোগ করুন (ফেজ ১ প্রিভিউ)'
                          : 'Add Doctor from Photo / PDF (Phase 1 Preview)'}
                      </span>
                    </button>
                    <p className="text-[11px] text-slate-500 mt-1.5">
                      {lang === 'bn'
                        ? 'সম্পূর্ণ ফ্রি ও লোকাল PDF + OCR (pdf.js + Tesseract.js) · Firestore-এ কোনো তথ্য সেভ হবে না'
                        : 'Free local bulk PDF + OCR preview (pdfjs-dist + Tesseract.js) · Does not write to Firestore'}
                    </p>
                  </div>
                )}
              </div>

              {!isLegacyClinic && clinicPhotoDrafts.length > 0 && (
                <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-4 space-y-3">
                  <div>
                    <h3 className="text-sm font-bold text-amber-950">
                      {lang === 'bn'
                        ? `${clinicName} — ফেজ ১ প্রিভিউ তালিকা (${clinicPhotoDrafts.length} জন)`
                        : `${clinicName} — Phase 1 Import Preview (${clinicPhotoDrafts.length} doctors)`}
                    </h3>
                    <p className="text-xs text-amber-900 mt-0.5">
                      {lang === 'bn'
                        ? 'এই তথ্য কেবল বর্তমান সেশনের প্রিভিউতে আছে — স্থায়ী Firestore সেভিং ফেজ ২-এ চালু হবে।'
                        : 'Shown in this clinic session memory only — persistent Firestore saving requires Phase 2 backend integration.'}
                    </p>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                    {clinicPhotoDrafts.map((item, idx) => {
                      const itemKey = item.draftId || `${item.importedAt}-${idx}`;
                      return (
                        <div
                          key={itemKey}
                          className="bg-white border border-amber-200 rounded-lg p-3.5 flex items-start justify-between gap-3"
                        >
                          <div className="min-w-0 space-y-0.5">
                            <p className="text-sm font-bold text-[#0F2238] truncate">
                              {item.name}
                            </p>
                            {item.specialty && (
                              <p className="text-xs font-semibold text-[var(--clinic-accent,#0E4D85)]">
                                {item.specialty}
                              </p>
                            )}
                            {item.qualifications && (
                              <p className="text-xs text-slate-700">{item.qualifications}</p>
                            )}
                            {(item.visitingHours || item.chamberTimings.length > 0) && (
                              <p className="text-xs text-slate-600">
                                {item.visitingHours || item.chamberTimings.join(' · ')}
                              </p>
                            )}
                            {(item.consultationFee || item.maxCapacity) && (
                              <p className="text-xs text-slate-600 tabular-nums">
                                {[
                                  item.consultationFee ? `Fee: ${item.consultationFee}` : '',
                                  item.maxCapacity ? `Max Cap: ${item.maxCapacity}` : '',
                                ]
                                  .filter(Boolean)
                                  .join(' · ')}
                              </p>
                            )}
                            {item.sourcePage && (
                              <p className="text-[11px] text-slate-500">
                                {item.sourceFileName} · p.{item.sourcePage}
                              </p>
                            )}
                          </div>
                          {onRemovePhotoDraft && (
                            <button
                              type="button"
                              onClick={() => onRemovePhotoDraft(item.draftId || item.importedAt)}
                              aria-label="Remove preview doctor"
                              className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg border border-slate-200 text-slate-500 hover:text-red-700 hover:bg-red-50 shrink-0"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          ) : filteredDoctors.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-600">
              {t('noDoctorsMatch', lang)}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
              {filteredDoctors.map((doctor) => {
                const docSchedules = schedules
                  .filter((s) => s.doctorId === doctor.doctorId)
                  .sort((a, b) => a.startTime.localeCompare(b.startTime));

                return (
                  <article
                    key={doctor.doctorId}
                    className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between hover:border-[#9EC0DF] transition-colors"
                  >
                    <div>
                      <p className="text-xs font-semibold text-[var(--clinic-accent,#0E4D85)]">
                        {lang === 'bn' ? doctor.specialtyBn : doctor.specialty}
                      </p>
                      <h3 className="text-lg font-bold text-[#0F2238] mt-1 leading-snug">
                        {lang === 'bn' ? doctor.nameBn : doctor.name}
                      </h3>
                      {lang === 'bn' && (
                        <p className="text-xs text-slate-500 mt-0.5">{doctor.name}</p>
                      )}
                      <p className="text-sm font-medium text-slate-700 mt-2 leading-snug">
                        {doctor.qualifications}
                      </p>
                      {(doctor.attachedHospital || doctor.attachedHospitalBn) && (
                        <p className="text-xs text-slate-600 mt-1.5">
                          <span className="font-semibold text-slate-700">
                            {t('attachedHospital', lang)}:
                          </span>{' '}
                          {lang === 'bn' && doctor.attachedHospitalBn
                            ? doctor.attachedHospitalBn
                            : doctor.attachedHospital}
                        </p>
                      )}
                      {doctor.showFeeToPatients &&
                        typeof doctor.consultationFee === 'number' &&
                        doctor.consultationFee > 0 && (
                          <p className="mt-2 inline-flex items-center gap-1.5 text-xs font-semibold text-[#15803D] bg-emerald-50 border border-emerald-200 rounded-md px-2.5 py-1 font-mono tabular-nums">
                            <span>
                              {lang === 'bn'
                                ? `ভিজিট ফি: ₹${doctor.consultationFee}`
                                : `Consultation Fee: ₹${doctor.consultationFee}`}
                            </span>
                          </p>
                        )}

                      {/* Chamber Days & Times */}
                      <div className="mt-4 pt-3 border-t border-slate-100 space-y-2">
                        {docSchedules.length === 0 ? (
                          <div className="space-y-1.5">
                            {(doctor.chamberSummary || doctor.chamberSummaryBn) && (
                              <p className="text-xs text-slate-600">
                                {lang === 'bn' && doctor.chamberSummaryBn
                                  ? doctor.chamberSummaryBn
                                  : doctor.chamberSummary}
                              </p>
                            )}
                            <p className="text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-2.5 py-1.5">
                              {lang === 'bn'
                                ? 'চেম্বারের সময়সূচি এখনও সেট করা হয়নি'
                                : 'Chamber schedule not set yet'}
                            </p>
                          </div>
                        ) : (
                          docSchedules.map((sched) => {
                            const sRes = resolveNextAvailableSession(sched, slotsById, holidays);
                            return (
                              <div key={sched.sessionId} className="text-xs">
                                <div className="flex items-start justify-between gap-2">
                                  <span className="font-semibold text-[#0F2238]">
                                    {formatWeekdays(sched.weekdays, lang)}
                                  </span>
                                  <span className="text-[var(--clinic-primary,#0B3B66)] font-semibold whitespace-nowrap tabular-nums">
                                    {lang === 'bn' ? sched.displayTimeBn : sched.displayTime}
                                  </span>
                                </div>
                                {sRes.status === 'available' && sRes.nextDate ? (
                                  <p className="text-[11px] font-medium text-[#15803D] mt-0.5">
                                    {lang === 'bn'
                                      ? `পরবর্তী: ${formatReadableDate(sRes.nextDate, 'bn')}${
                                          sRes.maxCapacity > 0
                                            ? ` · খালি ${sRes.remaining}/${sRes.maxCapacity}`
                                            : ''
                                        }`
                                      : `Next: ${formatReadableDate(sRes.nextDate, 'en')}${
                                          sRes.maxCapacity > 0
                                            ? ` · ${sRes.remaining}/${sRes.maxCapacity} open`
                                            : ''
                                        }`}
                                  </p>
                                ) : (
                                  <p className="text-[11px] text-amber-700 mt-0.5">
                                    {lang === 'bn' ? sched.labelBn : sched.label} ·{' '}
                                    {t('sessionClosedShort', lang)}
                                  </p>
                                )}
                              </div>
                            );
                          })
                        )}
                      </div>
                    </div>

                    {docSchedules.length === 0 || !docSchedules.some((s) => s.isEnabled) ? (
                      <button
                        type="button"
                        disabled
                        className="mt-5 w-full min-h-[46px] px-4 py-2.5 rounded-lg bg-slate-100 border border-slate-300 text-slate-600 text-sm font-semibold cursor-not-allowed whitespace-nowrap"
                      >
                        {docSchedules.length === 0
                          ? lang === 'bn'
                            ? 'সময়সূচি বাকি'
                            : 'Schedule Pending'
                          : t('sessionClosedShort', lang)}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onSelectDoctor(doctor.doctorId)}
                        className="mt-5 w-full min-h-[46px] px-4 py-2.5 rounded-lg bg-[var(--clinic-primary,#0B3B66)] text-white text-sm font-bold tracking-wide hover:bg-[var(--clinic-accent,#0E4D85)] transition-colors whitespace-nowrap"
                      >
                        {t('bookAppointmentCaps', lang)}
                      </button>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>

        {/* Additional Clinic Information */}
        {additionalInfo && (
          <section className="bg-white border border-slate-200 rounded-xl p-5 text-sm text-slate-700 leading-relaxed">
            {additionalInfo}
          </section>
        )}

        {/* Secure Individual Booking Lookup */}
        {showLookup && (
          <BookingLookupSection
            clinic={clinic}
            lang={lang}
            onFound={(receipt) => setLookupSlip(receipt)}
          />
        )}

        {/* Clinic Footer */}
        <footer
          id="contact"
          className="border-t border-slate-200 pt-6 pb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 text-xs text-slate-600"
        >
          <div>
            <p className="font-bold text-sm text-[var(--clinic-primary,#0B3B66)]">
              {clinicName}
            </p>
            {clinicAddress && (
              <p className="mt-1 inline-flex items-center gap-1">
                <MapPin className="w-3.5 h-3.5 shrink-0" />
                <span>{clinicAddress}</span>
              </p>
            )}
            {(clinicPhone || medicinePhone || whatsappNumber || clinicEmail) && (
              <p className="mt-0.5 tabular-nums">
                {[
                  clinicPhone ? `${t('appointmentContact', lang)}: ${clinicPhone}` : '',
                  medicinePhone ? `${t('medicineContact', lang)}: ${medicinePhone}` : '',
                  whatsappNumber ? `WhatsApp: ${whatsappNumber}` : '',
                  clinicEmail || '',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            )}
          </div>
          {(clinicHours || clinicClosedLabel) && (
            <div className="text-xs text-slate-600 tabular-nums self-start sm:self-center">
              {[clinicHours, clinicClosedLabel].filter(Boolean).join(' · ')}
            </div>
          )}
        </footer>
      </main>

      {/* Mobile Bottom Navigation Bar (Patient-Only) */}
      <nav
        className={`md:hidden fixed bottom-0 left-0 right-0 z-30 bg-white/95 backdrop-blur-sm border-t border-slate-200 grid ${
          showLookup ? 'grid-cols-2' : 'grid-cols-1'
        } h-14 pb-safe no-print`}
      >
        <a
          href="#doctors"
          className="flex flex-col items-center justify-center text-[var(--clinic-primary,#0B3B66)] text-[11px] font-medium"
        >
          <Calendar className="w-4 h-4 mb-0.5" />
          <span>{t('navDoctors', lang)}</span>
        </a>
        {showLookup && (
          <a
            href="#lookup"
            className="flex flex-col items-center justify-center text-slate-600 text-[11px] font-medium"
          >
            <Search className="w-4 h-4 mb-0.5" />
            <span>{t('navLookup', lang)}</span>
          </a>
        )}
      </nav>

      {lookupSlip && (
        <AppointmentSlipModal
          clinic={clinic}
          slip={lookupSlip}
          lang={lang}
          onClose={() => setLookupSlip(null)}
        />
      )}
      {photoImportOpen && !isLegacyClinic && onAddPhotoDrafts && (
        <DoctorPhotoImportModal
          clinic={clinic}
          existingDoctors={doctors}
          lang={lang}
          onClose={() => setPhotoImportOpen(false)}
          onConfirmDrafts={onAddPhotoDrafts}
        />
      )}
    </div>
  );
}

