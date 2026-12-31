import assert from 'node:assert/strict';
import type { Doctor } from '../types';
import {
  findPotentialDuplicateDoctors,
  parseDoctorOcrText,
  validateDoctorPhotoFile,
} from './doctorOcrService';

function run() {
  // 1. Complete synthetic OCR sample (pure parser test, never stored in app)
  const fullSample = [
    'Dr. Ananya Sen, MBBS, MD (Medicine)',
    'Cardiologist',
    'Mon - Fri',
    '5:00 PM - 8:30 PM',
    'Special camp: 15 Jan 2027',
    'Consultation Fee: Rs. 600/-',
    'Former Resident, Medical College',
  ].join('\n');

  const fullResult = parseDoctorOcrText('suniti', fullSample, 'card.jpg', 88);
  assert.equal(fullResult.draft.clinicId, 'suniti');
  assert.equal(fullResult.draft.name, 'Dr. Ananya Sen');
  assert.ok(fullResult.draft.qualifications.includes('MBBS'));
  assert.ok(fullResult.draft.qualifications.includes('MD'));
  assert.equal(fullResult.draft.specialty, 'Cardiologist');
  assert.deepEqual(fullResult.draft.weekdays, [1, 2, 3, 4, 5]);
  assert.ok(fullResult.draft.visitingDates.some((d) => d.includes('15 Jan 2027')));
  assert.deepEqual(fullResult.draft.chamberTimings, ['5:00 PM - 8:30 PM']);
  assert.equal(fullResult.draft.consultationFee, '600');
  assert.ok(fullResult.draft.additionalInfo.includes('Former Resident'));
  assert.equal(fullResult.fieldMeta.name.confidence, 'high');
  assert.equal(fullResult.fieldMeta.consultationFee.confidence, 'high');

  // 2. Sparse sample: missing fields MUST remain empty & 'missing' (never fabricated!)
  const sparseResult = parseDoctorOcrText('suniti', 'Dr. R. Das', 'blurry.png', 48);
  assert.equal(sparseResult.draft.clinicId, 'suniti');
  assert.equal(sparseResult.draft.name, 'Dr. R. Das');
  assert.equal(sparseResult.draft.qualifications, '');
  assert.equal(sparseResult.draft.specialty, '');
  assert.deepEqual(sparseResult.draft.weekdays, []);
  assert.deepEqual(sparseResult.draft.visitingDates, []);
  assert.deepEqual(sparseResult.draft.chamberTimings, []);
  assert.equal(sparseResult.draft.consultationFee, '');
  assert.equal(sparseResult.fieldMeta.name.confidence, 'low');
  assert.equal(sparseResult.fieldMeta.qualifications.confidence, 'missing');
  assert.equal(sparseResult.fieldMeta.specialty.confidence, 'missing');
  assert.equal(sparseResult.fieldMeta.weekdays.confidence, 'missing');
  assert.equal(sparseResult.fieldMeta.visitingDates.confidence, 'missing');
  assert.equal(sparseResult.fieldMeta.chamberTimings.confidence, 'missing');
  assert.equal(sparseResult.fieldMeta.consultationFee.confidence, 'missing');

  // 3. "Daily except Sunday" weekday expansion
  const dailyResult = parseDoctorOcrText(
    'suraksha',
    'Dr. S. Roy\nDaily except Sunday\n10:00 AM - 1:00 PM',
    'schedule.png',
    72
  );
  assert.deepEqual(dailyResult.draft.weekdays, [1, 2, 3, 4, 5, 6]);
  assert.equal(dailyResult.fieldMeta.name.confidence, 'medium');

  // 4. Duplicate warning scoped strictly to the passed clinic doctor list
  const sunitiDoctors: Doctor[] = [];
  const otherClinicDoctors: Doctor[] = [
    {
      doctorId: 'doc-1',
      name: 'Dr. Ananya Sen',
      nameBn: 'ডাঃ অনন্যা সেন',
      specialty: 'Cardiologist',
      specialtyBn: 'হৃদরোগ বিশেষজ্ঞ',
      qualifications: 'MBBS, MD',
      displayOrder: 1,
      isActive: true,
    },
  ];
  assert.equal(findPotentialDuplicateDoctors('Dr. Ananya Sen', sunitiDoctors).length, 0);
  const dupMatches = findPotentialDuplicateDoctors('Ananya Sen', otherClinicDoctors);
  assert.equal(dupMatches.length, 1);
  assert.equal(dupMatches[0].doctorId, 'doc-1');

  // 5. File validation checks
  const makeMockFile = (name: string, type: string, size: number) =>
    ({ name, type, size } as unknown as File);

  assert.equal(validateDoctorPhotoFile(makeMockFile('card.jpg', 'image/jpeg', 1024)), null);
  assert.equal(validateDoctorPhotoFile(makeMockFile('scan.webp', 'image/webp', 2048)), null);
  assert.ok(validateDoctorPhotoFile(makeMockFile('doc.pdf', 'application/pdf', 1024)));
  assert.ok(validateDoctorPhotoFile(makeMockFile('empty.png', 'image/png', 0)));
  assert.ok(
    validateDoctorPhotoFile(makeMockFile('huge.png', 'image/png', 11 * 1024 * 1024))
  );

  console.log('ALL DOCTOR OCR SERVICE TESTS PASSED');
}

run();
