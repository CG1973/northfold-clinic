import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  buildClinicGovernanceUpdatePayload,
  buildClinicOwnerAdminPayload,
  buildInitialClinicBootstrapPayload,
  buildMasterBillingEventPayload,
  buildNewClinicDocPayload,
  buildPlatformAuditLogPayload,
  suggestBookingPrefix,
  suggestClinicSlug,
} from './masterClinicService';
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
      `${label} emitted unexpected field "${key}" not allowed by firestore.rules`
    );
  }
}

async function run() {
  const rules = fs.readFileSync('firestore.rules', 'utf8');
  const fakeTs = { _fakeTimestamp: true };
  const actor = { uid: 'master-uid-1234', email: 'master@example.com' };

  // 1. Slug & prefix suggestion helpers
  assert.equal(suggestClinicSlug('Seva Polyclinic & Diagnostics!'), 'seva-polyclinic-diagnostics');
  assert.equal(suggestBookingPrefix('Seva Polyclinic'), 'SEV');

  // 2. Create clinic payload (SELF_MANAGED) strictly matches isValidClinicDoc + isValidManagementService
  const selfCreated = buildNewClinicDocPayload(
    {
      clinicId: 'seva-care',
      name: 'Seva Care Clinic',
      nameBn: 'সেবা কেয়ার ক্লিনিক',
      bookingPrefix: 'SEV',
      status: 'setup_pending',
      phone: '9876543210',
      address: 'Main Road',
      managementMode: 'SELF_MANAGED',
      serviceChargeAmount: 5000, // MUST be clamped to 0 for SELF_MANAGED!
      billingCycle: 'monthly',
      paymentStatus: 'pending',
    },
    fakeTs
  );
  assertKeysInAllowlist('clinic.create.self', selfCreated.payload, extractRuleHasOnlyKeys(rules, 'isValidClinicDoc'));
  assertKeysInAllowlist(
    'clinic.create.self.svc',
    selfCreated.payload.managementService as Record<string, unknown>,
    extractRuleHasOnlyKeys(rules, 'isValidManagementService')
  );
  assert.equal(selfCreated.payload.isLegacyRoot, false);
  assert.equal(selfCreated.managementService.ownerAuthorized, false);
  assert.deepEqual(selfCreated.managementService.authorizationScope, []);
  assert.equal(selfCreated.managementService.serviceChargeAmount, 0);
  assert.equal(selfCreated.managementService.paymentStatus, 'not_applicable');

  // 3. Create clinic payload (NORTHFOLD_MANAGED) NEVER pre-authorizes operational access
  const nfCreated = buildNewClinicDocPayload(
    {
      clinicId: 'ananda-clinic',
      name: 'Ananda Clinic',
      bookingPrefix: 'ANA',
      status: 'active',
      ownerUid: 'owner-uid-9999',
      ownerEmail: 'owner@ananda.example',
      managementMode: 'NORTHFOLD_MANAGED',
      serviceChargeAmount: 2500,
      billingCycle: 'monthly',
      paymentStatus: 'pending',
    },
    fakeTs
  );
  assertKeysInAllowlist('clinic.create.nf', nfCreated.payload, extractRuleHasOnlyKeys(rules, 'isValidClinicDoc'));
  assert.equal(nfCreated.managementService.ownerAuthorized, false);
  assert.deepEqual(nfCreated.managementService.authorizationScope, []);
  assert.equal(nfCreated.managementService.serviceChargeAmount, 2500);
  assert.equal(nfCreated.managementService.billingCycle, 'monthly');
  assert.equal(nfCreated.managementService.paymentStatus, 'pending');

  // Reserved Suraksha slug MUST be rejected
  assert.throws(() =>
    buildNewClinicDocPayload({
      clinicId: 'suraksha',
      name: 'Fake Suraksha',
      bookingPrefix: 'SRK',
      status: 'active',
      managementMode: 'SELF_MANAGED',
      serviceChargeAmount: 0,
      billingCycle: 'none',
      paymentStatus: 'not_applicable',
    })
  );

  // 4. Master Admin governance/billing update strictly preserves owner auth fields verbatim
  const existingClinic: Clinic = {
    clinicId: 'ananda-clinic',
    slug: 'ananda-clinic',
    name: 'Ananda Clinic',
    nameBn: 'আনন্দ ক্লিনিক',
    status: 'active',
    isLegacyRoot: false,
    branding: { primaryColor: '#0B3B66', accentColor: '#0E4D85' },
    address: 'Road 1',
    addressBn: 'রোড ১',
    phone: '9876543210',
    openingHours: '9 AM - 8 PM',
    weeklyClosedDays: [0],
    notices: [],
    bookingPrefix: 'ANA',
    timezone: 'Asia/Kolkata',
    ownerUid: 'owner-uid-9999',
    ownerEmail: 'owner@ananda.example',
    managementService: {
      mode: 'NORTHFOLD_MANAGED',
      ownerAuthorized: true,
      authorizationScope: ['doctors', 'schedules'],
      authorizedByUid: 'owner-uid-9999',
      authorizedAt: fakeTs as unknown as string,
      serviceChargeAmount: 2500,
      serviceChargeCurrency: 'INR',
      billingCycle: 'monthly',
      paymentStatus: 'pending',
    },
    createdAt: fakeTs as unknown as string,
  };

  const updated = buildClinicGovernanceUpdatePayload(
    existingClinic,
    {
      status: 'suspended',
      serviceChargeAmount: 3000,
      paymentStatus: 'paid',
      billingNote: 'Paid via bank transfer',
    },
    fakeTs
  );
  assertKeysInAllowlist('clinic.update', updated.payload, extractRuleHasOnlyKeys(rules, 'isValidClinicDoc'));
  const nextSvc = updated.payload.managementService as Record<string, unknown>;
  assertKeysInAllowlist('clinic.update.svc', nextSvc, extractRuleHasOnlyKeys(rules, 'isValidManagementService'));
  assert.equal(nextSvc.mode, 'NORTHFOLD_MANAGED');
  assert.equal(nextSvc.ownerAuthorized, true);
  assert.deepEqual(nextSvc.authorizationScope, ['doctors', 'schedules']);
  assert.equal(nextSvc.authorizedByUid, 'owner-uid-9999');
  assert.equal(nextSvc.serviceChargeAmount, 3000);
  assert.equal(nextSvc.paymentStatus, 'paid');
  assert.equal(updated.billingChanged, true);
  assert.equal(updated.chargeChanged, true);
  assert.equal(updated.paymentStatusChanged, true);

  // 5. Audit log, billing event, and clinic_admins owner payloads match firestore.rules exactly
  const auditPayload = buildPlatformAuditLogPayload(
    actor,
    'clinic_created',
    'clinic',
    'ananda-clinic',
    'Created clinic Ananda Clinic.',
    'plog_1234',
    fakeTs
  );
  assertKeysInAllowlist('platform_audit_logs', auditPayload, extractRuleHasOnlyKeys(rules, 'isValidAuditLog'));

  const evtPayload = buildMasterBillingEventPayload(
    'ananda-clinic',
    actor,
    'payment_status_updated',
    {
      previousPaymentStatus: 'pending',
      nextPaymentStatus: 'paid',
      summary: 'Payment status updated from pending to paid.',
    },
    'evt_1234',
    fakeTs
  );
  assertKeysInAllowlist(
    'service_authorization_history',
    evtPayload,
    extractRuleHasOnlyKeys(rules, 'isValidServiceAuthorizationEvent')
  );
  assert.equal(evtPayload.actorRole, 'master_admin');

  const ownerPayload = buildClinicOwnerAdminPayload(
    'owner-uid-9999',
    'OWNER@Ananda.example',
    'Dr. Ananda',
    ['suniti'],
    'ananda-clinic',
    actor.uid,
    undefined,
    fakeTs
  );
  assertKeysInAllowlist('clinic_admins', ownerPayload, extractRuleHasOnlyKeys(rules, 'isValidClinicAdmin'));
  assert.equal(ownerPayload.role, 'clinic_admin');
  assert.equal(ownerPayload.isOwner, true);
  assert.deepEqual(ownerPayload.assignedClinicIds, ['ananda-clinic', 'suniti']);

  // 6. Initial bootstrap payloads for Suraksha (isLegacyRoot: true) and Suniti (isLegacyRoot: false)
  const clinicAllowlist = extractRuleHasOnlyKeys(rules, 'isValidClinicDoc');
  const svcAllowlist = extractRuleHasOnlyKeys(rules, 'isValidManagementService');

  const surakshaBoot = buildInitialClinicBootstrapPayload('suraksha', fakeTs);
  assert.equal(surakshaBoot.clinicId, 'suraksha');
  assertKeysInAllowlist('clinic.bootstrap.suraksha', surakshaBoot.payload, clinicAllowlist);
  assertKeysInAllowlist(
    'clinic.bootstrap.suraksha.svc',
    surakshaBoot.payload.managementService as Record<string, unknown>,
    svcAllowlist
  );
  assert.equal(surakshaBoot.payload.isLegacyRoot, true);
  assert.equal(surakshaBoot.payload.bookingPrefix, 'SRK');
  assert.equal(surakshaBoot.payload.status, 'active');
  assert.equal(surakshaBoot.payload.ownerUid, null);
  assert.equal(surakshaBoot.payload.ownerEmail, null);
  assert.equal((surakshaBoot.payload.managementService as Record<string, unknown>).mode, 'SELF_MANAGED');
  assert.equal((surakshaBoot.payload.managementService as Record<string, unknown>).ownerAuthorized, false);
  assert.deepEqual((surakshaBoot.payload.managementService as Record<string, unknown>).authorizationScope, []);
  assert.equal((surakshaBoot.payload.managementService as Record<string, unknown>).serviceChargeAmount, 0);
  assert.equal((surakshaBoot.payload.managementService as Record<string, unknown>).paymentStatus, 'not_applicable');

  const sunitiBoot = buildInitialClinicBootstrapPayload('suniti', fakeTs);
  assert.equal(sunitiBoot.clinicId, 'suniti');
  assertKeysInAllowlist('clinic.bootstrap.suniti', sunitiBoot.payload, clinicAllowlist);
  assertKeysInAllowlist(
    'clinic.bootstrap.suniti.svc',
    sunitiBoot.payload.managementService as Record<string, unknown>,
    svcAllowlist
  );
  assert.equal(sunitiBoot.payload.isLegacyRoot, false);
  assert.equal(sunitiBoot.payload.bookingPrefix, 'SUN');
  assert.equal(sunitiBoot.payload.status, 'active');
  assert.equal(sunitiBoot.payload.ownerUid, null);
  assert.equal(sunitiBoot.payload.ownerEmail, null);
  assert.equal((sunitiBoot.payload.managementService as Record<string, unknown>).mode, 'SELF_MANAGED');
  assert.equal((sunitiBoot.payload.managementService as Record<string, unknown>).ownerAuthorized, false);
  assert.deepEqual((sunitiBoot.payload.managementService as Record<string, unknown>).authorizationScope, []);
  assert.equal((sunitiBoot.payload.managementService as Record<string, unknown>).serviceChargeAmount, 0);
  assert.equal((sunitiBoot.payload.managementService as Record<string, unknown>).paymentStatus, 'not_applicable');
  // Suniti bootstrap must not invent empty contact/address strings or Suraksha fields
  assert.equal('phone' in sunitiBoot.payload, false);
  assert.equal('address' in sunitiBoot.payload, false);
  assert.equal('medicinePhone' in sunitiBoot.payload, false);
  assert.equal('weeklyClosedDays' in sunitiBoot.payload, false);

  console.log('ALL MASTER CLINIC SERVICE TESTS PASSED');
  process.exit(0);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
