import { useMemo, useState } from 'react';
import { Download, Printer } from 'lucide-react';
import { CLINIC_INFO } from '../lib/clinicData';
import { formatShortDate, getTodayIST } from '../lib/dateUtils';
import { statusLabel } from '../lib/i18n';
import { downloadAppointmentsCsv, downloadDoctorReportPdf } from '../lib/pdfService';
import type { Appointment, Doctor, Language } from '../types';

interface Props {
  doctors: Doctor[];
  appointments: Appointment[];
  lang: Language;
}

export function AdminReportsTab({ doctors, appointments, lang }: Props) {
  const [reportType, setReportType] = useState<'daily' | 'doctor' | 'cancelled'>('daily');
  const [selectedDate, setSelectedDate] = useState(getTodayIST());
  const [selectedDoctorId, setSelectedDoctorId] = useState(doctors[0]?.doctorId || 'all');

  const rows = useMemo(() => {
    return appointments
      .filter((a) => {
        if (selectedDate && a.appointmentDate !== selectedDate) return false;
        if (reportType === 'doctor' && selectedDoctorId !== 'all' && a.doctorId !== selectedDoctorId) {
          return false;
        }
        if (reportType === 'cancelled' && a.bookingStatus !== 'cancelled') return false;
        return true;
      })
      .sort((a, b) => a.doctorName.localeCompare(b.doctorName) || a.serialNumber - b.serialNumber);
  }, [appointments, reportType, selectedDate, selectedDoctorId]);

  const reportTitle =
    reportType === 'cancelled'
      ? 'Cancelled Bookings Report'
      : reportType === 'doctor'
      ? `Doctor-Wise Patient List${
          selectedDoctorId !== 'all'
            ? ` — ${doctors.find((d) => d.doctorId === selectedDoctorId)?.name || ''}`
            : ''
        }`
      : 'Daily Appointment Register';

  const subtitle = `Date: ${selectedDate ? formatShortDate(selectedDate) : 'All Dates'}  |  Total Records: ${rows.length}`;

  return (
    <div className="space-y-5">
      {/* Controls */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-4 no-print">
        <div className="flex flex-wrap gap-2">
          {[
            { id: 'daily', bn: 'দৈনিক রেজিস্টার', en: 'Daily Register' },
            { id: 'doctor', bn: 'ডাক্তার ভিত্তিক', en: 'Doctor-Wise' },
            { id: 'cancelled', bn: 'বাতিল তালিকা', en: 'Cancelled Report' },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setReportType(tab.id as typeof reportType)}
              className={`min-h-[40px] px-4 rounded-lg text-xs font-semibold transition-colors ${
                reportType === tab.id
                  ? 'bg-[#0B3B66] text-white'
                  : 'bg-[#F4F8FC] text-slate-700 hover:bg-[#E3EFF9]'
              }`}
            >
              {lang === 'bn' ? tab.bn : tab.en}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              {lang === 'bn' ? 'তারিখ' : 'Date'}
            </label>
            <input
              type="date"
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value)}
              className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 text-sm"
            />
          </div>
          {reportType === 'doctor' && (
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                {lang === 'bn' ? 'ডাক্তার' : 'Doctor'}
              </label>
              <select
                value={selectedDoctorId}
                onChange={(e) => setSelectedDoctorId(e.target.value)}
                className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 text-sm"
              >
                <option value="all">{lang === 'bn' ? 'সব ডাক্তার' : 'All Doctors'}</option>
                {doctors.map((d) => (
                  <option key={d.doctorId} value={d.doctorId}>
                    {d.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="flex items-end gap-2">
            <button
              type="button"
              onClick={() =>
                downloadDoctorReportPdf(
                  reportTitle,
                  subtitle,
                  rows,
                  `Surokkha-${reportType}-${selectedDate || 'all'}.pdf`
                )
              }
              className="flex-1 min-h-[42px] px-3 rounded-lg bg-[#0B3B66] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>PDF</span>
            </button>
            <button
              type="button"
              onClick={() =>
                downloadAppointmentsCsv(`Surokkha-${reportType}-${selectedDate || 'all'}.csv`, rows)
              }
              className="flex-1 min-h-[42px] px-3 rounded-lg border border-slate-300 text-[#0F2238] text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>CSV</span>
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="flex-1 min-h-[42px] px-3 rounded-lg border border-slate-300 text-[#0F2238] text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>{lang === 'bn' ? 'প্রিন্ট' : 'Print'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Printable A4 Report View */}
      <div className="print-sheet bg-white border border-slate-200 rounded-xl p-5 overflow-x-auto">
        <div className="border-b border-slate-200 pb-3 mb-4">
          <h3 className="text-lg font-bold text-[#0B3B66]">{CLINIC_INFO.clinicName}</h3>
          <p className="text-xs text-slate-600">{CLINIC_INFO.address}</p>
          <p className="text-xs text-slate-700 font-semibold mt-1">
            {reportTitle} · {subtitle}
          </p>
        </div>

        {rows.length === 0 ? (
          <p className="text-sm text-slate-500 py-8 text-center">
            {lang === 'bn'
              ? 'নির্বাচিত তারিখে কোনো অ্যাপয়েন্টমেন্ট পাওয়া যায়নি।'
              : 'No appointments found for the selected filter.'}
          </p>
        ) : (
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-300 bg-[#F4F8FC] text-[#0F2238]">
                <th className="py-2.5 px-2 font-semibold">SL</th>
                <th className="py-2.5 px-2 font-semibold">ID</th>
                <th className="py-2.5 px-2 font-semibold">{lang === 'bn' ? 'রোগী' : 'Patient'}</th>
                <th className="py-2.5 px-2 font-semibold">{lang === 'bn' ? 'মোবাইল' : 'Mobile'}</th>
                <th className="py-2.5 px-2 font-semibold">{lang === 'bn' ? 'ডাক্তার' : 'Doctor'}</th>
                <th className="py-2.5 px-2 font-semibold">{lang === 'bn' ? 'তারিখ ও সময়' : 'Date & Time'}</th>
                <th className="py-2.5 px-2 font-semibold">{lang === 'bn' ? 'উৎস' : 'Source'}</th>
                <th className="py-2.5 px-2 font-semibold">{lang === 'bn' ? 'অবস্থা' : 'Status'}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {rows.map((r) => (
                <tr key={r.appointmentId}>
                  <td className="py-2 px-2 font-mono font-bold tabular-nums">
                    #{String(r.serialNumber).padStart(2, '0')}
                  </td>
                  <td className="py-2 px-2 font-mono tabular-nums">{r.confirmationId}</td>
                  <td className="py-2 px-2 font-medium">{r.patientName}</td>
                  <td className="py-2 px-2 font-mono tabular-nums">{r.patientPhone}</td>
                  <td className="py-2 px-2">{r.doctorName}</td>
                  <td className="py-2 px-2 tabular-nums">
                    {formatShortDate(r.appointmentDate)} · {r.appointmentTime}
                  </td>
                  <td className="py-2 px-2">{r.bookingSource === 'walk-in' ? 'Walk-In' : 'Online'}</td>
                  <td className="py-2 px-2 font-semibold">{statusLabel(r.bookingStatus, lang)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
