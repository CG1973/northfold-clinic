import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { CLINIC_INFO } from './clinicData';
import { formatShortDate } from './dateUtils';
import type { Appointment, BookingLookupReceipt, BookingResult } from '../types';

export function downloadAppointmentSlipPdf(
  slip: BookingResult | BookingLookupReceipt
): void {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a5' });

  doc.setFillColor(11, 59, 102);
  doc.rect(0, 0, 148, 28, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.text(CLINIC_INFO.clinicName, 12, 12);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.text(CLINIC_INFO.address, 12, 18);
  doc.text(
    `Appointment: ${CLINIC_INFO.appointmentPhone}   |   Medicine Shop: ${CLINIC_INFO.medicinePhone}`,
    12,
    23
  );

  doc.setTextColor(15, 34, 56);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.text('APPOINTMENT CONFIRMATION SLIP', 12, 38);

  // Serial Highlight Box
  doc.setFillColor(240, 246, 252);
  doc.setDrawColor(11, 59, 102);
  doc.roundedRect(12, 43, 124, 24, 2, 2, 'FD');

  doc.setFontSize(9);
  doc.setTextColor(71, 85, 105);
  doc.text('SERIAL NUMBER', 20, 51);
  doc.text('CONFIRMATION ID', 78, 51);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(22);
  doc.setTextColor(11, 59, 102);
  doc.text(`#${String(slip.serialNumber).padStart(2, '0')}`, 20, 62);

  doc.setFontSize(13);
  doc.setTextColor(15, 34, 56);
  doc.text(slip.confirmationId, 78, 61);

  autoTable(doc, {
    startY: 73,
    theme: 'grid',
    styles: { fontSize: 9, cellPadding: 2.8, textColor: [15, 34, 56] },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 44, fillColor: [248, 250, 252] },
    },
    body: [
      ['Patient Name', slip.patientName],
      ['Doctor', slip.doctorName],
      ['Specialty', slip.doctorSpecialty],
      ['Session', slip.sessionLabel],
      ['Appointment Date', formatShortDate(slip.appointmentDate)],
      ['Chamber Time', slip.appointmentTime],
      ['Status', slip.bookingStatus.toUpperCase().replace('_', ' ')],
    ],
  });

  const finalY = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY || 136;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.2);
  doc.setTextColor(71, 85, 105);
  doc.text(
    'Please arrive at the clinic 15 minutes before your chamber time with this slip.',
    12,
    finalY + 9
  );
  doc.text(
    `Clinic Hours: ${CLINIC_INFO.hours} (Closed Sunday) · For queries call ${CLINIC_INFO.appointmentPhone}`,
    12,
    finalY + 14
  );

  doc.save(`Surokkha-Slip-${slip.confirmationId}.pdf`);
}

export function downloadDoctorReportPdf(
  title: string,
  subtitle: string,
  rows: Appointment[],
  filename: string
): void {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });

  doc.setFillColor(11, 59, 102);
  doc.rect(0, 0, 210, 24, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.text(CLINIC_INFO.clinicName, 12, 10);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.text(
    `${CLINIC_INFO.address}  |  Ph: ${CLINIC_INFO.appointmentPhone} / ${CLINIC_INFO.medicinePhone}`,
    12,
    17
  );

  doc.setTextColor(15, 34, 56);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.text(title, 12, 33);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(71, 85, 105);
  doc.text(subtitle, 12, 39);

  const tableRows = rows.map((apt) => [
    String(apt.serialNumber).padStart(2, '0'),
    apt.confirmationId,
    apt.patientName,
    apt.patientPhone,
    `${apt.doctorName}\n${apt.sessionLabel}`,
    `${formatShortDate(apt.appointmentDate)}\n${apt.appointmentTime}`,
    apt.bookingSource === 'walk-in' ? 'Walk-In' : 'Online',
    apt.bookingStatus.toUpperCase().replace('_', ' '),
  ]);

  autoTable(doc, {
    startY: 44,
    head: [['SL', 'ID', 'Patient Name', 'Mobile', 'Doctor & Session', 'Date / Time', 'Source', 'Status']],
    body: tableRows,
    theme: 'grid',
    headStyles: { fillColor: [11, 59, 102], textColor: [255, 255, 255], fontSize: 8.5 },
    styles: { fontSize: 8, cellPadding: 2.6, valign: 'middle' },
    columnStyles: {
      0: { cellWidth: 10, halign: 'center', fontStyle: 'bold' },
      1: { cellWidth: 28 },
      3: { cellWidth: 23 },
      6: { cellWidth: 16 },
      7: { cellWidth: 20 },
    },
  });

  const totalCount = rows.length;
  const cancelledCount = rows.filter((r) => r.bookingStatus === 'cancelled').length;
  const completedCount = rows.filter((r) => r.bookingStatus === 'completed').length;
  const finalY = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY || 260;

  doc.setFontSize(8.5);
  doc.setTextColor(15, 34, 56);
  doc.text(
    `Total: ${totalCount}   |   Active/Confirmed: ${totalCount - cancelledCount}   |   Completed: ${completedCount}   |   Cancelled: ${cancelledCount}`,
    12,
    Math.min(finalY + 8, 285)
  );

  doc.save(filename);
}

