import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { isLegacySurakshaClinic } from './clinicConfig';
import { CLINIC_INFO } from './clinicData';
import { formatShortDate } from './dateUtils';
import type { Appointment, BookingLookupReceipt, BookingResult, Clinic } from '../types';

type PdfClinicMeta = Pick<
  Clinic,
  'clinicId' | 'slug' | 'isLegacyRoot' | 'name' | 'address' | 'phone' | 'medicinePhone' | 'openingHours'
>;

function resolvePdfClinicInfo(clinic?: PdfClinicMeta) {
  if (!clinic || isLegacySurakshaClinic(clinic as Clinic)) {
    return {
      clinicName: CLINIC_INFO.clinicName,
      shortFilePrefix: 'Surokkha',
      address: CLINIC_INFO.address,
      appointmentPhone: CLINIC_INFO.appointmentPhone,
      medicinePhone: CLINIC_INFO.medicinePhone,
      hours: CLINIC_INFO.hours,
      isLegacy: true,
    };
  }
  const safePrefix = clinic.name.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '') || clinic.slug;
  return {
    clinicName: clinic.name,
    shortFilePrefix: safePrefix,
    address: clinic.address || '',
    appointmentPhone: clinic.phone || '',
    medicinePhone: clinic.medicinePhone || '',
    hours: clinic.openingHours || '',
    isLegacy: false,
  };
}

