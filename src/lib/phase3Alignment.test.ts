import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  buildBookingDocumentPayloads,
  lookupBookingByCredentials,
} from './bookingService';
import {
  getPrivateBillingDocPath,
  getPublicClinicProfileDocPath,
  resolveClinicCollectionPaths,
} from './clinicCollectionPaths';
import {
  buildPrivateBillingRecordPayload,
  buildPublicClinicProfilePayload,
  PRIVATE_BILLING_RECORD_ALLOWED_KEYS,
  PUBLIC_CLINIC_PROFILE_ALLOWED_KEYS,
} from './clinicProfileService';
import {
  buildLockHash,
  buildLookupHash,
  buildVerifyHash,
  generateConfirmationId,
} from './crypto';
import type { Clinic } from '../types';

function extractRuleHasOnlyKeys(rules: string, fnName: string): string[] {
  const re = new RegExp(
    `function\\s+${fnName}\\([^)]*\\)\\s*\\{[\\s\\S]*?keys\\(\\)\\.hasOnly\\(\\[([\\s\\S]*?)\\]\\)`
  );
  const match = rules.match(re);
  assert.ok(match, `Could not find hasOnly allowlist for ${fnName} in firestore.rules`);
  return Array.from(match[1].matchAll(/'([^']+)'/g)).map((m) => m[1]);
}

function assertKeysInAllowlist(
  label: string,
  obj: Record<string, unknown>,
  allowlist: readonly string[]
): void {
  const allowed = new Set(allowlist);
  for (const key of Object.keys(obj)) {
    assert.ok(
      allowed.has(key),
      `${label} emitted unexpected field "${key}" not allowed by firestore.rules (${allowlist.join(', ')})`
    );
  }
}

