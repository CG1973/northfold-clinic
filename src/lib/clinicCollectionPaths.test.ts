import assert from 'node:assert/strict';
import {
  getClinicAdminDocPath,
  getClinicDocPath,
  getMasterAdminDocPath,
  resolveClinicCollectionPaths,
} from './clinicCollectionPaths';
import { getLegacyRootClinic, resolveClinicSyncBySlug } from './clinicConfig';
import {
  buildLockHash,
  buildLookupHash,
  buildVerifyHash,
  generateConfirmationId,
  normalizeBookingPrefix,
  sha256Hex,
} from './crypto';

async function run() {
  // 1. Default / null / undefined / legacy Suraksha -> exact root collections
  for (const input of [undefined, null, 'suraksha', getLegacyRootClinic()]) {
    const p = resolveClinicCollectionPaths(input);
    assert.equal(p.clinicId, 'suraksha');
    assert.equal(p.isLegacyRoot, true);
    assert.equal(p.doctors, 'doctors');
    assert.equal(p.schedules, 'schedules');
    assert.equal(p.dailySlots, 'daily_slots');
    assert.equal(p.appointments, 'appointments');
    assert.equal(p.bookingLookups, 'booking_lookups');
    assert.equal(p.bookingVerifications, 'booking_verifications');
    assert.equal(p.bookingLocks, 'booking_locks');
    assert.equal(p.bookingCounters, 'booking_counters');
    assert.equal(p.holidays, 'holidays');
    assert.equal(p.settings, 'clinic_settings');
    assert.equal(p.settingsDocId, 'main');
    assert.equal(p.auditLogs, 'audit_logs');
  }

  // 2. Suniti (string and Clinic object) -> strictly isolated subcollections under clinics/suniti/*
  const sunitiClinic = resolveClinicSyncBySlug('suniti');
  assert.ok(sunitiClinic);
  for (const input of ['suniti', ' SUNITI ', sunitiClinic]) {
    const p = resolveClinicCollectionPaths(input);
    assert.equal(p.clinicId, 'suniti');
    assert.equal(p.isLegacyRoot, false);
    assert.equal(p.doctors, 'clinics/suniti/doctors');
    assert.equal(p.schedules, 'clinics/suniti/schedules');
    assert.equal(p.dailySlots, 'clinics/suniti/daily_slots');
    assert.equal(p.appointments, 'clinics/suniti/appointments');
    assert.equal(p.bookingLookups, 'clinics/suniti/booking_lookups');
    assert.equal(p.bookingVerifications, 'clinics/suniti/booking_verifications');
    assert.equal(p.bookingLocks, 'clinics/suniti/booking_locks');
    assert.equal(p.bookingCounters, 'clinics/suniti/booking_counters');
    assert.equal(p.holidays, 'clinics/suniti/holidays');
    assert.equal(p.settings, 'clinics/suniti/settings');
    assert.equal(p.settingsDocId, 'main');
    assert.equal(p.auditLogs, 'clinics/suniti/audit_logs');
    assert.equal(
      p.serviceAuthorizationHistory,
      'clinics/suniti/service_authorization_history'
    );
  }

  // 3. Reject malformed IDs and masquerading suraksha objects
  assert.throws(() => resolveClinicCollectionPaths(''));
  assert.throws(() => resolveClinicCollectionPaths('../suraksha'));
  assert.throws(() => resolveClinicCollectionPaths('suniti/doctors'));
  assert.throws(() =>
    resolveClinicCollectionPaths({ clinicId: 'suraksha', slug: 'suraksha', isLegacyRoot: false })
  );
  assert.equal(getClinicDocPath('Suniti'), 'clinics/suniti');
  assert.equal(getMasterAdminDocPath('uid_123'), 'master_admins/uid_123');
  assert.equal(getClinicAdminDocPath('uid_456'), 'clinic_admins/uid_456');
  assert.throws(() => getMasterAdminDocPath('uid/bad'));
  assert.throws(() => getClinicDocPath('bad/id'));

  // 4. Confirmation ID & hash helpers preserve legacy Suraksha outputs byte-for-byte
  const legacyId = generateConfirmationId('2026-12-30');
  const explicitSrkId = generateConfirmationId('2026-12-30', 'SRK');
  const sunitiId = generateConfirmationId('2026-12-30', 'SUN');
  assert.match(legacyId, /^SRK-261230-[A-Z0-9]{6}$/);
  assert.match(explicitSrkId, /^SRK-261230-[A-Z0-9]{6}$/);
  assert.match(sunitiId, /^SUN-261230-[A-Z0-9]{6}$/);
  assert.equal(normalizeBookingPrefix(undefined), 'SRK');
  assert.equal(normalizeBookingPrefix('sun'), 'SUN');
  assert.throws(() => normalizeBookingPrefix('S'));
  assert.throws(() => normalizeBookingPrefix('SRK-1'));

  const expectedLegacyLookup = await sha256Hex('SRK-261230-ABCDEF:9876543210');
  assert.equal(await buildLookupHash('SRK-261230-ABCDEF', '9876543210'), expectedLegacyLookup);
  assert.equal(
    await buildLookupHash('SRK-261230-ABCDEF', '9876543210', 'suraksha'),
    expectedLegacyLookup
  );
  const sunitiLookup = await buildLookupHash('SRK-261230-ABCDEF', '9876543210', 'suniti');
  assert.notEqual(sunitiLookup, expectedLegacyLookup);

  const expectedLegacyLock = await sha256Hex('lock:doc-1:sess-1:2026-12-30:9876543210');
  assert.equal(
    await buildLockHash('doc-1', 'sess-1', '2026-12-30', '9876543210'),
    expectedLegacyLock
  );
  assert.equal(
    await buildLockHash('doc-1', 'sess-1', '2026-12-30', '9876543210', 'suraksha'),
    expectedLegacyLock
  );
  const sunitiLock = await buildLockHash('doc-1', 'sess-1', '2026-12-30', '9876543210', 'suniti');
  assert.notEqual(sunitiLock, expectedLegacyLock);

  const expectedLegacyVerify = await sha256Hex('verify:abcdef1234567890');
  assert.equal(await buildVerifyHash('ABCDEF1234567890'), expectedLegacyVerify);
  assert.equal(await buildVerifyHash('ABCDEF1234567890', 'suraksha'), expectedLegacyVerify);
  assert.notEqual(await buildVerifyHash('ABCDEF1234567890', 'suniti'), expectedLegacyVerify);

  await assert.rejects(buildLookupHash('SUN-261230-ABCDEF', '9876543210', '../bad'));

  console.log('ALL CLINIC COLLECTION PATH & HASH ISOLATION TESTS PASSED');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
