import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Calendar,
  CheckCircle2,
  Clock,
  Download,
  Loader2,
  Printer,
} from 'lucide-react';
import {
  bookAppointmentAtomic,
  getUpcomingSessionDatesView,
  type BookingError,
} from '../lib/bookingService';
import { isLegacySurakshaClinic } from '../lib/clinicConfig';
import { CLINIC_INFO } from '../lib/clinicData';
import { formatReadableDate, formatWeekdays, isValidIndianPhone } from '../lib/dateUtils';
import { formatFirestoreErrorForUser } from '../lib/firebase';
import { statusLabel, t } from '../lib/i18n';
import { downloadAppointmentSlipPdf } from '../lib/pdfService';
import type {
  BookingResult,
  Clinic,
  DailySlot,
  Doctor,
  Holiday,
  Language,
  Schedule,
  UpcomingDateRow,
} from '../types';

interface Props {
  clinic?: Clinic;
  doctor: Doctor;
  schedules: Schedule[];
  slotsById: Record<string, DailySlot>;
  holidays: Holiday[];
  lang: Language;
  onToggleLang: () => void;
  onBack: () => void;
  onBookingCompleted: () => Promise<void>;
}

export function DoctorBookingPage({
  clinic,
  doctor,
  schedules,
  slotsById,
  holidays,
  lang,
  onToggleLang,
  onBack,
  onBookingCompleted,
}: Props) {
  const isLegacy = !clinic || isLegacySurakshaClinic(clinic);
  const clinicTitle = isLegacy
    ? lang === 'bn'
      ? CLINIC_INFO.clinicNameBn
      : CLINIC_INFO.clinicName
    : lang === 'bn' && clinic?.nameBn
    ? clinic.nameBn
    : clinic?.name || '';
  const clinicAddress = isLegacy
    ? lang === 'bn'
      ? CLINIC_INFO.addressBn
      : CLINIC_INFO.address
    : lang === 'bn' && clinic?.addressBn
    ? clinic.addressBn
    : clinic?.address || '';
  const apptPhone = isLegacy ? CLINIC_INFO.appointmentPhone : clinic?.phone || '';
  const medPhone = isLegacy ? CLINIC_INFO.medicinePhone : clinic?.medicinePhone || '';
  const showDoctorFee =
    Boolean(doctor.showFeeToPatients) &&
    typeof doctor.consultationFee === 'number' &&
    doctor.consultationFee > 0;

  const doctorSchedules = useMemo(
    () =>
      schedules
        .filter((s) => s.doctorId === doctor.doctorId)
        .sort((a, b) => a.startTime.localeCompare(b.startTime)),
    [schedules, doctor.doctorId]
  );

  const [selectedSessionId, setSelectedSessionId] = useState<string>(
    doctorSchedules[0]?.sessionId || ''
  );
  const [selectedDateRow, setSelectedDateRow] = useState<UpcomingDateRow | null>(null);
  const [patientName, setPatientName] = useState('');
  const [patientPhone, setPatientPhone] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [confirmedSlip, setConfirmedSlip] = useState<BookingResult | null>(null);
  const formRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!doctorSchedules.some((s) => s.sessionId === selectedSessionId)) {
      setSelectedSessionId(doctorSchedules[0]?.sessionId || '');
      setSelectedDateRow(null);
    }
  }, [doctorSchedules, selectedSessionId]);

  const activeSchedule =
    doctorSchedules.find((s) => s.sessionId === selectedSessionId) || doctorSchedules[0] || null;

  const upcomingDates = useMemo(() => {
    if (!activeSchedule) return [];
    return getUpcomingSessionDatesView(activeSchedule, slotsById, holidays, 8);
  }, [activeSchedule, slotsById, holidays]);

  function handleSelectDate(row: UpcomingDateRow) {
    setErrorMsg(null);
    setSelectedDateRow(row);
    setTimeout(() => {
      formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
  }

  async function handleConfirmBooking(e: FormEvent) {
    e.preventDefault();
    setErrorMsg(null);

    if (!activeSchedule || !selectedDateRow) {
      setErrorMsg(
        lang === 'bn'
          ? 'অনুগ্রহ করে প্রথমে একটি তারিখ নির্বাচন করুন।'
          : 'Please select a chamber date first.'
      );
      return;
    }

    if (patientName.trim().length < 2) {
      setErrorMsg(
        lang === 'bn' ? 'রোগীর পুরো নাম লিখুন।' : 'Please enter the patient full name.'
      );
      return;
    }

    if (!isValidIndianPhone(patientPhone)) {
      setErrorMsg(
        lang === 'bn'
          ? 'সঠিক ১০ ডিজিটের ভারতীয় মোবাইল নম্বর দিন।'
          : 'Please enter a valid 10-digit Indian mobile number.'
      );
      return;
    }

    setSubmitting(true);
    try {
      const result = await bookAppointmentAtomic({
        clinic,
        doctor,
        schedule: activeSchedule,
        patientName,
        patientPhone,
        bookingSource: 'online',
        holidays,
        selectedDate: selectedDateRow.date,
      });
      setConfirmedSlip(result);
      await onBookingCompleted();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      const bErr = err as BookingError;
      if (lang === 'bn' && bErr.messageBn) {
        setErrorMsg(bErr.messageBn);
      } else {
        setErrorMsg(
          formatFirestoreErrorForUser(
            bErr,
            lang === 'bn'
              ? 'বুকিং সম্পন্ন করা যায়নি। পুনরায় চেষ্টা করুন।'
              : 'Booking could not be confirmed by Firebase. Please try again.',
            lang
          )
        );
      }
      await onBookingCompleted();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen flex flex-col bg-[#F4F8FC] text-[#0F2238]">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-sm border-b border-slate-200 no-print">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <button
            type="button"
            onClick={onBack}
            className="min-h-[44px] inline-flex items-center gap-2 text-sm font-semibold text-[#0B3B66] hover:underline whitespace-nowrap shrink-0"
          >
            <ArrowLeft className="w-4 h-4 shrink-0" />
            <span>{t('backToDoctors', lang)}</span>
          </button>

          <button
            type="button"
            onClick={onToggleLang}
            className="min-h-[40px] px-4 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-[#0B3B66] hover:bg-[#F4F8FC] whitespace-nowrap shrink-0"
          >
            {lang === 'bn' ? 'English' : 'বাংলা'}
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-4xl w-full mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-6">
        {/* CONFIRMATION SLIP */}
        {confirmedSlip ? (
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden print-sheet">
            <div className="bg-[#15803D] text-white px-6 py-5 no-print">
              <div className="flex items-center gap-2.5">
                <CheckCircle2 className="w-6 h-6 shrink-0" />
                <h1 className="text-xl sm:text-2xl font-bold tracking-wide">
                  {t('bookingSuccessful', lang)}
                </h1>
              </div>
              <p className="text-xs sm:text-sm text-emerald-100 mt-1">
                {lang === 'bn'
                  ? 'আপনার অ্যাপয়েন্টমেন্ট নিশ্চিতভাবে সংরক্ষিত হয়েছে। নিচের সিরিয়াল নম্বর ও কনফার্মেশন স্লিপ সংরক্ষণ করুন।'
                  : 'Your appointment is confirmed and saved. Save or print this serial number and confirmation slip.'}
              </p>
            </div>

            <div className="p-6 space-y-6">
              <div className="border-b border-slate-200 pb-4">
                <h2 className="text-lg font-bold text-[#0B3B66]">{clinicTitle}</h2>
                {clinicAddress && (
                  <p className="text-xs text-slate-600 mt-0.5">{clinicAddress}</p>
                )}
                {(apptPhone || medPhone) && (
                  <p className="text-xs text-slate-600 mt-0.5 tabular-nums">
                    {[
                      apptPhone ? `${t('appointmentContact', lang)}: ${apptPhone}` : '',
                      medPhone ? `${t('medicineContact', lang)}: ${medPhone}` : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 rounded-xl bg-[#F4F8FC] border border-[#CFE0F2] p-5">
                <div>
                  <p className="text-xs font-medium text-slate-600">
                    {lang === 'bn' ? 'আপনার সিরিয়াল নম্বর' : t('serialNumber', lang)}
                  </p>
                  <p className="text-4xl font-bold text-[#0B3B66] font-mono tabular-nums mt-1">
                    #{String(confirmedSlip.serialNumber).padStart(2, '0')}
                  </p>
                </div>
                <div className="sm:text-right">
                  <p className="text-xs font-medium text-slate-600">{t('confirmationId', lang)}</p>
                  <p className="text-lg sm:text-xl font-bold text-[#0F2238] font-mono tabular-nums mt-2 break-all">
                    {confirmedSlip.confirmationId}
                  </p>
                </div>
              </div>

              <dl className="divide-y divide-slate-100 text-sm">
                <div className="py-3 flex justify-between gap-4">
                  <dt className="text-slate-600">{t('patientName', lang)}</dt>
                  <dd className="font-semibold text-[#0F2238] text-right">
                    {confirmedSlip.patientName}
                  </dd>
                </div>
                <div className="py-3 flex justify-between gap-4">
                  <dt className="text-slate-600">{lang === 'bn' ? 'ডাক্তারের নাম' : 'Doctor Name'}</dt>
                  <dd className="font-semibold text-[#0F2238] text-right">
                    {lang === 'bn' ? doctor.nameBn : doctor.name}
                  </dd>
                </div>
                <div className="py-3 flex justify-between gap-4">
                  <dt className="text-slate-600">{lang === 'bn' ? 'বিভাগ' : 'Specialty'}</dt>
                  <dd className="text-[#0F2238] text-right">
                    {lang === 'bn' ? doctor.specialtyBn : doctor.specialty}
                  </dd>
                </div>
                <div className="py-3 flex justify-between gap-4">
                  <dt className="text-slate-600">{lang === 'bn' ? 'তারিখ' : 'Appointment Date'}</dt>
                  <dd className="font-semibold text-[#0F2238] text-right tabular-nums">
                    {formatReadableDate(confirmedSlip.appointmentDate, lang)}
                  </dd>
                </div>
                <div className="py-3 flex justify-between gap-4">
                  <dt className="text-slate-600">{lang === 'bn' ? 'সময়' : 'Session & Time'}</dt>
                  <dd className="text-[#0F2238] text-right">
                    {lang === 'bn' && confirmedSlip.sessionLabelBn
                      ? confirmedSlip.sessionLabelBn
                      : confirmedSlip.sessionLabel}{' '}
                    ·{' '}
                    {lang === 'bn' && confirmedSlip.appointmentTimeBn
                      ? confirmedSlip.appointmentTimeBn
                      : confirmedSlip.appointmentTime}
                  </dd>
                </div>
                <div className="py-3 flex justify-between gap-4">
                  <dt className="text-slate-600">{lang === 'bn' ? 'অবস্থা' : 'Booking Status'}</dt>
                  <dd className="font-semibold text-[#15803D] text-right">
                    {statusLabel(confirmedSlip.bookingStatus, lang)}
                  </dd>
                </div>
                {confirmedSlip.showFeeToPatients &&
                  typeof confirmedSlip.feeAmount === 'number' &&
                  confirmedSlip.feeAmount > 0 && (
                    <div className="py-3 flex justify-between gap-4">
                      <dt className="text-slate-600">
                        {lang === 'bn' ? 'ভিজিট ফি' : 'Consultation Fee'}
                      </dt>
                      <dd className="font-semibold text-[#0B3B66] text-right font-mono tabular-nums">
                        ₹{confirmedSlip.feeAmount}{' '}
                        <span className="text-xs font-sans font-normal text-slate-600">
                          {lang === 'bn' ? '(রিসেপশনে জমা দেবেন)' : '(Pay at clinic reception)'}
                        </span>
                      </dd>
                    </div>
                  )}
              </dl>

              <p className="text-xs text-slate-600 pt-3 border-t border-slate-200 leading-relaxed">
                {lang === 'bn'
                  ? 'অনুগ্রহ করে চেম্বার সময়ের ১৫ মিনিট আগে এই কনফার্মেশন স্লিপ নিয়ে ক্লিনিকে উপস্থিত থাকুন।'
                  : 'Please arrive 15 minutes prior to your chamber time with this confirmation ID and slip.'}
              </p>

              <div className="flex flex-col sm:flex-row gap-3 pt-2 no-print">
                <button
                  type="button"
                  onClick={() => downloadAppointmentSlipPdf(confirmedSlip, clinic)}
                  className="flex-1 min-h-[46px] px-5 rounded-lg bg-[#0B3B66] text-white text-sm font-semibold hover:bg-[#0E4D85] inline-flex items-center justify-center gap-2 whitespace-nowrap"
                >
                  <Download className="w-4 h-4 shrink-0" />
                  <span>{t('downloadSlipPdf', lang)}</span>
                </button>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="flex-1 min-h-[46px] px-5 rounded-lg border border-slate-300 bg-white text-[#0F2238] text-sm font-semibold hover:bg-slate-50 inline-flex items-center justify-center gap-2 whitespace-nowrap"
                >
                  <Printer className="w-4 h-4 shrink-0" />
                  <span>{t('printSlip', lang)}</span>
                </button>
                <button
                  type="button"
                  onClick={onBack}
                  className="min-h-[46px] px-5 rounded-lg text-sm font-semibold text-[#0B3B66] hover:bg-[#F4F8FC] whitespace-nowrap"
                >
                  {t('backToDoctors', lang)}
                </button>
              </div>
            </div>
          </div>
        ) : (
          <>
            {/* Doctor Profile Summary Card (Text-Only) */}
            <section className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6">
              <p className="text-xs font-semibold text-[#0E4D85]">
                {lang === 'bn' ? doctor.specialtyBn : doctor.specialty}
              </p>
              <h1 className="text-2xl sm:text-3xl font-bold text-[#0F2238] mt-1 leading-tight">
                {lang === 'bn' ? doctor.nameBn : doctor.name}
              </h1>
              {lang === 'bn' && (
                <p className="text-sm text-slate-500 mt-0.5">{doctor.name}</p>
              )}
              <p className="text-sm font-medium text-slate-700 mt-2">{doctor.qualifications}</p>
              {(doctor.professionalDetails || doctor.professionalDetailsBn) && (
                <p className="text-xs sm:text-sm text-slate-600 mt-1.5 leading-relaxed">
                  {lang === 'bn' && doctor.professionalDetailsBn
                    ? doctor.professionalDetailsBn
                    : doctor.professionalDetails}
                </p>
              )}
              {(doctor.attachedHospital || doctor.attachedHospitalBn) && (
                <p className="text-xs sm:text-sm text-slate-600 mt-1">
                  <span className="font-semibold text-slate-700">
                    {t('attachedHospital', lang)}:
                  </span>{' '}
                  {lang === 'bn' && doctor.attachedHospitalBn
                    ? doctor.attachedHospitalBn
                    : doctor.attachedHospital}
                </p>
              )}
              {showDoctorFee && (
                <p className="mt-3 inline-flex items-center gap-1.5 text-xs sm:text-sm font-semibold text-[#15803D] bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-1.5 font-mono tabular-nums">
                  <span>
                    {lang === 'bn'
                      ? `ভিজিট ফি: ₹${doctor.consultationFee} (রিসেপশনে জমা দেবেন)`
                      : `Consultation Fee: ₹${doctor.consultationFee} (Pay at clinic reception)`}
                  </span>
                </p>
              )}
            </section>

            {/* Multi-Session Selector (Dr. Sayantan Roy Morning / Evening, Dr. Anirban Mukherjee Mon / Fri) */}
            {doctorSchedules.length > 1 && (
              <section className="space-y-2.5">
                <h2 className="text-sm font-bold text-[#0F2238]">
                  {t('selectSession', lang)}
                </h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {doctorSchedules.map((sched) => {
                    const active = sched.sessionId === activeSchedule?.sessionId;
                    return (
                      <button
                        key={sched.sessionId}
                        type="button"
                        onClick={() => {
                          setSelectedSessionId(sched.sessionId);
                          setSelectedDateRow(null);
                          setErrorMsg(null);
                        }}
                        className={`text-left p-4 rounded-xl border transition-colors min-h-[48px] ${
                          active
                            ? 'border-[#0B3B66] bg-[#E8F1FA]'
                            : 'border-slate-200 bg-white hover:border-slate-300'
                        }`}
                      >
                        <div className="text-base font-bold text-[#0F2238]">
                          {lang === 'bn' ? sched.labelBn : sched.label}
                        </div>
                        <div className="text-xs text-slate-600 mt-1">
                          {formatWeekdays(sched.weekdays, lang)} ·{' '}
                          <span className="font-semibold text-[#0B3B66]">
                            {lang === 'bn' ? sched.displayTimeBn : sched.displayTime}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>
            )}

            {/* No Schedule Configured Notice */}
            {doctorSchedules.length === 0 && (
              <section className="bg-amber-50 border border-amber-200 rounded-xl p-5 sm:p-6 space-y-3">
                <div className="flex items-start gap-3">
                  <AlertCircle className="w-5 h-5 shrink-0 mt-0.5 text-amber-700" />
                  <div className="space-y-1">
                    <h2 className="text-base font-bold text-amber-950">
                      {lang === 'bn'
                        ? 'এই ডাক্তারের চেম্বার সময়সূচি এখনও সেট করা হয়নি'
                        : 'Chamber Schedule Not Set Yet'}
                    </h2>
                    <p className="text-xs sm:text-sm text-amber-900 leading-relaxed">
                      {lang === 'bn'
                        ? 'এই ডাক্তারের জন্য এখনও কোনো বুকিং সেশন চালু করা হয়নি। ক্লিনিক অ্যাডমিন প্যানেলে গিয়ে Schedules → Add Session থেকে চেম্বারের দিন ও সময় যোগ করলে অনলাইন বুকিং চালু হয়ে যাবে।'
                        : 'No bookable chamber schedule has been configured for this doctor yet. The clinic administrator can add weekly days and times under Admin → Schedules → Add Session to enable online booking.'}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={onBack}
                  className="min-h-[42px] px-4 rounded-lg border border-amber-300 bg-white text-xs font-semibold text-amber-950 hover:bg-amber-100"
                >
                  {t('backToDoctors', lang)}
                </button>
              </section>
            )}

            {/* DYNAMIC UPCOMING CHAMBER DATES (Asia/Kolkata, Any Date Selectable!) */}
            {activeSchedule && (
              <section className="space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
                  <div>
                    <h2 className="text-lg sm:text-xl font-bold text-[#0F2238]">
                      {t('availableDatesTitle', lang)}
                    </h2>
                    <p className="text-xs sm:text-sm text-slate-600 mt-0.5">
                      {lang === 'bn' ? activeSchedule.labelBn : activeSchedule.label} ·{' '}
                      {formatWeekdays(activeSchedule.weekdays, lang)} ·{' '}
                      {lang === 'bn' ? activeSchedule.displayTimeBn : activeSchedule.displayTime}
                    </p>
                  </div>
                  <p className="text-xs text-[#0B3B66] font-medium">
                    {lang === 'bn'
                      ? 'যেকোনো আসন্ন তারিখ বেছে নিন (রবিবার বন্ধ)'
                      : 'Choose any upcoming date (Closed Sunday)'}
                  </p>
                </div>

                {!activeSchedule.isEnabled ? (
                  <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-sm text-amber-900 flex items-start gap-2.5">
                    <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
                    <span>{t('sessionClosedShort', lang)}</span>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {upcomingDates.map((row) => {
                      const isSelected = selectedDateRow?.date === row.date;
                      const isAvailable = row.availability === 'available';
                      const isFull = row.availability === 'full';
                      const hasCapLimit = row.maxCapacity > 0;

                      return (
                        <div
                          key={row.date}
                          className={`bg-white rounded-xl border p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 transition-colors ${
                            isSelected
                              ? 'border-[#0B3B66] bg-[#F4F8FC]'
                              : isAvailable
                              ? 'border-[#9EC0DF]'
                              : 'border-slate-200'
                          }`}
                        >
                          <div className="space-y-1.5 min-w-0">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                              <Calendar className="w-4 h-4 text-[#0B3B66] shrink-0" />
                              <h3 className="text-base font-bold text-[#0F2238]">
                                {formatReadableDate(row.date, lang)}
                              </h3>
                            </div>

                            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
                              <span className="inline-flex items-center gap-1 font-medium">
                                <Clock className="w-3.5 h-3.5 text-slate-500" />
                                {lang === 'bn'
                                  ? activeSchedule.displayTimeBn
                                  : activeSchedule.displayTime}
                              </span>
                              <span className="font-mono tabular-nums">
                                {t('bookedLabel', lang)}:{' '}
                                <strong className="text-[#0F2238]">{row.bookedCount}</strong>
                              </span>
                              {hasCapLimit && (
                                <span
                                  className={`font-mono tabular-nums font-semibold ${
                                    isFull ? 'text-red-700' : 'text-[#15803D]'
                                  }`}
                                >
                                  {t('availableLabel', lang)}: {row.remaining} / {row.maxCapacity}
                                </span>
                              )}
                              {isAvailable && (
                                <span className="font-mono tabular-nums text-[#0B3B66] font-semibold">
                                  {lang === 'bn'
                                    ? `পরবর্তী সিরিয়াল: #${row.lastSerial + 1}`
                                    : `Next Serial: #${row.lastSerial + 1}`}
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="shrink-0">
                            {isAvailable ? (
                              <button
                                type="button"
                                onClick={() => handleSelectDate(row)}
                                className={`w-full sm:w-auto min-h-[44px] px-5 py-2.5 rounded-lg text-sm font-semibold transition-colors whitespace-nowrap ${
                                  isSelected
                                    ? 'bg-[#15803D] text-white'
                                    : 'bg-[#0B3B66] text-white hover:bg-[#0E4D85]'
                                }`}
                              >
                                {isSelected
                                  ? lang === 'bn'
                                    ? 'নির্বাচিত তারিখ'
                                    : 'Selected'
                                  : t('bookThisDate', lang)}
                              </button>
                            ) : isFull ? (
                              <button
                                type="button"
                                disabled
                                className="w-full sm:w-auto min-h-[44px] px-5 py-2.5 rounded-lg bg-red-50 border border-red-200 text-red-700 text-sm font-bold cursor-not-allowed whitespace-nowrap"
                              >
                                {t('fullLabel', lang)}
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled
                                className="w-full sm:w-auto min-h-[44px] px-4 py-2.5 rounded-lg bg-slate-100 border border-slate-200 text-slate-600 text-xs font-semibold cursor-not-allowed whitespace-nowrap"
                              >
                                {lang === 'bn' ? 'বুকিং বন্ধ' : 'Closed'}
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            )}

            {/* PATIENT DETAILS FORM */}
            {selectedDateRow && activeSchedule && (
              <div
                ref={formRef}
                className="bg-white border-2 border-[#0B3B66] rounded-xl p-5 sm:p-6 space-y-5"
              >
                <div className="border-b border-slate-200 pb-3">
                  <h2 className="text-lg sm:text-xl font-bold text-[#0B3B66]">
                    {t('bookFormTitle', lang)}
                  </h2>
                  <p className="text-xs text-slate-600 mt-1">
                    {lang === 'bn'
                      ? 'নাম ও মোবাইল নম্বর দিয়ে আপনার সিরিয়াল নম্বর নিশ্চিত করুন।'
                      : 'Enter patient name and mobile number to confirm your serial number.'}
                  </p>
                </div>

                {/* Read-only booking summary */}
                <div
                  className={`grid grid-cols-1 ${
                    showDoctorFee ? 'sm:grid-cols-4' : 'sm:grid-cols-3'
                  } gap-3 bg-[#F4F8FC] border border-[#CFE0F2] rounded-lg p-3.5 text-xs`}
                >
                  <div>
                    <p className="text-slate-600">{lang === 'bn' ? 'ডাক্তার' : 'Doctor'}</p>
                    <p className="font-bold text-[#0F2238] mt-0.5">
                      {lang === 'bn' ? doctor.nameBn : doctor.name}
                    </p>
                  </div>
                  <div>
                    <p className="text-slate-600">{lang === 'bn' ? 'তারিখ' : 'Date'}</p>
                    <p className="font-bold text-[#0B3B66] mt-0.5">
                      {formatReadableDate(selectedDateRow.date, lang)}
                    </p>
                  </div>
                  <div>
                    <p className="text-slate-600">{lang === 'bn' ? 'সময়' : 'Time'}</p>
                    <p className="font-bold text-[#0F2238] mt-0.5">
                      {lang === 'bn'
                        ? activeSchedule.displayTimeBn
                        : activeSchedule.displayTime}
                    </p>
                  </div>
                  {showDoctorFee && (
                    <div>
                      <p className="text-slate-600">
                        {lang === 'bn' ? 'ভিজিট ফি' : 'Consultation Fee'}
                      </p>
                      <p className="font-bold text-[#15803D] font-mono tabular-nums mt-0.5">
                        ₹{doctor.consultationFee}
                      </p>
                    </div>
                  )}
                </div>

                <form onSubmit={handleConfirmBooking} className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label
                        htmlFor="page-patient-name"
                        className="block text-sm font-semibold text-[#0F2238] mb-1.5"
                      >
                        {t('patientName', lang)} *
                      </label>
                      <input
                        id="page-patient-name"
                        type="text"
                        required
                        maxLength={100}
                        value={patientName}
                        onChange={(e) => setPatientName(e.target.value)}
                        placeholder={t('patientNamePlaceholder', lang)}
                        className="w-full min-h-[46px] px-3.5 rounded-lg border border-slate-300 bg-white text-sm text-[#0F2238] focus:outline-none focus:ring-2 focus:ring-[#0B3B66]"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="page-patient-phone"
                        className="block text-sm font-semibold text-[#0F2238] mb-1.5"
                      >
                        {t('patientPhone', lang)} *
                      </label>
                      <input
                        id="page-patient-phone"
                        type="tel"
                        inputMode="numeric"
                        required
                        maxLength={13}
                        value={patientPhone}
                        onChange={(e) => setPatientPhone(e.target.value)}
                        placeholder={t('patientPhonePlaceholder', lang)}
                        className="w-full min-h-[46px] px-3.5 rounded-lg border border-slate-300 bg-white text-sm font-mono tabular-nums text-[#0F2238] focus:outline-none focus:ring-2 focus:ring-[#0B3B66]"
                      />
                    </div>
                  </div>

                  {errorMsg && (
                    <div className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-red-800 text-xs flex items-start gap-2">
                      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                      <span>{errorMsg}</span>
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={submitting}
                    className="w-full min-h-[50px] px-6 py-3 rounded-lg bg-[#0B3B66] text-white text-sm sm:text-base font-bold hover:bg-[#0E4D85] disabled:bg-slate-400 transition-colors flex items-center justify-center gap-2"
                  >
                    {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
                    <span>
                      {submitting
                        ? t('bookingInProgress', lang)
                        : t('confirmAppointment', lang)}
                    </span>
                  </button>
                </form>
              </div>
            )}
          </>
        )}
      </main>
    </div>
  );
}
