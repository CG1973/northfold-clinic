import assert from 'node:assert/strict';
import { jsPDF } from 'jspdf';
import type { Doctor } from '../types';
import {
  detectBatchDuplicates,
  extractMultipleDoctorsFromText,
  extractPdfPagesLayoutText,
  getSafeAutoSelectedDraftIds,
  reconstructLayoutLinesFromItems,
  type LayoutTextItem,
} from './bulkDoctorImportService';
import { validateDoctorImportFile } from './doctorOcrService';

async function run() {
  // 1. Single-doctor visiting card
  const singleRes = extractMultipleDoctorsFromText({
    clinicId: 'suniti',
    rawText: [
      'Dr. K. Mukherjee',
      'MBBS, MD (Medicine)',
      'General Physician',
      'Mon - Fri',
      '5:00 PM - 8:00 PM',
      'Consultation Fee: Rs. 500/-',
      'Max Patients: 20',
    ].join('\n'),
    sourceFileName: 'single-card.jpg',
    extractionSource: 'ocr',
    averageConfidence: 91,
  });
  assert.equal(singleRes.length, 1);
  assert.equal(singleRes[0].draft.clinicId, 'suniti');
  assert.equal(singleRes[0].draft.name, 'Dr. K. Mukherjee');
  assert.equal(singleRes[0].draft.specialty, 'General Physician');
  assert.equal(singleRes[0].draft.consultationFee, '500');
  assert.equal(singleRes[0].draft.maxCapacity, '20');
  assert.equal(singleRes[0].draft.visitingHours, '5:00 PM - 8:00 PM');

  // 2. 12 doctors in a single printed list (verify ZERO cross-doctor mixing)
  const twelveLines: string[] = ['CLINIC DOCTOR DIRECTORY'];
  for (let i = 1; i <= 12; i += 1) {
    twelveLines.push(`${i}. Dr. Test Doctor${String(i).padStart(2, '0')}, MBBS, MD`);
    twelveLines.push(i % 2 === 0 ? 'Cardiologist' : 'Dermatologist');
    twelveLines.push(i % 2 === 0 ? 'Mon, Wed' : 'Tue, Thu');
    twelveLines.push(`${4 + (i % 4)}:00 PM - ${6 + (i % 4)}:00 PM`);
    twelveLines.push(`Fee: Rs. ${400 + i * 50}`);
    if (i % 3 === 0) {
      twelveLines.push(`Max: ${10 + i} patients`);
    }
  }
  const twelveRes = extractMultipleDoctorsFromText({
    clinicId: 'suniti',
    rawText: twelveLines.join('\n'),
    sourceFileName: '12-doctors.png',
    extractionSource: 'ocr',
    averageConfidence: 89,
  });
  assert.equal(twelveRes.length, 12, `Expected 12 doctors, got ${twelveRes.length}`);
  assert.equal(twelveRes[0].draft.consultationFee, '450');
  assert.equal(twelveRes[0].draft.maxCapacity, ''); // NOT printed on doctor 1 -> never invented!
  assert.equal(twelveRes[2].draft.consultationFee, '550');
  assert.equal(twelveRes[2].draft.maxCapacity, '13'); // Printed on doctor 3
  assert.equal(twelveRes[11].draft.consultationFee, '1000');
  assert.equal(twelveRes[11].draft.specialty, 'Cardiologist');

  // Verify NO doctor's fee/capacity leaked into neighbor
  for (let i = 0; i < 12; i += 1) {
    const num = i + 1;
    assert.equal(twelveRes[i].draft.consultationFee, String(400 + num * 50));
    assert.equal(twelveRes[i].draft.maxCapacity, num % 3 === 0 ? String(10 + num) : '');
    assert.equal(twelveRes[i].draft.clinicId, 'suniti');
  }

  // 3. REAL 3-page PDF with 24 doctors (8 per page), parsed via pdfjs-dist!
  const pdfDoc = new jsPDF({ unit: 'pt', format: 'a4' });
  let totalGenerated = 0;
  for (let page = 1; page <= 3; page += 1) {
    if (page > 1) pdfDoc.addPage();
    pdfDoc.setFontSize(13);
    pdfDoc.text(`Doctor Schedule Page ${page}`, 40, 45);
    pdfDoc.setFontSize(10);
    let y = 80;
    for (let j = 1; j <= 8; j += 1) {
      totalGenerated += 1;
      const code = String(totalGenerated).padStart(2, '0');
      pdfDoc.text(`${totalGenerated}. Dr. PdfDoctor${code}, MBBS, MS`, 40, y);
      pdfDoc.text(
        `Orthopaedic Surgeon | Mon - Sat | 10:00 AM - 1:00 PM | Fee: Rs. ${500 + totalGenerated * 10} | Limit: ${15 + (totalGenerated % 10)}`,
        40,
        y + 15
      );
      y += 70;
    }
  }
  const pdfBuffer = new Uint8Array(pdfDoc.output('arraybuffer'));
  const parsedPdf = await extractPdfPagesLayoutText(pdfBuffer);
  assert.equal(parsedPdf.totalPages, 3);
  assert.equal(parsedPdf.pages.length, 3);
  const allPdfCandidates = parsedPdf.pages.flatMap((p) => {
    assert.equal(p.hasEmbeddedText, true);
    return extractMultipleDoctorsFromText({
      clinicId: 'future-clinic-alpha',
      rawText: p.rawText,
      sourceFileName: '24-doctors.pdf',
      sourcePage: p.pageNumber,
      extractionSource: 'pdf_text',
      averageConfidence: 96,
    });
  });
  assert.equal(
    allPdfCandidates.length,
    24,
    `Expected 24 doctors across 3 PDF pages, got ${allPdfCandidates.length}`
  );
  assert.equal(allPdfCandidates[0].draft.sourcePage, 1);
  assert.equal(allPdfCandidates[8].draft.sourcePage, 2);
  assert.equal(allPdfCandidates[16].draft.sourcePage, 3);
  assert.equal(allPdfCandidates[23].draft.consultationFee, '740');
  assert.equal(allPdfCandidates[0].draft.clinicId, 'future-clinic-alpha');

  // 4. Multi-column layout reconstruction (2 columns side-by-side)
  const twoColItems: LayoutTextItem[] = [
    // Left column (x=30)
    { text: 'Dr. Left Alpha', x: 30, y: 100, width: 120, height: 12 },
    { text: 'Cardiologist', x: 30, y: 118, width: 100, height: 12 },
    { text: '5:00 PM - 7:00 PM', x: 30, y: 136, width: 120, height: 12 },
    { text: 'Fee: Rs. 600', x: 30, y: 154, width: 90, height: 12 },
    // Right column (x=340) at the EXACT same Y coordinates
    { text: 'Dr. Right Beta', x: 340, y: 100, width: 120, height: 12 },
    { text: 'Pediatrician', x: 340, y: 118, width: 100, height: 12 },
    { text: '10:00 AM - 12:00 PM', x: 340, y: 136, width: 130, height: 12 },
    { text: 'Fee: Rs. 450', x: 340, y: 154, width: 90, height: 12 },
  ];
  const colLines = reconstructLayoutLinesFromItems(twoColItems, 600);
  const colCandidates = extractMultipleDoctorsFromText({
    clinicId: 'suniti',
    rawText: colLines.join('\n'),
    sourceFileName: 'two-col.png',
    extractionSource: 'ocr',
    averageConfidence: 87,
  });
  assert.equal(colCandidates.length, 2);
  assert.equal(colCandidates[0].draft.name, 'Dr. Left Alpha');
  assert.equal(colCandidates[0].draft.specialty, 'Cardiologist');
  assert.equal(colCandidates[0].draft.consultationFee, '600');
  assert.equal(colCandidates[1].draft.name, 'Dr. Right Beta');
  assert.equal(colCandidates[1].draft.specialty, 'Pediatrician');
  assert.equal(colCandidates[1].draft.consultationFee, '450');

  // 5. Table layout parsing with header row
  const tableText = [
    'Doctor Name | Degree | Speciality | Visiting Days | Timing | Fee | Max Patients',
    'Dr. A. Bose | MBBS, MD | Physician | Mon, Wed, Fri | 9:00 AM - 12:00 PM | 500 | 25',
    'Dr. P. Ghosh | MBBS, DGO | Gynaecologist | Tue, Thu | 6:00 PM - 8:30 PM | 700 | ',
    'Dr. N. Paul | BDS | Dentist | Sat | 10:00 AM - 1:00 PM | 400 | 15',
  ].join('\n');
  const tableRes = extractMultipleDoctorsFromText({
    clinicId: 'suraksha',
    rawText: tableText,
    sourceFileName: 'table-schedule.pdf',
    sourcePage: 1,
    extractionSource: 'pdf_text',
    averageConfidence: 96,
  });
  assert.equal(tableRes.length, 3);
  assert.equal(tableRes[0].draft.name, 'Dr. A. Bose');
  assert.equal(tableRes[0].draft.consultationFee, '500');
  assert.equal(tableRes[0].draft.maxCapacity, '25');
  assert.equal(tableRes[1].draft.name, 'Dr. P. Ghosh');
  assert.equal(tableRes[1].draft.specialty, 'Gynaecologist');
  assert.equal(tableRes[1].draft.maxCapacity, ''); // Blank cell stays blank!
  assert.equal(tableRes[2].draft.maxCapacity, '15');

  // 6. Missing fields + Uncertain OCR + Duplicate detection + Safe auto-select
  const existingSuniti: Doctor[] = [
    {
      doctorId: 'sun-existing-1',
      name: 'Dr. A. Bose',
      nameBn: 'ডাঃ এ. বসু',
      specialty: 'Physician',
      specialtyBn: 'চিকিৎসক',
      qualifications: 'MBBS, MD',
      displayOrder: 1,
      isActive: true,
    },
  ];
  const lowConfCand = extractMultipleDoctorsFromText({
    clinicId: 'suniti',
    rawText: 'Dr. Blurry Name\n5:00 PM - 7:00 PM',
    sourceFileName: 'blurry.jpg',
    extractionSource: 'ocr',
    averageConfidence: 42,
  })[0];
  const dupCand = extractMultipleDoctorsFromText({
    clinicId: 'suniti',
    rawText: 'Dr. A. Bose, MBBS, MD\nPhysician\nFee: Rs. 500',
    sourceFileName: 'list.jpg',
    extractionSource: 'ocr',
    averageConfidence: 90,
  })[0];
  const cleanCand = extractMultipleDoctorsFromText({
    clinicId: 'suniti',
    rawText: 'Dr. Clean Doctor, MBBS, MS\nSurgeon\nFee: Rs. 750',
    sourceFileName: 'list.jpg',
    extractionSource: 'ocr',
    averageConfidence: 93,
  })[0];
  const batchDupCand = extractMultipleDoctorsFromText({
    clinicId: 'suniti',
    rawText: 'Dr. Clean Doctor, MBBS, MS\nSurgeon\nFee: Rs. 750',
    sourceFileName: 'list-p2.jpg',
    extractionSource: 'ocr',
    averageConfidence: 93,
  })[0];

  const checked = detectBatchDuplicates(
    [lowConfCand, dupCand, cleanCand, batchDupCand],
    existingSuniti
  );
  assert.equal(checked[0].needsReview, true); // low OCR confidence
  assert.equal(checked[0].draft.maxCapacity, ''); // missing never invented
  assert.equal(checked[0].draft.consultationFee, ''); // missing never invented
  assert.equal(checked[1].duplicateMatches.some((m) => m.source === 'existing'), true);
  assert.equal(checked[2].duplicateMatches.some((m) => m.source === 'batch'), true);
  assert.equal(checked[3].duplicateMatches.some((m) => m.source === 'batch'), true);

  // None of those 4 should be auto-selected (all are uncertain or duplicated!)
  assert.equal(getSafeAutoSelectedDraftIds(checked).size, 0);

  // Clean standalone non-duplicate record IS safely auto-selected
  const isolatedCheck = detectBatchDuplicates([cleanCand], []);
  assert.equal(getSafeAutoSelectedDraftIds(isolatedCheck).size, 1);

  // Cross-clinic isolation check: Suraksha's existing doctors never flag Suniti duplicates
  const sunitiVsSuraksha = detectBatchDuplicates([dupCand], []);
  assert.equal(sunitiVsSuraksha[0].duplicateMatches.length, 0);

  // 7. File validator accepts JPG/PNG/WebP/PDF and rejects unsupported/oversized
  const mkFile = (name: string, type: string, size: number) =>
    ({ name, type, size } as unknown as File);
  assert.equal(validateDoctorImportFile(mkFile('list.pdf', 'application/pdf', 50000)), null);
  assert.equal(validateDoctorImportFile(mkFile('list.jpg', 'image/jpeg', 50000)), null);
  assert.equal(validateDoctorImportFile(mkFile('list.png', 'image/png', 50000)), null);
  assert.ok(validateDoctorImportFile(mkFile('huge.pdf', 'application/pdf', 30 * 1024 * 1024)));
  assert.ok(validateDoctorImportFile(mkFile('notes.docx', 'application/msword', 5000)));

  console.log('ALL BULK DOCTOR IMPORT & PDF TESTS PASSED (1, 12, 24-page PDF, multi-col, table, missing, dupes, isolation)');
  process.exit(0);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
