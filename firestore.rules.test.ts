/**
 * Firestore Security Rules & Concurrent Serial Allocation Test Suite
 *
 * Run against Firebase Local Emulator Suite:
 *   npm install -D @firebase/rules-unit-testing vitest
 *   firebase emulators:exec --only firestore "npx vitest run firestore.rules.test.ts"
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { doc, getDoc, getDocs, collection, setDoc, updateDoc, deleteDoc, writeBatch, serverTimestamp } from 'firebase/firestore';
import fs from 'fs';

let testEnv: RulesTestEnvironment;

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: 'stunning-mantis-r3zd3',
    firestore: {
      rules: fs.readFileSync('firestore.rules', 'utf8'),
    },
  });
});

afterAll(async () => {
  await testEnv?.cleanup();
});

beforeEach(async () => {
  await testEnv.clearFirestore();
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'doctors/doc-1'), {
      doctorId: 'doc-1',
      name: 'Prof. (Dr.) Kalyan Chatterjee',
      nameBn: 'ডাঃ কল্যাণ চ্যাটার্জী',
      specialty: 'Physician',
      specialtyBn: 'ফিজিশিয়ান',
      qualifications: 'M.D. (Medicine)',
      displayOrder: 1,
      isActive: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await setDoc(doc(db, 'schedules/sess-1'), {
      sessionId: 'sess-1',
      doctorId: 'doc-1',
      label: 'Mon & Fri',
      labelBn: 'সোম ও শুক্র',
      sessionType: 'afternoon',
      weekdays: [1, 5],
      startTime: '13:30',
      endTime: '15:00',
      displayTime: '1:30 PM – 3:00 PM',
      displayTimeBn: 'দুপুর ১:৩০ – ৩:০০',
      maxCapacity: 20,
      isEnabled: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  });
});

describe('Surokkha Security Rules — Dirty Dozen', () => {
  it('denies public list on appointments (PII isolation)', async () => {
    const db = testEnv.unauthenticatedContext().firestore();
    await assertFails(getDocs(collection(db, 'appointments')));
  });

  it('denies public list on booking_lookups', async () => {
    const db = testEnv.unauthenticatedContext().firestore();
    await assertFails(getDocs(collection(db, 'booking_lookups')));
  });

  it('denies forged capacity when creating daily_slots', async () => {
    const db = testEnv.unauthenticatedContext().firestore();
    await assertFails(
      setDoc(doc(db, 'daily_slots/doc-1__sess-1__2026-12-28'), {
        slotId: 'doc-1__sess-1__2026-12-28',
        doctorId: 'doc-1',
        sessionId: 'sess-1',
        appointmentDate: '2026-12-28',
        maxCapacity: 500, // Forged! Schedule says 20
        bookedCount: 1,
        lastSerial: 1,
        isOpen: true,
        updatedAt: serverTimestamp(),
      })
    );
  });

  it('denies unverified admin email spoofing', async () => {
    const spoofed = testEnv.authenticatedContext('attacker', {
      email: 'chayan.sg@gmail.com',
      email_verified: false,
    });
    await assertFails(getDocs(collection(spoofed.firestore(), 'appointments')));
  });

  it('allows UID-backed Suraksha admin to read appointments and denies audit_log deletion', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'admins/admin-uid'), {
        uid: 'admin-uid',
        email: 'suraksha-admin@example.com',
        role: 'admin',
        createdAt: serverTimestamp(),
      });
    });

    const admin = testEnv.authenticatedContext('admin-uid', {
      email: 'suraksha-admin@example.com',
      email_verified: true,
    });
    await assertSucceeds(getDocs(collection(admin.firestore(), 'appointments')));
    await assertFails(deleteDoc(doc(admin.firestore(), 'audit_logs/log-1')));
  });

  it('denies email-only chayan.sg@gmail.com spoofing without UID-backed /admins or /clinic_admins doc', async () => {
    const emailOnly = testEnv.authenticatedContext('no-registry-uid', {
      email: 'chayan.sg@gmail.com',
      email_verified: true,
    });
    await assertFails(getDocs(collection(emailOnly.firestore(), 'appointments')));
    await assertFails(
      setDoc(doc(emailOnly.firestore(), 'doctors/doc-spoof'), {
        doctorId: 'doc-spoof',
        name: 'Dr. Spoof',
        nameBn: 'ডাঃ স্পুফ',
        specialty: 'General',
        specialtyBn: 'সাধারণ',
        qualifications: 'MBBS',
        displayOrder: 9,
        isActive: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
  });

  it('denies capacity overflow and serial decrement on full slot', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'daily_slots/doc-1__sess-1__2026-12-28'), {
        slotId: 'doc-1__sess-1__2026-12-28',
        doctorId: 'doc-1',
        sessionId: 'sess-1',
        appointmentDate: '2026-12-28',
        maxCapacity: 20,
        bookedCount: 20,
        lastSerial: 20,
        isOpen: true,
        updatedAt: serverTimestamp(),
      });
    });

    const pub = testEnv.unauthenticatedContext().firestore();
    await assertFails(
      updateDoc(doc(pub, 'daily_slots/doc-1__sess-1__2026-12-28'), {
        bookedCount: 21,
        lastSerial: 21,
        updatedAt: serverTimestamp(),
      })
    );
    await assertFails(
      updateDoc(doc(pub, 'daily_slots/doc-1__sess-1__2026-12-28'), {
        bookedCount: 19,
        lastSerial: 19,
        updatedAt: serverTimestamp(),
      })
    );
  });

  it('blocks booking creation on clinic holiday', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'holidays/2026-12-28__clinic'), {
        holidayId: '2026-12-28__clinic',
        date: '2026-12-28',
        scope: 'clinic',
        reason: 'Holiday',
        createdAt: serverTimestamp(),
      });
    });

    const pub = testEnv.unauthenticatedContext().firestore();
    await assertFails(
      setDoc(doc(pub, 'daily_slots/doc-1__sess-1__2026-12-28'), {
        slotId: 'doc-1__sess-1__2026-12-28',
        doctorId: 'doc-1',
        sessionId: 'sess-1',
        appointmentDate: '2026-12-28',
        maxCapacity: 20,
        bookedCount: 1,
        lastSerial: 1,
        isOpen: true,
        updatedAt: serverTimestamp(),
      })
    );
  });

  it('ensures only one of two simultaneous requests gets final serial #20', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'daily_slots/doc-1__sess-1__2026-12-28'), {
        slotId: 'doc-1__sess-1__2026-12-28',
        doctorId: 'doc-1',
        sessionId: 'sess-1',
        appointmentDate: '2026-12-28',
        maxCapacity: 20,
        bookedCount: 19,
        lastSerial: 19,
        isOpen: true,
        updatedAt: serverTimestamp(),
      });
    });

    const db = testEnv.unauthenticatedContext().firestore();
    const results = await Promise.allSettled([
      updateDoc(doc(db, 'daily_slots/doc-1__sess-1__2026-12-28'), {
        bookedCount: 20,
        lastSerial: 20,
        updatedAt: serverTimestamp(),
      }),
      updateDoc(doc(db, 'daily_slots/doc-1__sess-1__2026-12-28'), {
        bookedCount: 21,
        lastSerial: 21,
        updatedAt: serverTimestamp(),
      }),
    ]);

    expect(results[0].status).toBe('fulfilled');
    expect(results[1].status).toBe('rejected');

    const snap = await getDoc(doc(db, 'daily_slots/doc-1__sess-1__2026-12-28'));
    expect(snap.data()?.bookedCount).toBe(20);
    expect(snap.data()?.lastSerial).toBe(20);
  });

  it('denies authenticated non-admin patient accounts from reading admin/patient lists', async () => {
    const patient = testEnv.authenticatedContext('patient-uid', {
      email: 'patient@example.com',
      email_verified: true,
    });
    const pDb = patient.firestore();
    await assertFails(getDocs(collection(pDb, 'appointments')));
    await assertFails(getDocs(collection(pDb, 'booking_locks')));
    await assertFails(getDocs(collection(pDb, 'audit_logs')));
    await assertFails(getDocs(collection(pDb, 'booking_counters')));
    await assertFails(getDocs(collection(pDb, 'booking_verifications')));
  });

  it('denies public list on booking_verifications (QR tokens cannot be enumerated)', async () => {
    const db = testEnv.unauthenticatedContext().firestore();
    await assertFails(getDocs(collection(db, 'booking_verifications')));
  });
});

describe('Multi-Clinic RBAC & Cross-Clinic Isolation', () => {
  beforeEach(async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'master_admins/master-uid'), {
        uid: 'master-uid',
        username: 'northfoldadmin',
        email: 'master@example.com',
        role: 'master_admin',
        status: 'active',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await setDoc(doc(db, 'clinic_admins/suniti-admin-uid'), {
        uid: 'suniti-admin-uid',
        username: 'suniti.admin',
        email: 'suniti-admin@example.com',
        role: 'clinic_admin',
        assignedClinicIds: ['suniti'],
        status: 'active',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await setDoc(doc(db, 'clinic_admins/clinic-b-admin-uid'), {
        uid: 'clinic-b-admin-uid',
        username: 'clinicb.admin',
        email: 'clinicb-admin@example.com',
        role: 'clinic_admin',
        assignedClinicIds: ['clinic-b'],
        status: 'active',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await setDoc(doc(db, 'clinics/suniti/appointments/appt-s1'), {
        clinicId: 'suniti',
        patientName: 'Test Patient A',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await setDoc(doc(db, 'clinics/clinic-b/appointments/appt-b1'), {
        clinicId: 'clinic-b',
        patientName: 'Test Patient B',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    });
  });

  it('denies client self-promotion to master_admins or clinic_admins', async () => {
    const attacker = testEnv.authenticatedContext('attacker-uid', {
      email: 'attacker@example.com',
      email_verified: true,
    }).firestore();

    await assertFails(
      setDoc(doc(attacker, 'master_admins/attacker-uid'), {
        uid: 'attacker-uid',
        username: 'northfoldadmin',
        email: 'attacker@example.com',
        role: 'master_admin',
        status: 'active',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
    await assertFails(
      setDoc(doc(attacker, 'clinic_admins/attacker-uid'), {
        uid: 'attacker-uid',
        email: 'attacker@example.com',
        role: 'clinic_admin',
        assignedClinicIds: ['suniti'],
        status: 'active',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
  });

  it('blocks unverified email spoofing even when UID matches master_admins', async () => {
    const unverifiedMaster = testEnv.authenticatedContext('master-uid', {
      email: 'master@example.com',
      email_verified: false,
    }).firestore();

    await assertFails(getDocs(collection(unverifiedMaster, 'clinics')));
    await assertFails(getDocs(collection(unverifiedMaster, 'clinics/suniti/appointments')));
  });

  it('enforces strict cross-clinic isolation between Clinic A and Clinic B admins', async () => {
    const sunitiAdmin = testEnv.authenticatedContext('suniti-admin-uid', {
      email: 'suniti-admin@example.com',
      email_verified: true,
    }).firestore();

    // Own clinic allowed
    await assertSucceeds(getDocs(collection(sunitiAdmin, 'clinics/suniti/appointments')));
    // Other clinic & legacy Suraksha root strictly denied
    await assertFails(getDocs(collection(sunitiAdmin, 'clinics/clinic-b/appointments')));
    await assertFails(getDoc(doc(sunitiAdmin, 'clinics/clinic-b/appointments/appt-b1')));
    await assertFails(getDocs(collection(sunitiAdmin, 'appointments')));
    await assertFails(
      setDoc(doc(sunitiAdmin, 'clinics/clinic-b/doctors/doc-rogue'), {
        clinicId: 'clinic-b',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
    // Cannot list all clinics or promote self to master_admin
    await assertFails(getDocs(collection(sunitiAdmin, 'clinics')));
    await assertFails(
      updateDoc(doc(sunitiAdmin, 'master_admins/suniti-admin-uid'), { role: 'master_admin' })
    );
  });

  it('blocks Master Admin from reading appointments on unconfigured/SELF_MANAGED clinics and allows clinic_admins management', async () => {
    const master = testEnv.authenticatedContext('master-uid', {
      email: 'master@example.com',
      email_verified: true,
    }).firestore();

    await assertSucceeds(getDocs(collection(master, 'clinics')));
    // No clinic doc / SELF_MANAGED => Master Admin cannot read patient appointments PII
    await assertFails(getDocs(collection(master, 'clinics/suniti/appointments')));
    await assertFails(getDocs(collection(master, 'clinics/clinic-b/appointments')));
    await assertSucceeds(
      setDoc(doc(master, 'clinic_admins/new-admin-uid'), {
        uid: 'new-admin-uid',
        username: 'new.admin',
        email: 'new-admin@example.com',
        role: 'clinic_admin',
        assignedClinicIds: ['suniti'],
        status: 'active',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
    // Even Master Admin cannot mutate master_admins from client browser
    await assertFails(
      setDoc(doc(master, 'master_admins/second-master'), {
        uid: 'second-master',
        email: 'second@example.com',
        role: 'master_admin',
        status: 'active',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
  });
});

describe('Phase 2 — Management Service Authorization, Billing Locks & Immutable Audits', () => {
  beforeEach(async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'master_admins/master-uid'), {
        uid: 'master-uid',
        username: 'northfoldadmin',
        email: 'master@example.com',
        role: 'master_admin',
        status: 'active',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await setDoc(doc(db, 'clinic_admins/srk-owner-uid'), {
        uid: 'srk-owner-uid',
        username: 'suraksha.owner',
        email: 'srk-owner@example.com',
        role: 'clinic_admin',
        assignedClinicIds: ['suraksha'],
        isOwner: true,
        status: 'active',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await setDoc(doc(db, 'clinic_admins/sun-owner-uid'), {
        uid: 'sun-owner-uid',
        username: 'suniti.owner',
        email: 'sun-owner@example.com',
        role: 'clinic_admin',
        assignedClinicIds: ['suniti'],
        isOwner: true,
        status: 'active',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await setDoc(doc(db, 'clinic_admins/sun-staff-uid'), {
        uid: 'sun-staff-uid',
        username: 'suniti.staff',
        email: 'sun-staff@example.com',
        role: 'clinic_admin',
        assignedClinicIds: ['suniti'],
        isOwner: false,
        status: 'active',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await setDoc(doc(db, 'clinics/suraksha'), {
        clinicId: 'suraksha',
        slug: 'suraksha',
        name: 'Suraksha Clinic',
        status: 'active',
        isLegacyRoot: true,
        ownerUid: 'srk-owner-uid',
        ownerEmail: 'srk-owner@example.com',
        managementService: {
          mode: 'SELF_MANAGED',
          ownerAuthorized: false,
          authorizationScope: [],
          serviceChargeAmount: 0,
          serviceChargeCurrency: 'INR',
          billingCycle: 'none',
          paymentStatus: 'not_applicable',
        },
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await setDoc(doc(db, 'clinics/suniti'), {
        clinicId: 'suniti',
        slug: 'suniti',
        name: 'Suniti Polyclinic',
        status: 'active',
        ownerUid: 'sun-owner-uid',
        ownerEmail: 'sun-owner@example.com',
        bookingPrefix: 'SUN',
        managementService: {
          mode: 'NORTHFOLD_MANAGED',
          ownerAuthorized: false,
          authorizationScope: ['doctors', 'schedules'],
          serviceChargeAmount: 2500,
          serviceChargeCurrency: 'INR',
          billingCycle: 'monthly',
          paymentStatus: 'pending',
        },
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await setDoc(doc(db, 'clinics/suniti/appointments/appt-sun-1'), {
        clinicId: 'suniti',
        patientName: 'Suniti Patient',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    });
  });

  it('prevents Master Admin from creating a pre-authorized clinic or self-authorizing', async () => {
    const master = testEnv.authenticatedContext('master-uid', {
      email: 'master@example.com',
      email_verified: true,
    }).firestore();

    await assertFails(
      setDoc(doc(master, 'clinics/rogue-clinic'), {
        clinicId: 'rogue-clinic',
        slug: 'rogue-clinic',
        name: 'Rogue Clinic',
        status: 'active',
        managementService: {
          mode: 'NORTHFOLD_MANAGED',
          ownerAuthorized: true,
          authorizationScope: ['bookings'],
          serviceChargeAmount: 1000,
          serviceChargeCurrency: 'INR',
          billingCycle: 'monthly',
          paymentStatus: 'pending',
        },
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    await assertFails(
      updateDoc(doc(master, 'clinics/suniti'), {
        'managementService.ownerAuthorized': true,
        updatedAt: serverTimestamp(),
      })
    );

    // Master Admin CAN update billing fields while leaving auth fields unchanged
    await assertSucceeds(
      updateDoc(doc(master, 'clinics/suniti'), {
        managementService: {
          mode: 'NORTHFOLD_MANAGED',
          ownerAuthorized: false,
          authorizationScope: ['doctors', 'schedules'],
          serviceChargeAmount: 3000,
          serviceChargeCurrency: 'INR',
          billingCycle: 'monthly',
          paymentStatus: 'paid',
        },
        updatedAt: serverTimestamp(),
      })
    );
  });

  it('enforces scoped NORTHFOLD_MANAGED access and blocks SELF_MANAGED / out-of-scope operations', async () => {
    const master = testEnv.authenticatedContext('master-uid', {
      email: 'master@example.com',
      email_verified: true,
    }).firestore();
    const sunOwner = testEnv.authenticatedContext('sun-owner-uid', {
      email: 'sun-owner@example.com',
      email_verified: true,
    }).firestore();

    // SELF_MANAGED Suraksha blocks Master Admin from tenant ops
    await assertFails(getDocs(collection(master, 'clinics/suraksha/appointments')));
    // Unauthorized NORTHFOLD_MANAGED Suniti blocks Master Admin
    await assertFails(getDocs(collection(master, 'clinics/suniti/appointments')));
    await assertFails(
      setDoc(doc(master, 'clinics/suniti/doctors/doc-s1'), {
        clinicId: 'suniti',
        doctorId: 'doc-s1',
        name: 'Dr. Test Suniti',
        nameBn: 'ডাঃ টেস্ট',
        specialty: 'General',
        specialtyBn: 'সাধারণ',
        qualifications: 'MBBS',
        displayOrder: 1,
        isActive: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    // Owner grants authorization for ['doctors', 'schedules'] ONLY (cannot alter billing)
    await assertFails(
      updateDoc(doc(sunOwner, 'clinics/suniti'), {
        managementService: {
          mode: 'NORTHFOLD_MANAGED',
          ownerAuthorized: true,
          authorizationScope: ['doctors', 'schedules'],
          authorizedByUid: 'sun-owner-uid',
          authorizedAt: serverTimestamp(),
          serviceChargeAmount: 0, // Tampering with billing MUST fail
          serviceChargeCurrency: 'INR',
          billingCycle: 'monthly',
          paymentStatus: 'waived',
        },
        updatedAt: serverTimestamp(),
      })
    );
    await assertSucceeds(
      updateDoc(doc(sunOwner, 'clinics/suniti'), {
        managementService: {
          mode: 'NORTHFOLD_MANAGED',
          ownerAuthorized: true,
          authorizationScope: ['doctors', 'schedules'],
          authorizedByUid: 'sun-owner-uid',
          authorizedAt: serverTimestamp(),
          serviceChargeAmount: 2500,
          serviceChargeCurrency: 'INR',
          billingCycle: 'monthly',
          paymentStatus: 'pending',
        },
        updatedAt: serverTimestamp(),
      })
    );

    // Authorized scope ('doctors') succeeds; out-of-scope ('bookings' & 'settings') denied
    await assertSucceeds(
      setDoc(doc(master, 'clinics/suniti/doctors/doc-s1'), {
        clinicId: 'suniti',
        doctorId: 'doc-s1',
        name: 'Dr. Test Suniti',
        nameBn: 'ডাঃ টেস্ট',
        specialty: 'General',
        specialtyBn: 'সাধারণ',
        qualifications: 'MBBS',
        displayOrder: 1,
        isActive: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
    await assertFails(getDocs(collection(master, 'clinics/suniti/appointments')));
    await assertFails(
      setDoc(doc(master, 'clinics/suniti/settings/main'), {
        clinicId: 'suniti',
        updatedAt: serverTimestamp(),
      })
    );

    // Non-owner staff CANNOT modify managementService
    const sunStaff = testEnv.authenticatedContext('sun-staff-uid', {
      email: 'sun-staff@example.com',
      email_verified: true,
    }).firestore();
    await assertFails(
      updateDoc(doc(sunStaff, 'clinics/suniti'), {
        managementService: {
          mode: 'SELF_MANAGED',
          ownerAuthorized: false,
          authorizationScope: [],
          revokedAt: serverTimestamp(),
          serviceChargeAmount: 2500,
          serviceChargeCurrency: 'INR',
          billingCycle: 'monthly',
          paymentStatus: 'pending',
        },
        updatedAt: serverTimestamp(),
      })
    );
  });

  it('enforces immutable service_authorization_history and platform_audit_logs with role split', async () => {
    const master = testEnv.authenticatedContext('master-uid', {
      email: 'master@example.com',
      email_verified: true,
    }).firestore();
    const sunOwner = testEnv.authenticatedContext('sun-owner-uid', {
      email: 'sun-owner@example.com',
      email_verified: true,
    }).firestore();
    const srkOwner = testEnv.authenticatedContext('srk-owner-uid', {
      email: 'srk-owner@example.com',
      email_verified: true,
    }).firestore();

    // Owner writes authorization_granted; cannot write charge_updated
    await assertSucceeds(
      setDoc(doc(sunOwner, 'clinics/suniti/service_authorization_history/evt-1'), {
        eventId: 'evt-1',
        clinicId: 'suniti',
        actorUid: 'sun-owner-uid',
        actorRole: 'clinic_admin',
        eventType: 'authorization_granted',
        nextMode: 'NORTHFOLD_MANAGED',
        nextOwnerAuthorized: true,
        summary: 'Owner granted Northfold operational scope',
        createdAt: serverTimestamp(),
      })
    );
    await assertFails(
      setDoc(doc(sunOwner, 'clinics/suniti/service_authorization_history/evt-bad'), {
        eventId: 'evt-bad',
        clinicId: 'suniti',
        actorUid: 'sun-owner-uid',
        actorRole: 'clinic_admin',
        eventType: 'charge_updated',
        nextChargeAmount: 0,
        summary: 'Owner attempted charge update',
        createdAt: serverTimestamp(),
      })
    );
    // Master Admin writes payment_status_updated; cannot forge authorization_granted
    await assertSucceeds(
      setDoc(doc(master, 'clinics/suniti/service_authorization_history/evt-2'), {
        eventId: 'evt-2',
        clinicId: 'suniti',
        actorUid: 'master-uid',
        actorRole: 'master_admin',
        eventType: 'payment_status_updated',
        previousPaymentStatus: 'pending',
        nextPaymentStatus: 'paid',
        summary: 'Marked monthly management fee paid',
        createdAt: serverTimestamp(),
      })
    );
    await assertFails(
      setDoc(doc(master, 'clinics/suniti/service_authorization_history/evt-forge'), {
        eventId: 'evt-forge',
        clinicId: 'suniti',
        actorUid: 'master-uid',
        actorRole: 'master_admin',
        eventType: 'authorization_granted',
        nextOwnerAuthorized: true,
        summary: 'Forged authorization grant',
        createdAt: serverTimestamp(),
      })
    );
    // History is immutable and cross-clinic denied
    await assertFails(
      updateDoc(doc(master, 'clinics/suniti/service_authorization_history/evt-1'), { summary: 'tampered' })
    );
    await assertFails(
      deleteDoc(doc(master, 'clinics/suniti/service_authorization_history/evt-1'))
    );
    await assertFails(getDocs(collection(srkOwner, 'clinics/suniti/service_authorization_history')));

    // Platform audit logs: Master Admin create/read only, immutable, clinic owners denied
    await assertSucceeds(
      setDoc(doc(master, 'platform_audit_logs/plat-1'), {
        logId: 'plat-1',
        actorUid: 'master-uid',
        action: 'clinic_billing_updated',
        targetType: 'clinic',
        targetId: 'suniti',
        summary: 'Updated billing cycle note',
        createdAt: serverTimestamp(),
      })
    );
    await assertFails(getDocs(collection(sunOwner, 'platform_audit_logs')));
    await assertFails(deleteDoc(doc(master, 'platform_audit_logs/plat-1')));
  });

  it('denies public list on tenant booking_verifications and supports tenant confirmation prefix rules', async () => {
    const pub = testEnv.unauthenticatedContext().firestore();
    await assertFails(getDocs(collection(pub, 'clinics/suniti/booking_verifications')));
    await assertFails(getDocs(collection(pub, 'clinics/suniti/booking_lookups')));
  });

  it('fails closed in isClinicOwnerFor when clinic doc is missing or ownerUid is null', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'clinic_admins/orphan-owner-uid'), {
        uid: 'orphan-owner-uid',
        username: 'orphan.owner',
        email: 'orphan@example.com',
        role: 'clinic_admin',
        assignedClinicIds: ['unowned-clinic', 'missing-clinic'],
        isOwner: true,
        status: 'active',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await setDoc(doc(db, 'clinics/unowned-clinic'), {
        clinicId: 'unowned-clinic',
        slug: 'unowned-clinic',
        name: 'Unowned Clinic',
        status: 'setup_pending',
        ownerUid: null,
        managementService: {
          mode: 'SELF_MANAGED',
          ownerAuthorized: false,
          authorizationScope: [],
          serviceChargeAmount: 0,
          serviceChargeCurrency: 'INR',
          billingCycle: 'none',
          paymentStatus: 'not_applicable',
        },
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    });

    const orphanOwner = testEnv.authenticatedContext('orphan-owner-uid', {
      email: 'orphan@example.com',
      email_verified: true,
    }).firestore();

    // ownerUid is null => CANNOT authorize Northfold or write owner authorization history
    await assertFails(
      updateDoc(doc(orphanOwner, 'clinics/unowned-clinic'), {
        managementService: {
          mode: 'NORTHFOLD_MANAGED',
          ownerAuthorized: true,
          authorizationScope: ['doctors'],
          authorizedByUid: 'orphan-owner-uid',
          authorizedAt: serverTimestamp(),
          serviceChargeAmount: 0,
          serviceChargeCurrency: 'INR',
          billingCycle: 'none',
          paymentStatus: 'not_applicable',
        },
        updatedAt: serverTimestamp(),
      })
    );
    await assertFails(
      setDoc(doc(orphanOwner, 'clinics/unowned-clinic/service_authorization_history/evt-null'), {
        eventId: 'evt-null',
        clinicId: 'unowned-clinic',
        actorUid: 'orphan-owner-uid',
        actorRole: 'clinic_admin',
        eventType: 'authorization_granted',
        nextOwnerAuthorized: true,
        summary: 'Unauthorized attempt with null ownerUid',
        createdAt: serverTimestamp(),
      })
    );
    // Missing clinic doc => CANNOT write owner authorization history
    await assertFails(
      setDoc(doc(orphanOwner, 'clinics/missing-clinic/service_authorization_history/evt-miss'), {
        eventId: 'evt-miss',
        clinicId: 'missing-clinic',
        actorUid: 'orphan-owner-uid',
        actorRole: 'clinic_admin',
        eventType: 'authorization_granted',
        nextOwnerAuthorized: true,
        summary: 'Unauthorized attempt for missing clinic',
        createdAt: serverTimestamp(),
      })
    );
  });

  it('requires clearing authorizationScope on revoke and blocks actorRole spoofing in audit_logs', async () => {
    const sunOwner = testEnv.authenticatedContext('sun-owner-uid', {
      email: 'sun-owner@example.com',
      email_verified: true,
    }).firestore();

    // Leaving stale scope while ownerAuthorized == false MUST fail
    await assertFails(
      updateDoc(doc(sunOwner, 'clinics/suniti'), {
        managementService: {
          mode: 'NORTHFOLD_MANAGED',
          ownerAuthorized: false,
          authorizationScope: ['doctors'],
          serviceChargeAmount: 2500,
          serviceChargeCurrency: 'INR',
          billingCycle: 'monthly',
          paymentStatus: 'pending',
        },
        updatedAt: serverTimestamp(),
      })
    );
    // Spoofing master_admin actorRole inside tenant audit_logs MUST fail
    await assertFails(
      setDoc(doc(sunOwner, 'clinics/suniti/audit_logs/log-spoof'), {
        logId: 'log-spoof',
        clinicId: 'suniti',
        actorUid: 'sun-owner-uid',
        actorRole: 'master_admin',
        action: 'test_action',
        targetType: 'doctor',
        targetId: 'doc-1',
        summary: 'Spoofed role log',
        createdAt: serverTimestamp(),
      })
    );
    // Legitimate clinic_admin audit_log succeeds
    await assertSucceeds(
      setDoc(doc(sunOwner, 'clinics/suniti/audit_logs/log-ok'), {
        logId: 'log-ok',
        clinicId: 'suniti',
        actorUid: 'sun-owner-uid',
        actorRole: 'clinic_admin',
        action: 'doctor_updated',
        targetType: 'doctor',
        targetId: 'doc-1',
        summary: 'Updated doctor profile',
        createdAt: serverTimestamp(),
      })
    );
  });

  it('blocks public online slot creation when clinic is suspended', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'clinics/suspended-c'), {
        clinicId: 'suspended-c',
        slug: 'suspended-c',
        name: 'Suspended Clinic',
        status: 'suspended',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await setDoc(doc(db, 'clinics/suspended-c/schedules/sess-1'), {
        clinicId: 'suspended-c',
        sessionId: 'sess-1',
        doctorId: 'doc-1',
        label: 'Mon',
        labelBn: 'সোম',
        sessionType: 'morning',
        weekdays: [1],
        startTime: '09:00',
        endTime: '11:00',
        displayTime: '9 AM - 11 AM',
        displayTimeBn: 'সকাল ৯ - ১১',
        maxCapacity: 10,
        isEnabled: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    });

    const pub = testEnv.unauthenticatedContext().firestore();
    await assertFails(
      setDoc(doc(pub, 'clinics/suspended-c/daily_slots/doc-1__sess-1__2026-12-28'), {
        clinicId: 'suspended-c',
        slotId: 'doc-1__sess-1__2026-12-28',
        doctorId: 'doc-1',
        sessionId: 'sess-1',
        appointmentDate: '2026-12-28',
        maxCapacity: 10,
        bookedCount: 1,
        lastSerial: 1,
        isOpen: true,
        updatedAt: serverTimestamp(),
      })
    );
  });

  it('blocks Master Admin on SELF_MANAGED Suraksha root and allows only authorized Suraksha scope', async () => {
    const master = testEnv.authenticatedContext('master-uid', {
      email: 'master@example.com',
      email_verified: true,
    }).firestore();

    // SELF_MANAGED Suraksha blocks Master Admin from legacy root appointments and doctors
    await assertFails(getDocs(collection(master, 'appointments')));
    await assertFails(
      setDoc(doc(master, 'doctors/doc-nf-1'), {
        doctorId: 'doc-nf-1',
        name: 'Dr. Northfold Test',
        nameBn: 'ডাঃ টেস্ট',
        specialty: 'Medicine',
        specialtyBn: 'মেডিসিন',
        qualifications: 'MBBS',
        displayOrder: 5,
        isActive: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    // Suraksha owner grants ['doctors'] scope ONLY
    const srkOwner = testEnv.authenticatedContext('srk-owner-uid', {
      email: 'srk-owner@example.com',
      email_verified: true,
    }).firestore();
    await assertSucceeds(
      updateDoc(doc(srkOwner, 'clinics/suraksha'), {
        managementService: {
          mode: 'NORTHFOLD_MANAGED',
          ownerAuthorized: true,
          authorizationScope: ['doctors'],
          authorizedByUid: 'srk-owner-uid',
          authorizedAt: serverTimestamp(),
          serviceChargeAmount: 0,
          serviceChargeCurrency: 'INR',
          billingCycle: 'none',
          paymentStatus: 'not_applicable',
        },
        updatedAt: serverTimestamp(),
      })
    );

    // Master Admin CAN write root doctors, STILL DENIED root appointments PII
    await assertSucceeds(
      setDoc(doc(master, 'doctors/doc-nf-1'), {
        doctorId: 'doc-nf-1',
        name: 'Dr. Northfold Test',
        nameBn: 'ডাঃ টেস্ট',
        specialty: 'Medicine',
        specialtyBn: 'মেডিসিন',
        qualifications: 'MBBS',
        displayOrder: 5,
        isActive: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
    await assertFails(getDocs(collection(master, 'appointments')));
  });

  it('separates private /clinics/{clinicId} governance from public_profile/main and private_billing', async () => {
    const pub = testEnv.unauthenticatedContext().firestore();
    const master = testEnv.authenticatedContext('master-uid', {
      email: 'master@example.com',
      email_verified: true,
    }).firestore();
    const sunOwner = testEnv.authenticatedContext('sun-owner-uid', {
      email: 'sun-owner@example.com',
      email_verified: true,
    }).firestore();
    const sunStaff = testEnv.authenticatedContext('sun-staff-uid', {
      email: 'sun-staff@example.com',
      email_verified: true,
    }).firestore();
    const srkOwner = testEnv.authenticatedContext('srk-owner-uid', {
      email: 'srk-owner@example.com',
      email_verified: true,
    }).firestore();

    // Private governance doc /clinics/suniti: denied to public & cross-clinic; allowed to owner & master
    await assertFails(getDoc(doc(pub, 'clinics/suniti')));
    await assertFails(getDoc(doc(srkOwner, 'clinics/suniti')));
    await assertSucceeds(getDoc(doc(sunOwner, 'clinics/suniti')));
    await assertSucceeds(getDoc(doc(master, 'clinics/suniti')));

    // Public-safe profile /clinics/suniti/public_profile/main: rejects private fields, allows public get, blocks list
    await assertFails(
      setDoc(doc(sunOwner, 'clinics/suniti/public_profile/main'), {
        clinicId: 'suniti',
        slug: 'suniti',
        name: 'Suniti Polyclinic',
        status: 'active',
        ownerEmail: 'sun-owner@example.com',
        ownerUid: 'sun-owner-uid',
        updatedAt: serverTimestamp(),
      })
    );
    await assertSucceeds(
      setDoc(doc(sunOwner, 'clinics/suniti/public_profile/main'), {
        clinicId: 'suniti',
        slug: 'suniti',
        name: 'Suniti Polyclinic',
        status: 'active',
        bookingPrefix: 'SUN',
        updatedAt: serverTimestamp(),
      })
    );
    await assertSucceeds(getDoc(doc(pub, 'clinics/suniti/public_profile/main')));
    await assertFails(getDocs(collection(pub, 'clinics/suniti/public_profile')));

    // Private billing ledger: master write only; master & clinic owner read; staff/cross-clinic/public denied
    await assertFails(
      setDoc(doc(sunOwner, 'clinics/suniti/private_billing/2026-12'), {
        recordId: '2026-12',
        clinicId: 'suniti',
        serviceChargeAmount: 2500,
        serviceChargeCurrency: 'INR',
        billingCycle: 'monthly',
        paymentStatus: 'paid',
        updatedAt: serverTimestamp(),
      })
    );
    await assertSucceeds(
      setDoc(doc(master, 'clinics/suniti/private_billing/2026-12'), {
        recordId: '2026-12',
        clinicId: 'suniti',
        serviceChargeAmount: 2500,
        serviceChargeCurrency: 'INR',
        billingCycle: 'monthly',
        paymentStatus: 'pending',
        updatedAt: serverTimestamp(),
      })
    );
    await assertSucceeds(getDoc(doc(master, 'clinics/suniti/private_billing/2026-12')));
    await assertSucceeds(getDoc(doc(sunOwner, 'clinics/suniti/private_billing/2026-12')));
    await assertFails(getDoc(doc(sunStaff, 'clinics/suniti/private_billing/2026-12')));
    await assertFails(getDoc(doc(srkOwner, 'clinics/suniti/private_billing/2026-12')));
    await assertFails(getDoc(doc(pub, 'clinics/suniti/private_billing/2026-12')));
  });

  it('enforces full 5-document atomic cross-links on tenant bookings', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'clinics/suniti/doctors/doc-sun-1'), {
        clinicId: 'suniti',
        doctorId: 'doc-sun-1',
        name: 'Dr. Suniti Test',
        nameBn: 'ডাঃ সুনীতি',
        specialty: 'Medicine',
        specialtyBn: 'মেডিসিন',
        qualifications: 'MBBS',
        displayOrder: 1,
        isActive: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await setDoc(doc(db, 'clinics/suniti/schedules/sess-sun-1'), {
        clinicId: 'suniti',
        sessionId: 'sess-sun-1',
        doctorId: 'doc-sun-1',
        label: 'Morning',
        labelBn: 'সকাল',
        sessionType: 'morning',
        weekdays: [1, 3, 5],
        startTime: '09:00',
        endTime: '12:00',
        displayTime: '9:00 AM - 12:00 PM',
        displayTimeBn: 'সকাল ৯:০০ - ১২:০০',
        maxCapacity: 20,
        isEnabled: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    });

    const pub = testEnv.unauthenticatedContext().firestore();
    const lookupHash = '1'.repeat(64);
    const verifyHash = '2'.repeat(64);
    const lockHash = '3'.repeat(64);
    const wrongLockHash = '4'.repeat(64);

    const buildBatch = (overrides?: {
      lookupConfirmationId?: string;
      verifySerial?: number;
      lockAppointmentId?: string;
      lockClinicId?: string;
      apptLockHash?: string;
      verifyPii?: boolean;
    }) => {
      const batch = writeBatch(pub);
      batch.set(doc(pub, 'clinics/suniti/daily_slots/doc-sun-1__sess-sun-1__2026-12-28'), {
        clinicId: 'suniti',
        slotId: 'doc-sun-1__sess-sun-1__2026-12-28',
        doctorId: 'doc-sun-1',
        sessionId: 'sess-sun-1',
        appointmentDate: '2026-12-28',
        maxCapacity: 20,
        bookedCount: 1,
        lastSerial: 1,
        isOpen: true,
        updatedAt: serverTimestamp(),
      });
      batch.set(doc(pub, 'clinics/suniti/appointments/appt-ok-1'), {
        clinicId: 'suniti',
        appointmentId: 'appt-ok-1',
        confirmationId: 'SUN-261228-AB12CD',
        patientName: 'Ananya Sen',
        patientPhone: '9876543210',
        doctorId: 'doc-sun-1',
        doctorName: 'Dr. Suniti Test',
        doctorSpecialty: 'Medicine',
        sessionId: 'sess-sun-1',
        sessionLabel: 'Morning',
        appointmentDate: '2026-12-28',
        appointmentTime: '9:00 AM - 12:00 PM',
        serialNumber: 1,
        patientsAheadAtBooking: 0,
        bookingStatus: 'confirmed',
        bookingSource: 'online',
        lookupHash,
        verifyHash,
        lockHash: overrides?.apptLockHash ?? lockHash,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.set(doc(pub, `clinics/suniti/booking_lookups/${lookupHash}`), {
        clinicId: 'suniti',
        appointmentId: 'appt-ok-1',
        confirmationId: overrides?.lookupConfirmationId ?? 'SUN-261228-AB12CD',
        patientName: 'Ananya Sen',
        doctorId: 'doc-sun-1',
        doctorName: 'Dr. Suniti Test',
        doctorSpecialty: 'Medicine',
        sessionId: 'sess-sun-1',
        sessionLabel: 'Morning',
        appointmentDate: '2026-12-28',
        appointmentTime: '9:00 AM - 12:00 PM',
        serialNumber: 1,
        patientsAheadAtBooking: 0,
        bookingStatus: 'confirmed',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      const verifyPayload: Record<string, unknown> = {
        clinicId: 'suniti',
        appointmentId: 'appt-ok-1',
        confirmationId: 'SUN-261228-AB12CD',
        doctorId: 'doc-sun-1',
        doctorName: 'Dr. Suniti Test',
        doctorSpecialty: 'Medicine',
        sessionId: 'sess-sun-1',
        sessionLabel: 'Morning',
        appointmentDate: '2026-12-28',
        appointmentTime: '9:00 AM - 12:00 PM',
        serialNumber: overrides?.verifySerial ?? 1,
        bookingStatus: 'confirmed',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (overrides?.verifyPii) {
        verifyPayload.patientName = 'Ananya Sen';
      }
      batch.set(doc(pub, `clinics/suniti/booking_verifications/${verifyHash}`), verifyPayload);
      batch.set(doc(pub, `clinics/suniti/booking_locks/${lockHash}`), {
        clinicId: overrides?.lockClinicId ?? 'suniti',
        appointmentId: overrides?.lockAppointmentId ?? 'appt-ok-1',
        confirmationId: 'SUN-261228-AB12CD',
        serialNumber: 1,
        doctorId: 'doc-sun-1',
        sessionId: 'sess-sun-1',
        appointmentDate: '2026-12-28',
        createdAt: serverTimestamp(),
      });
      return batch;
    };

    // Negative cross-link checks MUST all fail
    await assertFails(buildBatch({ lookupConfirmationId: 'SUN-261228-ZZ99ZZ' }).commit());
    await assertFails(buildBatch({ verifySerial: 2 }).commit());
    await assertFails(buildBatch({ lockAppointmentId: 'appt-other' }).commit());
    await assertFails(buildBatch({ lockClinicId: 'suraksha' }).commit());
    await assertFails(buildBatch({ apptLockHash: wrongLockHash }).commit());
    await assertFails(buildBatch({ verifyPii: true }).commit());

    // Valid fully linked 5-document atomic batch succeeds
    await assertSucceeds(buildBatch().commit());
  });
});