export function downloadAppointmentSlipPdf(
  slip: BookingResult | BookingLookupReceipt,
  clinic?: PdfClinicMeta
): void {
  const info = resolvePdfClinicInfo(clinic);
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a5' });

  doc.setFillColor(11, 59, 102);
  doc.rect(0, 0, 148, 28, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.text(info.clinicName, 12, 12);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  if (info.address) {
    doc.text(info.address, 12, 18);
  }
  const contactParts = [
    info.appointmentPhone ? `Appointment: ${info.appointmentPhone}` : '',
    info.medicinePhone ? `Medicine Shop: ${info.medicinePhone}` : '',
  ].filter(Boolean);
  if (contactParts.length > 0) {
    doc.text(contactParts.join('   |   '), 12, 23);
  }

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

  const slipBody: [string, string][] = [
    ['Patient Name', slip.patientName],
    ['Doctor', slip.doctorName],
    ['Specialty', slip.doctorSpecialty],
    ['Session', slip.sessionLabel],
    ['Appointment Date', formatShortDate(slip.appointmentDate)],
    ['Chamber Time', slip.appointmentTime],
    ['Status', slip.bookingStatus.toUpperCase().replace('_', ' ')],
  ];
  if (
    'showFeeToPatients' in slip &&
    slip.showFeeToPatients &&
    typeof slip.feeAmount === 'number' &&
    slip.feeAmount > 0
  ) {
    slipBody.push(['Consultation Fee', `Rs. ${slip.feeAmount} (Pay at reception)`]);
  }

  autoTable(doc, {
    startY: 73,
    theme: 'grid',
    styles: { fontSize: 9, cellPadding: 2.8, textColor: [15, 34, 56] },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 44, fillColor: [248, 250, 252] },
    },
    body: slipBody,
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
  const footerLine = [
    info.hours ? `Clinic Hours: ${info.hours}` : '',
    info.isLegacy ? '(Closed Sunday)' : '',
    info.appointmentPhone ? `For queries call ${info.appointmentPhone}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  if (footerLine) {
    doc.text(footerLine, 12, finalY + 14);
  }

  doc.save(`${info.shortFilePrefix}-Slip-${slip.confirmationId}.pdf`);
}

export function downloadDoctorReportPdf(
  title: string,
  subtitle: string,
  rows: Appointment[],
  filename: string,
  clinic?: PdfClinicMeta,
  feeLookup?: Record<string, number>
): void {
  const info = resolvePdfClinicInfo(clinic);
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });

  doc.setFillColor(11, 59, 102);
  doc.rect(0, 0, 297, 24, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.text(info.clinicName, 12, 10);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  const headerSub = [
    info.address,
    info.appointmentPhone
      ? `Ph: ${info.appointmentPhone}${info.medicinePhone ? ` / ${info.medicinePhone}` : ''}`
      : '',
  ]
    .filter(Boolean)
    .join('  |  ');
  if (headerSub) {
    doc.text(headerSub, 12, 17);
  }

  doc.setTextColor(15, 34, 56);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.text(title, 12, 33);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(71, 85, 105);
  doc.text(subtitle, 12, 39);

  const getFee = (apt: Appointment): number => {
    if (typeof apt.feeAmount === 'number' && Number.isFinite(apt.feeAmount)) return apt.feeAmount;
    return feeLookup?.[apt.doctorId] ?? 0;
  };

  let collectedCash = 0;
  let collectedUpi = 0;
  let collectedCard = 0;
  let pendingTotal = 0;
  let paidCount = 0;
  let unpaidCount = 0;
  let waivedCount = 0;

  const tableRows = rows.map((apt) => {
    const fee = getFee(apt);
    const pStatus = apt.paymentStatus || 'unpaid';
    if (apt.bookingStatus !== 'cancelled') {
      if (pStatus === 'paid') {
        paidCount++;
        const mode = apt.paymentMode || 'cash';
        if (mode === 'upi') collectedUpi += fee;
        else if (mode === 'card') collectedCard += fee;
        else collectedCash += fee;
      } else if (pStatus === 'waived') {
        waivedCount++;
      } else {
        unpaidCount++;
        pendingTotal += fee;
      }
    }

    const paymentLabel =
      pStatus === 'paid'
        ? `PAID (${(apt.paymentMode || 'cash').toUpperCase()})`
        : pStatus === 'waived'
        ? 'WAIVED'
        : 'UNPAID';

    return [
      String(apt.serialNumber).padStart(2, '0'),
      apt.confirmationId,
      apt.patientName,
      apt.patientPhone,
      `${apt.doctorName}\n${apt.sessionLabel}`,
      `${formatShortDate(apt.appointmentDate)}\n${apt.appointmentTime}`,
      apt.bookingSource === 'walk-in' ? 'Walk-In' : 'Online',
      fee > 0 ? `Rs.${fee}` : '-',
      paymentLabel,
      apt.bookingStatus.toUpperCase().replace('_', ' '),
    ];
  });

  autoTable(doc, {
    startY: 44,
    head: [
      [
        'SL',
        'ID',
        'Patient Name',
        'Mobile',
        'Doctor & Session',
        'Date / Time',
        'Source',
        'Fee',
        'Payment',
        'Status',
      ],
    ],
    body: tableRows,
    theme: 'grid',
    headStyles: { fillColor: [11, 59, 102], textColor: [255, 255, 255], fontSize: 8.5 },
    styles: { fontSize: 8, cellPadding: 2.5, valign: 'middle' },
    columnStyles: {
      0: { cellWidth: 11, halign: 'center', fontStyle: 'bold' },
      1: { cellWidth: 32 },
      3: { cellWidth: 25 },
      6: { cellWidth: 17 },
      7: { cellWidth: 18, halign: 'right' },
      8: { cellWidth: 26 },
      9: { cellWidth: 22 },
    },
  });

  const totalCount = rows.length;
  const cancelledCount = rows.filter((r) => r.bookingStatus === 'cancelled').length;
  const completedCount = rows.filter((r) => r.bookingStatus === 'completed').length;
  const totalCollected = collectedCash + collectedUpi + collectedCard;
  const finalY = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY || 175;
  const summaryY = Math.min(finalY + 8, 192);

  doc.setFontSize(8.8);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(15, 34, 56);
  doc.text(
    `Patients: ${totalCount}  |  Active: ${totalCount - cancelledCount}  |  Completed: ${completedCount}  |  Cancelled: ${cancelledCount}  |  Paid: ${paidCount}  |  Unpaid: ${unpaidCount}  |  Waived: ${waivedCount}`,
    12,
    summaryY
  );
  doc.setFontSize(8.8);
  doc.setTextColor(21, 128, 61);
  doc.text(
    `Total Collected: Rs. ${totalCollected}  (Cash: Rs. ${collectedCash} | UPI: Rs. ${collectedUpi} | Card: Rs. ${collectedCard})   |   Pending Fees: Rs. ${pendingTotal}`,
    12,
    Math.min(summaryY + 6, 198)
  );

  doc.save(filename);
}

export function downloadQrPosterPdf(
  bookingUrl: string,
  qrDataUrl: string,
  clinic?: PdfClinicMeta
): void {
  const info = resolvePdfClinicInfo(clinic);
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });

  doc.setFillColor(11, 59, 102);
  doc.rect(0, 0, 210, 42, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  if (info.isLegacy) {
    doc.setFontSize(22);
    doc.text("Surokkha Doctor's Clinic", 105, 19, { align: 'center' });
    doc.setFontSize(14);
    doc.text('& Medicine Shop', 105, 27, { align: 'center' });
  } else {
    doc.setFontSize(22);
    doc.text(info.clinicName, 105, 22, { align: 'center' });
  }
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  if (info.address) {
    doc.text(info.address, 105, 35, { align: 'center' });
  }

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

  const helplineLines: string[] = [];
  if (info.appointmentPhone) helplineLines.push(`Appointment Helpline: ${info.appointmentPhone}`);
  if (info.medicinePhone) helplineLines.push(`Medicine Shop: ${info.medicinePhone}`);
  const hoursLine = [info.hours ? `Clinic Hours: ${info.hours}` : '', info.isLegacy ? 'Weekly Holiday: Sunday' : '']
    .filter(Boolean)
    .join('  |  ');

  if (helplineLines.length > 0 || hoursLine) {
    doc.setFillColor(240, 246, 252);
    doc.roundedRect(24, 220, 162, 34, 4, 4, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    doc.setTextColor(11, 59, 102);
    let y = 232;
    for (const line of helplineLines) {
      doc.text(line, 105, y, { align: 'center' });
      y += 8;
    }
    if (hoursLine) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(10);
      doc.setTextColor(51, 65, 85);
      doc.text(hoursLine, 105, Math.max(y, 242), { align: 'center' });
    }
  }

  doc.setFontSize(9);
  doc.setTextColor(100, 116, 139);
  doc.text('1. Scan QR   2. Select Doctor   3. Enter Name & Mobile   4. Get Serial Number', 105, 272, {
    align: 'center',
  });

  doc.save(`${info.shortFilePrefix}-Clinic-Booking-QR.pdf`);
}

export function downloadAppointmentsCsv(
  filename: string,
  rows: Appointment[],
  feeLookup?: Record<string, number>
): void {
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
    'Fee (INR)',
    'Payment Status',
    'Payment Mode',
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
    ...rows.map((r) => {
      const fee = typeof r.feeAmount === 'number' ? r.feeAmount : feeLookup?.[r.doctorId] ?? 0;
      const pStatus = r.paymentStatus || 'unpaid';
      return [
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
        fee,
        pStatus,
        pStatus === 'paid' ? r.paymentMode || 'cash' : '',
        r.notes || '',
      ]
        .map(escapeCsv)
        .join(',');
    }),
  ];
  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