export function downloadQrPosterPdf(bookingUrl: string, qrDataUrl: string): void {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });

  doc.setFillColor(11, 59, 102);
  doc.rect(0, 0, 210, 42, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(22);
  doc.text("Surokkha Doctor's Clinic", 105, 19, { align: 'center' });
  doc.setFontSize(14);
  doc.text('& Medicine Shop', 105, 27, { align: 'center' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.text(CLINIC_INFO.address, 105, 35, { align: 'center' });

  doc.setTextColor(11, 59, 102);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(20);
  doc.text('SCAN QR CODE TO BOOK APPOINTMENT', 105, 62, { align: 'center' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(12);
  doc.setTextColor(51, 65, 85);
  doc.text('Instant Serial Number · No App Download Needed · No Login Required', 105, 71, {
    align: 'center',
  });

  // White QR frame
  doc.setDrawColor(11, 59, 102);
  doc.setLineWidth(1.2);
  doc.roundedRect(50, 82, 110, 110, 6, 6, 'S');
  doc.addImage(qrDataUrl, 'PNG', 56, 88, 98, 98);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(15, 34, 56);
  doc.text(bookingUrl, 105, 206, { align: 'center' });

  doc.setFillColor(240, 246, 252);
  doc.roundedRect(24, 220, 162, 34, 4, 4, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(11, 59, 102);
  doc.text(`Appointment Helpline: ${CLINIC_INFO.appointmentPhone}`, 105, 232, { align: 'center' });
  doc.text(`Medicine Shop: ${CLINIC_INFO.medicinePhone}`, 105, 240, { align: 'center' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.setTextColor(51, 65, 85);
  doc.text(`Clinic Hours: ${CLINIC_INFO.hours}  |  Weekly Holiday: Sunday`, 105, 248, {
    align: 'center',
  });

  doc.setFontSize(9);
  doc.setTextColor(100, 116, 139);
  doc.text('1. Scan QR   2. Select Doctor   3. Enter Name & Mobile   4. Get Serial Number', 105, 272, {
    align: 'center',
  });

  doc.save('Surokkha-Clinic-Booking-QR.pdf');
}

export function downloadAppointmentsCsv(filename: string, rows: Appointment[]): void {
  const headers = [
    'Serial',
    'Confirmation ID',
    'Patient Name',
    'Mobile',
    'Doctor',
    'Specialty',
    'Session',
    'Date',
    'Time',
    'Source',
    'Status',
    'Notes',
  ];
  const escapeCsv = (val: unknown) => {
    const str = String(val ?? '');
    if (str.includes(',') || str.includes('"') || str.includes('\n')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };
  const lines = [
    headers.join(','),
    ...rows.map((r) =>
      [
        r.serialNumber,
        r.confirmationId,
        r.patientName,
        r.patientPhone,
        r.doctorName,
        r.doctorSpecialty,
        r.sessionLabel,
        r.appointmentDate,
        r.appointmentTime,
        r.bookingSource,
        r.bookingStatus,
        r.notes || '',
      ]
        .map(escapeCsv)
        .join(',')
    ),
  ];
  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