async function run() {
  const rules = fs.readFileSync('firestore.rules', 'utf8');
  const fakeTs = { _fakeTimestamp: true };

  // 1. Public profile & private billing paths
  assert.equal(
    getPublicClinicProfileDocPath('suniti'),
    'clinics/suniti/public_profile/main'
  );
  assert.equal(
    getPrivateBillingDocPath('suniti', '2026-12'),
    'clinics/suniti/private_billing/2026-12'
  );
  assert.throws(() => getPublicClinicProfileDocPath('../evil'));
  assert.throws(() => getPrivateBillingDocPath('suniti', 'bad/id'));

  const sunitiPaths = resolveClinicCollectionPaths('suniti');
  assert.equal(sunitiPaths.publicProfile, 'clinics/suniti/public_profile');
  assert.equal(sunitiPaths.privateBilling, 'clinics/suniti/private_billing');

  // 2. Public clinic profile sanitizer strips private governance/owner/billing fields
  const fullClinicWithPrivateData: Clinic = {
    clinicId: 'suniti',
    slug: 'suniti',
    name: 'Suniti Polyclinic',
    nameBn: 'সুনীতি পলিক্লিনিক',
    status: 'active',
    isLegacyRoot: false,
    branding: { primaryColor: '#0B3B66', accentColor: '#0E4D85' },
    address: 'Example Road',
    addressBn: 'রোড',
    phone: '9876543210',
    openingHours: '9 AM - 9 PM',
    weeklyClosedDays: [0],
    notices: [],
    bookingPrefix: 'SUN',
    timezone: 'Asia/Kolkata',
    maxDoctors: 25,
    ownerUid: 'sun-owner-uid',
    ownerEmail: 'owner-private@example.com',
    managementService: {
      mode: 'NORTHFOLD_MANAGED',
      ownerAuthorized: true,
      authorizationScope: ['doctors'],
      serviceChargeAmount: 2500,
      serviceChargeCurrency: 'INR',
      billingCycle: 'monthly',
      paymentStatus: 'paid',
    },
    statsSummary: {
      activeDoctorsCount: 4,
      totalBookings: 120,
      upcomingBookings: 12,
      cancelledBookings: 3,
    },
  };

  const publicProfile = buildPublicClinicProfilePayload(fullClinicWithPrivateData, fakeTs);
  assert.deepEqual(
    [...PUBLIC_CLINIC_PROFILE_ALLOWED_KEYS].sort(),
    extractRuleHasOnlyKeys(rules, 'isValidPublicClinicProfile').sort(),
    'PUBLIC_CLINIC_PROFILE_ALLOWED_KEYS must stay 1:1 synced with firestore.rules'
  );
  assertKeysInAllowlist(
    'publicProfile',
    publicProfile,
    extractRuleHasOnlyKeys(rules, 'isValidPublicClinicProfile')
  );
  for (const privateField of [
    'ownerUid',
    'ownerEmail',
    'managementService',
    'statsSummary',
    'maxDoctors',
    'isLegacyRoot',
  ]) {
    assert.equal(
      privateField in publicProfile,
      false,
      `public_profile MUST NEVER expose private field "${privateField}"`
    );
  }

  // 3. Private billing record builder enforces schema & blocks authorization flags
  assert.deepEqual(
    [...PRIVATE_BILLING_RECORD_ALLOWED_KEYS].sort(),
    extractRuleHasOnlyKeys(rules, 'isValidPrivateBillingRecord').sort(),
    'PRIVATE_BILLING_RECORD_ALLOWED_KEYS must stay 1:1 synced with firestore.rules'
  );
  const billingPayload = buildPrivateBillingRecordPayload(
    'suniti',
    {
      recordId: '2026-12',
      serviceChargeAmount: 2500,
      serviceChargeCurrency: 'INR',
      billingCycle: 'monthly',
      paymentStatus: 'pending',
      lastPaymentDate: '2026-12-01',
      billingNote: 'December cycle',
    },
    fakeTs
  );
  assertKeysInAllowlist(
    'privateBilling',
    billingPayload,
    extractRuleHasOnlyKeys(rules, 'isValidPrivateBillingRecord')
  );
  assert.throws(() =>
    buildPrivateBillingRecordPayload('suniti', {
      recordId: '2026-12',
      serviceChargeAmount: 2500,
      serviceChargeCurrency: 'INR',
      billingCycle: 'monthly',
      paymentStatus: 'pending',
      ownerAuthorized: true,
    })
  );
  assert.throws(() =>
    buildPrivateBillingRecordPayload('suniti', {
      recordId: '2026-12',
      serviceChargeAmount: -10,
      serviceChargeCurrency: 'INR',
      billingCycle: 'monthly',
      paymentStatus: 'pending',
    })
  );

  // 4. Legacy Suraksha 5-document booking payloads stay EXACT (no extra clinicId keys!)
  const srkConf = generateConfirmationId('2026-12-28');
  assert.match(srkConf, /^SRK-261228-[A-Z0-9]{6}$/);
  const srkLookup = await buildLookupHash(srkConf, '9876543210');
  const srkVerify = await buildVerifyHash('a'.repeat(32));
  const srkLock = await buildLockHash('doc-1', 'sess-1', '2026-12-28', '9876543210');

  const legacyBuilt = buildBookingDocumentPayloads({
    appointmentId: 'apt_legacy_1',
    confirmationId: srkConf,
    patientName: 'Test Patient',
    patientPhone: '9876543210',
    doctor: { doctorId: 'doc-1', name: 'Dr. One', specialty: 'Medicine' },
    schedule: { sessionId: 'sess-1', label: 'Morning', displayTime: '9 AM - 12 PM' },
    selectedDate: '2026-12-28',
    slotId: 'doc-1__sess-1__2026-12-28',
    activeCapacity: 20,
    existingSlotExists: false,
    nextBooked: 1,
    nextSerial: 1,
    patientsAheadAtBooking: 0,
    bookingSource: 'online',
    lookupHash: srkLookup,
    verifyHash: srkVerify,
    lockHash: srkLock,
    timestamp: fakeTs,
  });
  assert.equal(legacyBuilt.paths.isLegacyRoot, true);
  assert.equal(legacyBuilt.paths.appointments, 'appointments');
  assert.equal(legacyBuilt.paths.bookingLookups, 'booking_lookups');
  assert.equal(legacyBuilt.paths.bookingVerifications, 'booking_verifications');
  assert.equal(legacyBuilt.paths.bookingLocks, 'booking_locks');

  assertKeysInAllowlist('legacy.dailySlot', legacyBuilt.slotPayload, extractRuleHasOnlyKeys(rules, 'isValidDailySlot'));
  assertKeysInAllowlist('legacy.appointment', legacyBuilt.appointmentPayload, extractRuleHasOnlyKeys(rules, 'isValidAppointment'));
  assertKeysInAllowlist('legacy.lookup', legacyBuilt.lookupPayload, extractRuleHasOnlyKeys(rules, 'isValidBookingLookup'));
  assertKeysInAllowlist('legacy.verification', legacyBuilt.verificationPayload, extractRuleHasOnlyKeys(rules, 'isValidBookingVerification'));
  assertKeysInAllowlist('legacy.lock', legacyBuilt.lockPayload, extractRuleHasOnlyKeys(rules, 'isValidBookingLock'));
  assert.equal('clinicId' in legacyBuilt.appointmentPayload, false);
  assert.equal('clinicId' in legacyBuilt.lockPayload, false);
  assert.equal('patientName' in legacyBuilt.verificationPayload, false);
  assert.equal('patientPhone' in legacyBuilt.verificationPayload, false);

  // 5. Tenant (Suniti) 5-document booking payloads strictly match tenant validators & cross-links
  const sunConf = generateConfirmationId('2026-12-28', 'SUN');
  assert.match(sunConf, /^SUN-261228-[A-Z0-9]{6}$/);
  const sunLookup = await buildLookupHash(sunConf, '9876543210', 'suniti');
  const sunVerify = await buildVerifyHash('a'.repeat(32), 'suniti');
  const sunLock = await buildLockHash('doc-1', 'sess-1', '2026-12-28', '9876543210', 'suniti');

  // Tenant hashes MUST differ from legacy Suraksha hashes for the same inputs
  assert.notEqual(sunVerify, srkVerify);
  assert.notEqual(sunLock, srkLock);

  const sunBuilt = buildBookingDocumentPayloads({
    clinic: { clinicId: 'suniti', slug: 'suniti', isLegacyRoot: false, bookingPrefix: 'SUN' },
    appointmentId: 'apt_sun_1',
    confirmationId: sunConf,
    patientName: 'Ananya Sen',
    patientPhone: '9876543210',
    doctor: { doctorId: 'doc-1', name: 'Dr. Suniti', specialty: 'Medicine' },
    schedule: { sessionId: 'sess-1', label: 'Morning', displayTime: '9 AM - 12 PM' },
    selectedDate: '2026-12-28',
    slotId: 'doc-1__sess-1__2026-12-28',
    activeCapacity: 20,
    existingSlotExists: false,
    nextBooked: 1,
    nextSerial: 1,
    patientsAheadAtBooking: 0,
    bookingSource: 'online',
    lookupHash: sunLookup,
    verifyHash: sunVerify,
    lockHash: sunLock,
    timestamp: fakeTs,
  });
  assert.equal(sunBuilt.paths.isLegacyRoot, false);
  assert.equal(sunBuilt.paths.dailySlots, 'clinics/suniti/daily_slots');
  assert.equal(sunBuilt.paths.appointments, 'clinics/suniti/appointments');
  assert.equal(sunBuilt.paths.bookingLookups, 'clinics/suniti/booking_lookups');
  assert.equal(sunBuilt.paths.bookingVerifications, 'clinics/suniti/booking_verifications');
  assert.equal(sunBuilt.paths.bookingLocks, 'clinics/suniti/booking_locks');

  assertKeysInAllowlist('tenant.dailySlot', sunBuilt.slotPayload, extractRuleHasOnlyKeys(rules, 'isValidTenantDailySlot'));
  assertKeysInAllowlist('tenant.appointment', sunBuilt.appointmentPayload, extractRuleHasOnlyKeys(rules, 'isValidTenantAppointment'));
  assertKeysInAllowlist('tenant.lookup', sunBuilt.lookupPayload, extractRuleHasOnlyKeys(rules, 'isValidTenantBookingLookup'));
  assertKeysInAllowlist('tenant.verification', sunBuilt.verificationPayload, extractRuleHasOnlyKeys(rules, 'isValidTenantBookingVerification'));
  assertKeysInAllowlist('tenant.lock', sunBuilt.lockPayload, extractRuleHasOnlyKeys(rules, 'isValidTenantBookingLock'));

  // All 5 docs bound to same clinicId
  for (const docPayload of [
    sunBuilt.slotPayload,
    sunBuilt.appointmentPayload,
    sunBuilt.lookupPayload,
    sunBuilt.verificationPayload,
    sunBuilt.lockPayload,
  ]) {
    assert.equal(docPayload.clinicId, 'suniti');
  }
  // All 4 booking/receipt/lock docs bound to same appointmentId, confirmationId, serialNumber
  for (const docPayload of [
    sunBuilt.appointmentPayload,
    sunBuilt.lookupPayload,
    sunBuilt.verificationPayload,
    sunBuilt.lockPayload,
  ]) {
    assert.equal(docPayload.appointmentId, 'apt_sun_1');
    assert.equal(docPayload.confirmationId, sunConf);
    assert.equal(docPayload.serialNumber, 1);
  }
  assert.equal(sunBuilt.slotPayload.lastSerial, 1);
  assert.equal('patientName' in sunBuilt.verificationPayload, false);
  assert.equal('patientPhone' in sunBuilt.verificationPayload, false);
  assert.equal('patientName' in sunBuilt.lockPayload, false);
  assert.equal('patientPhone' in sunBuilt.lockPayload, false);

  // 6. lookupBookingByCredentials enforces tenant bookingPrefix before hitting Firestore
  await assert.rejects(
    () =>
      lookupBookingByCredentials(srkConf, '9876543210', {
        clinicId: 'suniti',
        slug: 'suniti',
        isLegacyRoot: false,
        bookingPrefix: 'SUN',
      }),
    /SUN-261228-ABC123/
  );

  console.log('ALL PHASE 3 ALIGNMENT TESTS PASSED');
  process.exit(0);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
