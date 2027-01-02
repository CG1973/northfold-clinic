import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import { writeAuditLog } from './bookingService';
import { resolveClinicCollectionPaths } from './clinicCollectionPaths';
import { generateSafeId } from './crypto';
import { db } from './firebase';
import type { Clinic, Doctor } from '../types';

export interface TenantDoctorInput {
  doctorId?: string;
  name: string;
  nameBn?: string;
  specialty: string;
  specialtyBn?: string;
  qualifications: string;
  professionalDetails?: string;
  professionalDetailsBn?: string;
  attachedHospital?: string;
  attachedHospitalBn?: string;
  chamberSummary?: string;
  chamberSummaryBn?: string;
  displayOrder?: number;
  isActive?: boolean;
  consultationFee?: number;
  showFeeToPatients?: boolean;
}

const SAFE_DOCTOR_ID_PATTERN = /^[a-zA-Z0-9_-]{1,180}$/;

function sanitizeDoctorId(raw: string | undefined): string {
  const cleaned = (raw || '').trim().replace(/[^a-zA-Z0-9_-]/g, '-');
  if (cleaned && SAFE_DOCTOR_ID_PATTERN.test(cleaned)) {
    return cleaned;
  }
  return generateSafeId('doc');
}

function clampString(val: string | undefined, maxLen: number): string {
  return (val || '').trim().slice(0, maxLen);
}

/**
 * Pure builder for a doctor document strictly matching `firestore.rules`:
 * - Tenant clinics (`/clinics/{clinicId}/doctors/{doctorId}`): includes `clinicId`
 *   and matches `isValidTenantDoctor(data, clinicId)`.
 * - Legacy Suraksha root (`/doctors/{doctorId}`): omits `clinicId` and matches `isValidDoctor(data)`.
 */
export function buildTenantDoctorPayload(
  clinic: Pick<Clinic, 'clinicId' | 'slug' | 'isLegacyRoot'>,
  input: TenantDoctorInput,
  mode: 'create' | 'update',
  timestamp: unknown = serverTimestamp()
): { doctorId: string; payload: Record<string, unknown> } {
  const paths = resolveClinicCollectionPaths(clinic);
  const doctorId = sanitizeDoctorId(input.doctorId);

  const name = clampString(input.name, 140);
  if (name.length < 2) {
    throw new Error('Doctor name must be at least 2 characters.');
  }
  const nameBn = clampString(input.nameBn, 160) || name.slice(0, 160);
  if (nameBn.length < 2) {
    throw new Error('Doctor name (Bengali) must be at least 2 characters.');
  }

  const specialty = clampString(input.specialty, 120);
  if (specialty.length < 2) {
    throw new Error('Specialty must be at least 2 characters (e.g. Medicine, Cardiology).');
  }
  const specialtyBn = clampString(input.specialtyBn, 140) || specialty.slice(0, 140);

  const qualifications = clampString(input.qualifications, 240);
  if (qualifications.length < 2) {
    throw new Error('Qualifications must be at least 2 characters (e.g. MBBS, MD).');
  }

  const displayOrderRaw = Number(input.displayOrder);
  const displayOrder = Number.isFinite(displayOrderRaw)
    ? Math.max(0, Math.min(999, Math.floor(displayOrderRaw)))
    : 1;

  const payload: Record<string, unknown> = {
    ...(paths.isLegacyRoot ? {} : { clinicId: paths.clinicId }),
    doctorId,
    name,
    nameBn,
    specialty,
    specialtyBn,
    qualifications,
    displayOrder,
    isActive: input.isActive !== false,
    ...(mode === 'create' ? { createdAt: timestamp } : {}),
    updatedAt: timestamp,
  };

  const professionalDetails = clampString(input.professionalDetails, 360);
  const professionalDetailsBn = clampString(input.professionalDetailsBn, 400);
  const attachedHospital = clampString(input.attachedHospital, 200);
  const attachedHospitalBn = clampString(input.attachedHospitalBn, 240);
  const chamberSummary = clampString(input.chamberSummary, 240);
  const chamberSummaryBn = clampString(input.chamberSummaryBn, 280);

  if (professionalDetails) payload.professionalDetails = professionalDetails;
  if (professionalDetailsBn) payload.professionalDetailsBn = professionalDetailsBn;
  if (attachedHospital) payload.attachedHospital = attachedHospital;
  if (attachedHospitalBn) payload.attachedHospitalBn = attachedHospitalBn;
  if (chamberSummary) payload.chamberSummary = chamberSummary;
  if (chamberSummaryBn) payload.chamberSummaryBn = chamberSummaryBn;

  if (input.consultationFee !== undefined && Number.isFinite(Number(input.consultationFee))) {
    const fee = Math.max(0, Math.min(100000, Math.round(Number(input.consultationFee) * 100) / 100));
    payload.consultationFee = fee;
  }
  if (typeof input.showFeeToPatients === 'boolean') {
    payload.showFeeToPatients = input.showFeeToPatients;
  }

  return { doctorId, payload };
}

