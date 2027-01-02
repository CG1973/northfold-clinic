import { CheckCircle2, Download, Printer, X } from 'lucide-react';
import { isLegacySurakshaClinic } from '../lib/clinicConfig';
import { CLINIC_INFO } from '../lib/clinicData';
import { formatReadableDate } from '../lib/dateUtils';
import { statusLabel, t } from '../lib/i18n';
import { downloadAppointmentSlipPdf } from '../lib/pdfService';
import type { BookingLookupReceipt, BookingResult, Clinic, Language } from '../types';

interface Props {
  clinic?: Clinic;
  slip: BookingResult | BookingLookupReceipt;
  lang: Language;
  onClose: () => void;
  onBookAnother?: () => void;
}

export function AppointmentSlipModal({ clinic, slip, lang, onClose, onBookAnother }: Props) {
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
  const showFee =
    'showFeeToPatients' in slip &&
    Boolean(slip.showFeeToPatients) &&
    typeof slip.feeAmount === 'number' &&
    slip.feeAmount > 0;

  const doctorDisplay =
    lang === 'bn' && 'doctorNameBn' in slip && slip.doctorNameBn
      ? slip.doctorNameBn
      : slip.doctorName;
  const specialtyDisplay =
    lang === 'bn' && 'doctorSpecialtyBn' in slip && slip.doctorSpecialtyBn
      ? slip.doctorSpecialtyBn
      : slip.doctorSpecialty;
  const sessionDisplay =
    lang === 'bn' && 'sessionLabelBn' in slip && slip.sessionLabelBn
      ? slip.sessionLabelBn
      : slip.sessionLabel;
  const timeDisplay =
    lang === 'bn' && 'appointmentTimeBn' in slip && slip.appointmentTimeBn
      ? slip.appointmentTimeBn
      : slip.appointmentTime;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-4 overflow-y-auto">
      <div className="w-full max-w-xl bg-white rounded-xl border border-slate-200 shadow-xl my-auto">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 no-print">
          <div className="flex items-center gap-2 text-[#15803D]">
            <CheckCircle2 className="w-5 h-5 shrink-0" />
            <h2 className="text-base font-bold text-[#0F2238]">
              {lang === 'bn' ? 'অ্যাপয়েন্টমেন্ট নিশ্চিত হয়েছে' : 'Appointment Slip'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Printable A4/A5 Sheet */}
        <div className="print-sheet p-5 sm:p-6">
          <div className="border-b border-slate-200 pb-4 mb-4">
            <h3 className="text-lg font-bold text-[#0B3B66] leading-tight">
              {clinicTitle}
            </h3>
            {clinicAddress && (
              <p className="text-xs text-slate-600 mt-1">{clinicAddress}</p>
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

          <div className="grid grid-cols-2 gap-4 rounded-lg bg-[#F4F8FC] border border-[#D4E4F4] p-4 mb-5">
            <div>
              <div className="text-xs font-medium text-slate-600">
                {lang === 'bn' ? 'আপনার সিরিয়াল নম্বর' : t('serialNumber', lang)}
              </div>
              <div className="text-3xl font-bold text-[#0B3B66] font-mono tabular-nums mt-0.5">
                #{String(slip.serialNumber).padStart(2, '0')}
              </div>
            </div>
            <div className="text-right">
              <div className="text-xs font-medium text-slate-600">{t('confirmationId', lang)}</div>
              <div className="text-base sm:text-lg font-semibold text-[#0F2238] font-mono tabular-nums mt-1.5 break-all">
                {slip.confirmationId}
              </div>
            </div>
          </div>

          <dl className="divide-y divide-slate-100 text-sm">
            <div className="py-2.5 flex justify-between gap-4">
              <dt className="text-slate-600">{t('patientName', lang)}</dt>
              <dd className="font-semibold text-[#0F2238] text-right">{slip.patientName}</dd>
            </div>
            <div className="py-2.5 flex justify-between gap-4">
              <dt className="text-slate-600">{lang === 'bn' ? 'ডাক্তার' : 'Doctor'}</dt>
              <dd className="font-semibold text-[#0F2238] text-right">{doctorDisplay}</dd>
            </div>
            <div className="py-2.5 flex justify-between gap-4">
              <dt className="text-slate-600">{lang === 'bn' ? 'বিভাগ' : 'Specialty'}</dt>
              <dd className="text-[#0F2238] text-right">{specialtyDisplay}</dd>
            </div>
            <div className="py-2.5 flex justify-between gap-4">
              <dt className="text-slate-600">{lang === 'bn' ? 'তারিখ' : 'Date'}</dt>
              <dd className="font-semibold text-[#0F2238] text-right tabular-nums">
                {formatReadableDate(slip.appointmentDate, lang)}
              </dd>
            </div>
            <div className="py-2.5 flex justify-between gap-4">
              <dt className="text-slate-600">{t('sessionTime', lang)}</dt>
              <dd className="text-[#0F2238] text-right">
                {sessionDisplay} · {timeDisplay}
              </dd>
            </div>
            <div className="py-2.5 flex justify-between gap-4">
              <dt className="text-slate-600">{lang === 'bn' ? 'অবস্থা' : 'Status'}</dt>
              <dd
                className={`font-semibold text-right ${
                  slip.bookingStatus === 'cancelled'
                    ? 'text-red-700'
                    : slip.bookingStatus === 'completed'
                    ? 'text-[#0B3B66]'
                    : 'text-[#15803D]'
                }`}
              >
                {statusLabel(slip.bookingStatus, lang)}
              </dd>
            </div>
            {showFee && 'feeAmount' in slip && (
              <div className="py-2.5 flex justify-between gap-4">
                <dt className="text-slate-600">
                  {lang === 'bn' ? 'ভিজিট ফি' : 'Consultation Fee'}
                </dt>
                <dd className="font-semibold text-[#0B3B66] text-right font-mono tabular-nums">
                  ₹{slip.feeAmount}{' '}
                  <span className="text-xs font-sans font-normal text-slate-600">
                    {lang === 'bn' ? '(রিসেপশনে জমা দেবেন)' : '(Pay at clinic reception)'}
                  </span>
                </dd>
              </div>
            )}
          </dl>

          <p className="mt-4 pt-3 border-t border-slate-200 text-xs text-slate-600 leading-relaxed">
            {lang === 'bn'
              ? 'অনুগ্রহ করে চেম্বার সময়ের ১৫ মিনিট আগে এই স্লিপ ও কনফার্মেশন আইডি নিয়ে ক্লিনিকে উপস্থিত থাকুন।'
              : 'Please arrive 15 minutes prior to your chamber time with this confirmation ID and slip.'}
          </p>
        </div>

        {/* Actions */}
        <div className="px-5 pb-5 pt-2 flex flex-col sm:flex-row gap-2.5 no-print">
          <button
            type="button"
            onClick={() => downloadAppointmentSlipPdf(slip, clinic)}
            className="flex-1 min-h-[44px] px-4 py-2.5 rounded-lg bg-[#0B3B66] text-white text-sm font-semibold flex items-center justify-center gap-2 hover:bg-[#0E4D85] transition-colors whitespace-nowrap"
          >
            <Download className="w-4 h-4 shrink-0" />
            <span>{t('downloadSlipPdf', lang)}</span>
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="flex-1 min-h-[44px] px-4 py-2.5 rounded-lg border border-slate-300 bg-white text-[#0F2238] text-sm font-semibold flex items-center justify-center gap-2 hover:bg-slate-50 transition-colors whitespace-nowrap"
          >
            <Printer className="w-4 h-4 shrink-0" />
            <span>{t('printSlip', lang)}</span>
          </button>
          {onBookAnother && (
            <button
              type="button"
              onClick={onBookAnother}
              className="min-h-[44px] px-4 py-2.5 rounded-lg text-sm font-medium text-[#0B3B66] hover:bg-[#F4F8FC] transition-colors whitespace-nowrap"
            >
              {t('bookAnother', lang)}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
