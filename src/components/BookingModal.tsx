import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { AlertCircle, Loader2, X } from 'lucide-react';
import {
  bookAppointmentAtomic,
  getUpcomingSessionDatesView,
  type BookingError,
} from '../lib/bookingService';
import { formatReadableDate, formatWeekdays, isValidIndianPhone } from '../lib/dateUtils';
import { t } from '../lib/i18n';
import type {
  BookingResult,
  Clinic,
  DailySlot,
  Doctor,
  Holiday,
  Language,
  Schedule,
} from '../types';

interface Props {
  clinic?: Clinic;
  doctor: Doctor;
  doctors?: Doctor[];
  onChangeDoctorId?: (doctorId: string) => void;
  schedules: Schedule[];
  slotsById: Record<string, DailySlot>;
  holidays: Holiday[];
  lang: Language;
  bookingSource?: 'online' | 'walk-in';
  onClose: () => void;
  onSuccess: (result: BookingResult) => void;
}

export function BookingModal({
  clinic,
  doctor,
  doctors,
  onChangeDoctorId,
  schedules,
  slotsById,
  holidays,
  lang,
  bookingSource = 'walk-in',
  onClose,
  onSuccess,
}: Props) {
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

  useEffect(() => {
    if (!doctorSchedules.some((s) => s.sessionId === selectedSessionId)) {
      setSelectedSessionId(doctorSchedules[0]?.sessionId || '');
    }
  }, [doctorSchedules, selectedSessionId]);

  const selectedSchedule =
    doctorSchedules.find((s) => s.sessionId === selectedSessionId) || doctorSchedules[0] || null;

  const upcomingDates = useMemo(() => {
    if (!selectedSchedule) return [];
    return getUpcomingSessionDatesView(selectedSchedule, slotsById, holidays, 8);
  }, [selectedSchedule, slotsById, holidays]);

  const [selectedDate, setSelectedDate] = useState<string>('');

  useEffect(() => {
    const openDate = upcomingDates.find((d) => d.availability === 'available')?.date || '';
    if (!upcomingDates.some((d) => d.date === selectedDate && d.availability === 'available')) {
      setSelectedDate(openDate);
    }
  }, [upcomingDates, selectedDate]);

  const [patientName, setPatientName] = useState('');
  const [patientPhone, setPatientPhone] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const activeDateRow = upcomingDates.find((d) => d.date === selectedDate) || null;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setErrorMsg(null);

    if (!selectedSchedule || !activeDateRow) {
      setErrorMsg(
        lang === 'bn'
          ? 'অনুগ্রহ করে একটি উপলব্ধ তারিখ ও সেশন নির্বাচন করুন।'
          : 'Please select an available chamber date and session.'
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
        schedule: selectedSchedule,
        patientName,
        patientPhone,
        bookingSource,
        holidays,
        selectedDate: activeDateRow.date,
        notes: bookingSource === 'walk-in' ? notes : undefined,
      });
      onSuccess(result);
    } catch (err) {
      const bErr = err as BookingError;
      setErrorMsg(
        lang === 'bn' && bErr.messageBn
          ? bErr.messageBn
          : bErr.message || (lang === 'bn' ? 'বুকিং সম্পন্ন হয়নি।' : 'Booking failed.')
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/55 sm:p-4 overflow-y-auto">
      <div className="w-full max-w-lg bg-white rounded-t-2xl sm:rounded-xl border border-slate-200 shadow-xl my-auto max-h-[94vh] flex flex-col">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-slate-200">
          <div className="min-w-0">
            <p className="text-xs font-medium text-[#0E4D85]">
              {bookingSource === 'walk-in'
                ? lang === 'bn'
                  ? 'ওয়াক-ইন বুকিং (অ্যাডমিন)'
                  : 'Walk-In Booking (Admin)'
                : lang === 'bn'
                ? doctor.specialtyBn
                : doctor.specialty}
            </p>
            <h2 className="text-lg font-bold text-[#0F2238] leading-snug mt-0.5">
              {lang === 'bn' ? doctor.nameBn : doctor.name}
            </h2>
            <p className="text-xs text-slate-600 mt-0.5">{doctor.qualifications}</p>
            {typeof doctor.consultationFee === 'number' &&
              doctor.consultationFee > 0 &&
              (bookingSource === 'walk-in' || doctor.showFeeToPatients) && (
                <p className="text-xs font-semibold text-[#15803D] font-mono mt-1">
                  {lang === 'bn'
                    ? `ভিজিট ফি: ₹${doctor.consultationFee}`
                    : `Fee: ₹${doctor.consultationFee}`}
                </p>
              )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="min-h-[44px] min-w-[44px] -mr-2 flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <form onSubmit={handleSubmit} className="p-5 overflow-y-auto space-y-4">
          {doctors && doctors.length > 1 && onChangeDoctorId && (
            <div>
              <label htmlFor="modal-doctor-select" className="block text-xs font-semibold text-slate-700 mb-1.5">
                {lang === 'bn' ? 'ডাক্তার নির্বাচন' : 'Select Doctor'} *
              </label>
              <select
                id="modal-doctor-select"
                value={doctor.doctorId}
                onChange={(e) => {
                  onChangeDoctorId(e.target.value);
                  setErrorMsg(null);
                }}
                className="w-full min-h-[44px] px-3 rounded-lg border border-slate-300 bg-white text-sm font-medium text-[#0F2238]"
              >
                {doctors.map((d) => (
                  <option key={d.doctorId} value={d.doctorId}>
                    {d.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {doctorSchedules.length > 1 && (
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                {t('selectSession', lang)}
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {doctorSchedules.map((sched) => {
                  const isSelected = sched.sessionId === selectedSessionId;
                  return (
                    <button
                      key={sched.sessionId}
                      type="button"
                      onClick={() => {
                        setSelectedSessionId(sched.sessionId);
                        setErrorMsg(null);
                      }}
                      className={`text-left p-3 rounded-lg border min-h-[44px] ${
                        isSelected
                          ? 'border-[#0B3B66] bg-[#E8F1FA]'
                          : 'border-slate-200 bg-white'
                      }`}
                    >
                      <div className="text-sm font-semibold text-[#0F2238]">
                        {lang === 'bn' ? sched.labelBn : sched.label}
                      </div>
                      <div className="text-xs text-slate-600">
                        {formatWeekdays(sched.weekdays, lang)} ·{' '}
                        {lang === 'bn' ? sched.displayTimeBn : sched.displayTime}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {doctorSchedules.length === 0 ? (
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-950 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
              <span className="leading-relaxed">
                {lang === 'bn'
                  ? 'এই ডাক্তারের কোনো চেম্বার সময়সূচি এখনও সেট করা হয়নি। বুকিং চালু করতে প্রথমে "সময়সূচি ও ছুটি" (Schedules) ট্যাব থেকে একটি সেশন যোগ করুন।'
                  : 'No chamber schedule has been set for this doctor yet. Add an enabled session in the "Schedules" tab before creating walk-in or online bookings.'}
              </span>
            </div>
          ) : (
            <div>
              <label htmlFor="modal-date-select" className="block text-xs font-semibold text-slate-700 mb-1.5">
                {t('availableDatesTitle', lang)} *
              </label>
              <select
                id="modal-date-select"
                value={selectedDate}
                onChange={(e) => setSelectedDate(e.target.value)}
                className="w-full min-h-[44px] px-3 rounded-lg border border-slate-300 bg-white text-sm text-[#0F2238]"
              >
                {upcomingDates.map((d) => (
                  <option key={d.date} value={d.date} disabled={d.availability !== 'available'}>
                    {formatReadableDate(d.date, lang)} —{' '}
                    {d.availability === 'full'
                      ? 'FULL'
                      : d.availability === 'closed'
                      ? 'Closed'
                      : lang === 'bn'
                      ? `বুকিং: ${d.bookedCount}${d.maxCapacity > 0 ? `/${d.maxCapacity}` : ''} (পরবর্তী #${d.lastSerial + 1})`
                      : `Booked: ${d.bookedCount}${d.maxCapacity > 0 ? `/${d.maxCapacity}` : ''} (Next #${d.lastSerial + 1})`}
                  </option>
                ))}
              </select>
              {!activeDateRow && (
                <p className="text-[11px] text-amber-800 mt-1.5">
                  {lang === 'bn'
                    ? 'এই সেশনের জন্য বর্তমানে কোনো খোলা তারিখ নেই। Schedules ট্যাবে গিয়ে সেশনটি "Open" আছে কিনা দেখুন।'
                    : 'No open dates are currently available for this session. Verify the session is set to Open in the Schedules tab.'}
                </p>
              )}
            </div>
          )}

          <div>
            <label htmlFor="booking-patient-name" className="block text-sm font-semibold text-[#0F2238] mb-1">
              {t('patientName', lang)} *
            </label>
            <input
              id="booking-patient-name"
              type="text"
              required
              maxLength={100}
              value={patientName}
              onChange={(e) => setPatientName(e.target.value)}
              placeholder={t('patientNamePlaceholder', lang)}
              className="w-full min-h-[44px] px-3.5 rounded-lg border border-slate-300 bg-white text-sm text-[#0F2238] focus:outline-none focus:ring-2 focus:ring-[#0B3B66]"
            />
          </div>

          <div>
            <label htmlFor="booking-patient-phone" className="block text-sm font-semibold text-[#0F2238] mb-1">
              {t('patientPhone', lang)} *
            </label>
            <input
              id="booking-patient-phone"
              type="tel"
              inputMode="numeric"
              required
              maxLength={13}
              value={patientPhone}
              onChange={(e) => setPatientPhone(e.target.value)}
              placeholder={t('patientPhonePlaceholder', lang)}
              className="w-full min-h-[44px] px-3.5 rounded-lg border border-slate-300 bg-white text-sm font-mono tabular-nums text-[#0F2238] focus:outline-none focus:ring-2 focus:ring-[#0B3B66]"
            />
          </div>

          {bookingSource === 'walk-in' && (
            <div>
              <label htmlFor="booking-notes" className="block text-sm font-semibold text-[#0F2238] mb-1">
                {lang === 'bn' ? 'নোট (ঐচ্ছিক)' : 'Desk Notes (Optional)'}
              </label>
              <input
                id="booking-notes"
                type="text"
                maxLength={300}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder={lang === 'bn' ? 'যেমন: সরাসরি ক্লিনিক ভিজিট' : 'e.g. Direct clinic visit'}
                className="w-full min-h-[44px] px-3.5 rounded-lg border border-slate-300 bg-white text-sm text-[#0F2238] focus:outline-none focus:ring-2 focus:ring-[#0B3B66]"
              />
            </div>
          )}

          {errorMsg && (
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-800 text-xs flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={submitting || !activeDateRow || activeDateRow.availability !== 'available'}
            className="w-full min-h-[48px] px-5 py-3 rounded-lg bg-[#0B3B66] text-white text-sm font-semibold hover:bg-[#0E4D85] disabled:bg-slate-300 disabled:text-slate-600 transition-colors flex items-center justify-center gap-2"
          >
            {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>{submitting ? t('bookingInProgress', lang) : t('confirmBooking', lang)}</span>
          </button>
        </form>
      </div>
    </div>
  );
}