export function extractTenantDoctorErrorMessage(err: unknown, clinicId: string): string {
  const code =
    err && typeof err === 'object' && 'code' in err && typeof (err as { code?: unknown }).code === 'string'
      ? (err as { code: string }).code.replace(/^firestore\//, '')
      : '';
  const raw = err instanceof Error ? err.message : String(err);
  if (code === 'permission-denied' || raw.toLowerCase().includes('permission')) {
    return `Permission denied for "${clinicId}". Make sure this clinic is registered in /master and your account is assigned as its Owner/Admin (with verified email).`;
  }
  return raw || 'Unexpected Firestore error.';
}

export async function listClinicDoctors(
  clinic: Pick<Clinic, 'clinicId' | 'slug' | 'isLegacyRoot'>
): Promise<Doctor[]> {
  const paths = resolveClinicCollectionPaths(clinic);
  const snap = await getDocs(collection(db, paths.doctors));
  return snap.docs
    .map((d) => d.data() as Doctor)
    .sort((a, b) => (a.displayOrder ?? 999) - (b.displayOrder ?? 999) || a.name.localeCompare(b.name));
}

export async function saveClinicDoctor(
  clinic: Pick<Clinic, 'clinicId' | 'slug' | 'isLegacyRoot'>,
  input: TenantDoctorInput,
  actorUid: string,
  actorEmail: string | null | undefined
): Promise<{ doctorId: string; created: boolean }> {
  const paths = resolveClinicCollectionPaths(clinic);
  const tentativeId = sanitizeDoctorId(input.doctorId);
  const ref = doc(db, paths.doctors, tentativeId);
  const existingSnap = await getDoc(ref);
  const created = !existingSnap.exists();

  const { doctorId, payload } = buildTenantDoctorPayload(
    clinic,
    { ...input, doctorId: tentativeId },
    created ? 'create' : 'update'
  );

  if (created) {
    await setDoc(ref, payload);
  } else {
    await updateDoc(ref, payload);
  }

  await writeAuditLog(
    actorUid,
    actorEmail,
    created ? 'ADD_DOCTOR' : 'EDIT_DOCTOR',
    'doctor',
    doctorId,
    `${created ? 'Added' : 'Updated'} doctor ${String(payload.name)} (${String(payload.specialty)}).`,
    clinic
  );

  return { doctorId, created };
}

export async function toggleClinicDoctorActive(
  clinic: Pick<Clinic, 'clinicId' | 'slug' | 'isLegacyRoot'>,
  doctor: Doctor,
  actorUid: string,
  actorEmail: string | null | undefined
): Promise<boolean> {
  const paths = resolveClinicCollectionPaths(clinic);
  const nextActive = !doctor.isActive;
  const ref = doc(db, paths.doctors, doctor.doctorId);
  await updateDoc(ref, {
    isActive: nextActive,
    updatedAt: serverTimestamp(),
  });

  await writeAuditLog(
    actorUid,
    actorEmail,
    'TOGGLE_DOCTOR_STATUS',
    'doctor',
    doctor.doctorId,
    `Set ${doctor.name} to ${nextActive ? 'active' : 'inactive'}.`,
    clinic
  );

  return nextActive;
}

export async function deleteClinicDoctor(
  clinic: Pick<Clinic, 'clinicId' | 'slug' | 'isLegacyRoot'>,
  doctor: Doctor,
  actorUid: string,
  actorEmail: string | null | undefined
): Promise<void> {
  const paths = resolveClinicCollectionPaths(clinic);
  await deleteDoc(doc(db, paths.doctors, doctor.doctorId));
  await writeAuditLog(
    actorUid,
    actorEmail,
    'DELETE_DOCTOR',
    'doctor',
    doctor.doctorId,
    `Deleted doctor ${doctor.name} (${doctor.specialty}).`,
    clinic
  );
}
