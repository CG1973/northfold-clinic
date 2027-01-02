import { useCallback, useEffect, useState } from 'react';
import { doc, serverTimestamp, setDoc } from 'firebase/firestore';
import QRCode from 'qrcode';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Loader2,
  Printer,
  RefreshCw,
  Save,
} from 'lucide-react';
import { writeAuditLog } from '../lib/bookingService';
import { isLegacySurakshaClinic } from '../lib/clinicConfig';
import { resolveClinicCollectionPaths } from '../lib/clinicCollectionPaths';
import { CLINIC_INFO } from '../lib/clinicData';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import { downloadQrPosterPdf } from '../lib/pdfService';
import type { Clinic, ClinicSettings, Language } from '../types';

interface Props {
  clinic?: Clinic;
  settings: ClinicSettings | null;
  lang: Language;
  adminUid: string;
  adminEmail: string | null | undefined;
  onRefresh: () => Promise<void>;
}

type UrlCategory =
  | 'empty'
  | 'invalid'
  | 'preview'
  | 'insecure'
  | 'firebase-hosting'
  | 'custom-https';

interface HostingProbeState {
  url: string;
  checking: boolean;
  live: boolean | null;
  status: number | null;
}

const DEFAULT_FIREBASE_HOSTING_URL = 'https://stunning-mantis-r3zd3.web.app';
const DEFAULT_LIVE_BOOKING_URL = 'https://northfold-clinic.vercel.app';

function isTemporaryPreviewHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return (
    h === 'localhost' ||
    h === '127.0.0.1' ||
    h === '0.0.0.0' ||
    h.endsWith('.run.app') ||
    h.endsWith('.webcontainer.io') ||
    h.endsWith('.stackblitz.io') ||
    h.endsWith('.gitpod.io') ||
    h.endsWith('.repl.co') ||
    h.startsWith('ais-dev-') ||
    h.startsWith('ais-pre-')
  );
}

function classifyBookingUrl(raw: string): { category: UrlCategory; origin: string; url: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { category: 'empty', origin: '', url: '' };

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { category: 'invalid', origin: '', url: '' };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { category: 'invalid', origin: '', url: '' };
  }

  const hostname = parsed.hostname.toLowerCase();
  if (isTemporaryPreviewHost(hostname)) {
    return { category: 'preview', origin: '', url: '' };
  }

  if (parsed.protocol !== 'https:') {
    return { category: 'insecure', origin: '', url: '' };
  }

  const isFirebaseHosting =
    /^[a-z0-9-]+\.web\.app$/.test(hostname) || /^[a-z0-9-]+\.firebaseapp\.com$/.test(hostname);

  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  const canonicalUrl = cleanPath && cleanPath !== '/' ? `${parsed.origin}${cleanPath}` : parsed.origin;

  return {
    category: isFirebaseHosting ? 'firebase-hosting' : 'custom-https',
    origin: parsed.origin,
    url: canonicalUrl,
  };
}

export function AdminQrTab({ clinic, settings, lang, adminUid, adminEmail, onRefresh }: Props) {
  const isLegacy = !clinic || isLegacySurakshaClinic(clinic);
  const paths = resolveClinicCollectionPaths(clinic);

  const displayInfo = isLegacy
    ? {
        name: CLINIC_INFO.clinicName,
        nameBn: CLINIC_INFO.clinicNameBn,
        address: CLINIC_INFO.address,
        addressBn: CLINIC_INFO.addressBn,
        phone: CLINIC_INFO.appointmentPhone,
        medicinePhone: CLINIC_INFO.medicinePhone,
        hours: CLINIC_INFO.hours,
        weeklyHoliday: CLINIC_INFO.weeklyHoliday,
        filePrefix: 'Surokkha',
        defaultPathSuffix: '',
      }
    : {
        name: clinic.name,
        nameBn: clinic.nameBn || clinic.name,
        address: clinic.address || '',
        addressBn: clinic.addressBn || clinic.address || '',
        phone: clinic.phone || '',
        medicinePhone: clinic.medicinePhone || '',
        hours: clinic.openingHours || '',
        weeklyHoliday: 'Sunday',
        filePrefix: clinic.name.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '') || clinic.slug,
        defaultPathSuffix: `/${clinic.slug}`,
      };

  const savedRawUrl = settings?.publicBookingUrl?.trim() || '';
  const savedClass = classifyBookingUrl(savedRawUrl);
  const savedIsTemporaryPreview = savedClass.category === 'preview';

  const currentWindowOrigin =
    typeof window !== 'undefined' ? window.location.origin : '';
  const currentWindowClass = classifyBookingUrl(currentWindowOrigin);
  const currentLiveOrigin =
    currentWindowClass.category === 'firebase-hosting' ||
    currentWindowClass.category === 'custom-https'
      ? currentWindowClass.origin
      : '';

  const defaultBookingUrl = `${currentLiveOrigin || DEFAULT_LIVE_BOOKING_URL}${displayInfo.defaultPathSuffix}`;

  const initialBookingUrl =
    savedRawUrl &&
    !savedIsTemporaryPreview &&
    savedClass.origin !== DEFAULT_FIREBASE_HOSTING_URL
      ? savedClass.url
      : defaultBookingUrl;

  const [bookingUrl, setBookingUrl] = useState(initialBookingUrl);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copied, setCopied] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [probe, setProbe] = useState<HostingProbeState>({
    url: '',
    checking: false,
    live: null,
    status: null,
  });

  const { category, origin: patientPortalOrigin, url: patientPortalQrUrl } = classifyBookingUrl(bookingUrl);
  const isFirebaseHosting = category === 'firebase-hosting';
  const isProductionCandidate = category === 'firebase-hosting' || category === 'custom-https';

  const checkHostingStatus = useCallback(async (targetOrigin: string) => {
    if (typeof window !== 'undefined' && window.location.origin === targetOrigin) {
      setProbe({ url: targetOrigin, checking: false, live: true, status: 200 });
      return;
    }
    setProbe({ url: targetOrigin, checking: true, live: null, status: null });
    try {
      const res = await fetch(`/api/hosting-status?url=${encodeURIComponent(targetOrigin)}`);
      const contentType = res.headers.get('content-type') || '';
      if (!res.ok || !contentType.includes('application/json')) {
        setProbe({ url: targetOrigin, checking: false, live: null, status: res.ok ? null : res.status });
        return;
      }
      const data = (await res.json()) as { live: boolean | null; status: number | null };
      setProbe({
        url: targetOrigin,
        checking: false,
        live: data.live,
        status: data.status,
      });
    } catch {
      setProbe({ url: targetOrigin, checking: false, live: null, status: null });
    }
  }, []);

  useEffect(() => {
    if (isFirebaseHosting && patientPortalOrigin) {
      checkHostingStatus(patientPortalOrigin);
    } else {
      setProbe({ url: '', checking: false, live: null, status: null });
    }
  }, [isFirebaseHosting, patientPortalOrigin, checkHostingStatus]);

  const probeMatchesCurrent = probe.url === patientPortalOrigin;
  const hostingNotDeployed = isFirebaseHosting && probeMatchesCurrent && !probe.checking && probe.live === false;
  const hostingVerifiedLive = isFirebaseHosting && probeMatchesCurrent && !probe.checking && probe.live === true;
  const hostingCheckUnknown = isFirebaseHosting && probeMatchesCurrent && !probe.checking && probe.live === null;

  const canGenerateQr =
    (category === 'custom-https' && Boolean(patientPortalQrUrl)) ||
    (isFirebaseHosting && hostingVerifiedLive);

  useEffect(() => {
    if (!canGenerateQr || !patientPortalQrUrl) {
      setQrDataUrl('');
      return;
    }
    QRCode.toDataURL(patientPortalQrUrl, {
      width: 600,
      margin: 2,
      color: { dark: '#0B3B66', light: '#FFFFFF' },
      errorCorrectionLevel: 'H',
    })
      .then(setQrDataUrl)
      .catch(() => setQrDataUrl(''));
  }, [canGenerateQr, patientPortalQrUrl]);

  async function handleCopy() {
    if (!patientPortalQrUrl) return;
    try {
      await navigator.clipboard.writeText(patientPortalQrUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard restriction
    }
  }

  async function handleSaveUrl() {
    setSaveError(null);
    if (!canGenerateQr || !patientPortalQrUrl) {
      setSaveError(
        lang === 'bn'
          ? `স্থায়ী QR কোড সংরক্ষণ করার আগে একটি লাইভ https:// URL (যেমন ${defaultBookingUrl}) প্রয়োজন।`
          : `A live https:// URL (such as ${defaultBookingUrl}) is required before saving the permanent QR URL.`
      );
      return;
    }
    setSaving(true);
    try {
      if (isLegacy) {
        await setDoc(doc(db, paths.settings, paths.settingsDocId), {
          ...CLINIC_INFO,
          ...(settings || {}),
          publicBookingUrl: patientPortalQrUrl,
          initialized: true,
          updatedAt: serverTimestamp(),
        });
      } else {
        const safeName = (settings?.clinicName || displayInfo.name || 'Clinic').slice(0, 160);
        const safeNameBn = (settings?.clinicNameBn || displayInfo.nameBn || safeName).slice(0, 180);
        const safeAddr = (settings?.address || displayInfo.address || 'Clinic Address').padEnd(4, ' ').slice(0, 240);
        const safeAddrBn = (settings?.addressBn || displayInfo.addressBn || safeAddr).padEnd(4, ' ').slice(0, 280);
        const rawApptPhone = (settings?.appointmentPhone || displayInfo.phone || '00000000').trim();
        const safeApptPhone = rawApptPhone.length >= 8 ? rawApptPhone.slice(0, 20) : '00000000';
        const rawMedPhone = (settings?.medicinePhone || displayInfo.medicinePhone || safeApptPhone).trim();
        const safeMedPhone = rawMedPhone.length >= 8 ? rawMedPhone.slice(0, 20) : safeApptPhone;
        const rawHours = (settings?.hours || displayInfo.hours || 'Open Daily').trim();
        const safeHours = rawHours.length >= 4 ? rawHours.slice(0, 80) : 'Open Daily';
        const rawHoliday = (settings?.weeklyHoliday || displayInfo.weeklyHoliday || 'Sunday').trim();
        const safeHoliday = rawHoliday.length >= 3 ? rawHoliday.slice(0, 40) : 'Sunday';

        await setDoc(doc(db, paths.settings, paths.settingsDocId), {
          clinicId: paths.clinicId,
          clinicName: safeName,
          clinicNameBn: safeNameBn,
          address: safeAddr,
          addressBn: safeAddrBn,
          appointmentPhone: safeApptPhone,
          medicinePhone: safeMedPhone,
          hours: safeHours,
          weeklyHoliday: safeHoliday,
          publicBookingUrl: patientPortalQrUrl,
          initialized: true,
          updatedAt: serverTimestamp(),
        });
      }

      await writeAuditLog(
        adminUid,
        adminEmail,
        'UPDATE_QR_URL',
        'clinic_settings',
        paths.settingsDocId,
        `Updated permanent clinic QR booking URL to ${patientPortalQrUrl}.`,
        clinic
      );
      setBookingUrl(patientPortalQrUrl);
      await onRefresh();
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 2000);
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.WRITE, `${paths.settings}/${paths.settingsDocId}`);
      } catch (f) {
        setSaveError(f instanceof Error ? f.message : 'Failed to save QR URL.');
      }
    } finally {
      setSaving(false);
    }
  }

  function handleDownloadPng() {
    if (!qrDataUrl || !canGenerateQr) return;
    const a = document.createElement('a');
    a.href = qrDataUrl;
    a.download = `${displayInfo.filePrefix}-Clinic-QR.png`;
    a.click();
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4 no-print">
        <div>
          <h2 className="text-lg font-bold text-[#0F2238]">
            {lang === 'bn'
              ? `${displayInfo.nameBn} — স্থায়ী QR কোড`
              : `${displayInfo.name} — Permanent QR Code`}
          </h2>
          <p className="text-sm text-slate-600 leading-relaxed mt-1">
            {lang === 'bn'
              ? 'রোগীরা এই QR কোড স্ক্যান করলে সরাসরি এই ক্লিনিকের ডাক্তারদের তালিকা খুলবে, নাম ও মোবাইল নম্বর দিয়ে সাথে সাথে সিরিয়াল নম্বর পাবে।'
              : 'Patients scan this permanent QR code to open this clinic’s doctor directory directly, enter their name & phone, and get an instant serial number.'}
          </p>
        </div>

        {savedIsTemporaryPreview && (
          <div className="p-3 rounded-lg bg-amber-50 border border-amber-300 text-amber-950 text-xs flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
            <span>
              {lang === 'bn'
                ? `পূর্বে সংরক্ষিত URL (${savedRawUrl}) একটি অস্থায়ী প্রিভিউ লিঙ্ক। অনুগ্রহ করে আসল লাইভ URL (${defaultBookingUrl}) সেভ করুন।`
                : `The previously saved URL (${savedRawUrl}) is a temporary preview link. Please save the live URL (${defaultBookingUrl}).`}
            </span>
          </div>
        )}

        <div>
          <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
            <label htmlFor="qr-booking-url" className="block text-xs font-semibold text-slate-700">
              {lang === 'bn'
                ? 'লাইভ বুকিং ওয়েবসাইট URL (Vercel / Custom / Firebase)'
                : 'Live Booking Website URL (Vercel / Custom / Firebase)'}
            </label>
            {bookingUrl.trim() !== defaultBookingUrl && (
              <button
                type="button"
                onClick={() => {
                  setBookingUrl(defaultBookingUrl);
                  setSaveError(null);
                }}
                className="text-[11px] font-semibold text-[#0B3B66] hover:underline"
              >
                {lang === 'bn' ? 'লাইভ সাইট URL বসান' : 'Use Live Site URL'}
              </button>
            )}
          </div>
          <div className="flex gap-2">
            <input
              id="qr-booking-url"
              type="url"
              value={bookingUrl}
              onChange={(e) => {
                setBookingUrl(e.target.value);
                setSaveError(null);
              }}
              placeholder={defaultBookingUrl}
              className="flex-1 min-h-[44px] px-3 rounded-lg border border-slate-300 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-[#0B3B66]"
            />
            <button
              type="button"
              disabled={saving || !canGenerateQr}
              onClick={handleSaveUrl}
              className="min-h-[44px] px-4 rounded-lg bg-[#0B3B66] text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              <span>
                {savedNotice
                  ? lang === 'bn'
                    ? 'সংরক্ষিত'
                    : 'Saved'
                  : lang === 'bn'
                  ? 'সংরক্ষণ'
                  : 'Save'}
              </span>
            </button>
          </div>

          {saveError && (
            <div className="mt-2.5 p-2.5 rounded-lg bg-red-50 border border-red-200 text-red-800 text-xs flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{saveError}</span>
            </div>
          )}

          {category === 'preview' && (
            <div className="mt-2.5 p-3 rounded-lg bg-red-50 border border-red-200 text-red-900 text-xs flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-bold">
                  {lang === 'bn'
                    ? 'অস্থায়ী প্রিভিউ / Localhost URL গ্রহণযোগ্য নয়'
                    : 'Temporary Preview / Localhost URL Blocked'}
                </p>
                <p>
                  {lang === 'bn'
                    ? `অস্থায়ী প্রিভিউ লিঙ্ক স্থায়ী QR কোডের জন্য ব্যবহার করা যাবে না। লাইভ URL (${defaultBookingUrl}) ব্যবহার করুন।`
                    : `Temporary preview links and localhost cannot be used for permanent QR codes. Use ${defaultBookingUrl}.`}
                </p>
              </div>
            </div>
          )}

          {category === 'insecure' && (
            <div className="mt-2.5 p-3 rounded-lg bg-red-50 border border-red-200 text-red-900 text-xs flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                {lang === 'bn'
                  ? 'স্থায়ী ক্লিনিক QR কোডের জন্য নিরাপদ https:// URL ব্যবহার করা বাধ্যতামূলক।'
                  : 'An https:// production URL is required for the permanent clinic QR code.'}
              </span>
            </div>
          )}

          {isFirebaseHosting && probeMatchesCurrent && probe.checking && (
            <div className="mt-2.5 p-3 rounded-lg bg-[#F4F8FC] border border-[#CFE0F2] text-[#0B3B66] text-xs flex items-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin shrink-0" />
              <span>
                {lang === 'bn'
                  ? 'Firebase Hosting ডিপ্লয়মেন্ট যাচাই করা হচ্ছে...'
                  : 'Checking whether Firebase Hosting is live...'}
              </span>
            </div>
          )}

          {hostingNotDeployed && (
            <div className="mt-2.5 p-3.5 rounded-lg bg-amber-50 border border-amber-300 text-amber-950 text-xs space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
                  <p className="leading-relaxed">
                    {lang === 'bn'
                      ? `${patientPortalOrigin} এখনো লাইভ নয়। নিচে ক্লিক করে লাইভ Vercel URL ব্যবহার করুন।`
                      : `${patientPortalOrigin} is not deployed yet. Click below to use your live Vercel URL.`}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => checkHostingStatus(patientPortalOrigin)}
                  className="shrink-0 min-h-[32px] px-2.5 rounded border border-amber-400 bg-white text-[11px] font-semibold text-amber-900 hover:bg-amber-100 inline-flex items-center gap-1"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>{lang === 'bn' ? 'আবার যাচাই' : 'Re-check'}</span>
                </button>
              </div>
              <button
                type="button"
                onClick={() => {
                  setBookingUrl(defaultBookingUrl);
                  setSaveError(null);
                }}
                className="min-h-[34px] px-3 rounded-lg bg-[#0B3B66] text-white text-xs font-semibold hover:bg-[#0E4D85]"
              >
                {lang === 'bn'
                  ? `লাইভ সাইট (${defaultBookingUrl}) দিয়ে QR চালু করুন`
                  : `Use Live Site (${defaultBookingUrl})`}
              </button>
            </div>
          )}

          {hostingCheckUnknown && (
            <div className="mt-2.5 p-3 rounded-lg bg-amber-50 border border-amber-300 text-amber-950 text-xs flex flex-col gap-2">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
                  <span>
                    {lang === 'bn'
                      ? `এই পরিবেশে স্বয়ংক্রিয় Firebase Hosting যাচাই API চালু নেই। আপনার সাইটটি যদি Vercel-এ (${defaultBookingUrl}) লাইভ থাকে, নিচের বাটনে ক্লিক করলেই সাথে সাথে QR কোড চালু হয়ে যাবে।`
                      : `Automatic Firebase Hosting probe is unavailable in this environment. If your site is live on Vercel (${defaultBookingUrl}), click below to generate your QR code immediately.`}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => checkHostingStatus(patientPortalOrigin)}
                  className="shrink-0 min-h-[32px] px-2.5 rounded border border-amber-400 bg-white text-[11px] font-semibold text-amber-900 hover:bg-amber-100 inline-flex items-center gap-1"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>{lang === 'bn' ? 'আবার যাচাই' : 'Re-check'}</span>
                </button>
              </div>
              <button
                type="button"
                onClick={() => {
                  setBookingUrl(defaultBookingUrl);
                  setSaveError(null);
                }}
                className="self-start min-h-[34px] px-3 rounded-lg bg-[#0B3B66] text-white text-xs font-semibold hover:bg-[#0E4D85]"
              >
                {lang === 'bn'
                  ? `লাইভ সাইট (${defaultBookingUrl}) দিয়ে QR চালু করুন`
                  : `Use Live Site (${defaultBookingUrl})`}
              </button>
            </div>
          )}

          {hostingVerifiedLive && (
            <div className="mt-2.5 p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 text-[#15803D]" />
              <span>
                {lang === 'bn'
                  ? `লাইভ সাইট নিশ্চিত হয়েছে (${patientPortalQrUrl})। আপনার স্থায়ী QR কোড প্রিন্ট ও ব্যবহারের জন্য প্রস্তুত।`
                  : `Live site verified at ${patientPortalQrUrl}. Your permanent QR Code is ready to download and print.`}
              </span>
            </div>
          )}

          {category === 'custom-https' && (
            <div className="mt-2.5 p-3 rounded-lg bg-[#F4F8FC] border border-[#CFE0F2] text-[#0B3B66] text-xs flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                {lang === 'bn'
                  ? 'লাইভ HTTPS লিঙ্ক প্রস্তুত। প্রিন্ট করার আগে ফোনের ক্যামেরায় স্ক্যান করে নিশ্চিত হন যে সাইটটি সরাসরি খুলছে।'
                  : 'Live HTTPS URL ready. Test-scan the QR code on a phone before printing final posters.'}
              </span>
            </div>
          )}
        </div>

        <div className="flex flex-wrap gap-2.5 pt-2">
          <button
            type="button"
            disabled={!isProductionCandidate || !patientPortalQrUrl}
            onClick={handleCopy}
            className="min-h-[44px] px-4 rounded-lg border border-slate-300 bg-white text-sm font-semibold text-[#0F2238] hover:bg-slate-50 inline-flex items-center gap-2 disabled:opacity-50"
          >
            {copied ? <Check className="w-4 h-4 text-[#15803D]" /> : <Copy className="w-4 h-4" />}
            <span>
              {copied
                ? lang === 'bn'
                  ? 'কপি হয়েছে'
                  : 'Copied'
                : lang === 'bn'
                ? 'URL কপি'
                : 'Copy URL'}
            </span>
          </button>
          <button
            type="button"
            disabled={!qrDataUrl || !canGenerateQr}
            onClick={handleDownloadPng}
            className="min-h-[44px] px-4 rounded-lg bg-[#0B3B66] text-white text-sm font-semibold hover:bg-[#0E4D85] inline-flex items-center gap-2 disabled:opacity-50"
          >
            <Download className="w-4 h-4" />
            <span>{lang === 'bn' ? 'QR PNG ডাউনলোড' : 'Download QR Code (PNG)'}</span>
          </button>
          <button
            type="button"
            disabled={!qrDataUrl || !canGenerateQr}
            onClick={() => downloadQrPosterPdf(patientPortalQrUrl, qrDataUrl, clinic)}
            className="min-h-[44px] px-4 rounded-lg bg-[#15803D] text-white text-sm font-semibold hover:bg-[#166534] inline-flex items-center gap-2 disabled:opacity-50"
          >
            <Download className="w-4 h-4" />
            <span>{lang === 'bn' ? 'PDF পোস্টার ডাউনলোড' : 'Download Poster PDF'}</span>
          </button>
          <button
            type="button"
            disabled={!qrDataUrl || !canGenerateQr}
            onClick={() => window.print()}
            className="min-h-[44px] px-4 rounded-lg border border-slate-300 bg-white text-[#0F2238] text-sm font-semibold hover:bg-slate-50 inline-flex items-center gap-2 disabled:opacity-50"
          >
            <Printer className="w-4 h-4" />
            <span>{lang === 'bn' ? 'QR কোড প্রিন্ট' : 'Print QR Code'}</span>
          </button>
        </div>
      </div>

      {/* Printable Clinic Poster Preview */}
      <div className="print-sheet bg-white border-2 border-[#0B3B66] rounded-xl overflow-hidden flex flex-col items-center text-center">
        <div className="w-full bg-[#0B3B66] text-white px-6 py-5">
          <h3 className="text-xl font-bold leading-snug">{displayInfo.name}</h3>
          {displayInfo.nameBn && displayInfo.nameBn !== displayInfo.name && (
            <p className="text-xs text-[#DCEBF8] mt-1">{displayInfo.nameBn}</p>
          )}
        </div>
        <div className="p-6 sm:p-8 flex flex-col items-center space-y-4">
          <p className="text-base sm:text-lg font-bold text-[#0B3B66]">
            Scan QR Code to Book Appointment
          </p>
          <p className="text-sm font-semibold text-slate-700 -mt-2">
            অ্যাপয়েন্টমেন্ট বুক করতে QR কোড স্ক্যান করুন
          </p>

          <div className="p-4 rounded-xl border-2 border-[#0B3B66] bg-white">
            {canGenerateQr && qrDataUrl ? (
              <img
                src={qrDataUrl}
                alt={`${displayInfo.name} Permanent Booking QR Code`}
                className="w-56 h-56 object-contain"
              />
            ) : (
              <div className="w-56 h-56 bg-[#F4F8FC] flex flex-col items-center justify-center px-4 text-center space-y-2">
                {probe.checking ? (
                  <>
                    <Loader2 className="w-6 h-6 text-[#0B3B66] animate-spin" />
                    <span className="text-xs text-slate-600">
                      {lang === 'bn' ? 'Hosting যাচাই হচ্ছে...' : 'Checking Hosting status...'}
                    </span>
                  </>
                ) : (
                  <>
                    <AlertCircle className="w-7 h-7 text-amber-600" />
                    <span className="text-xs font-bold text-[#0F2238]">
                      {lang === 'bn' ? 'লাইভ HTTPS URL দিন' : 'Enter Live HTTPS URL'}
                    </span>
                    <span className="text-[11px] text-slate-600 leading-relaxed">
                      {lang === 'bn'
                        ? `লাইভ URL নিশ্চিত হলে এখানে QR কোড দেখা যাবে।`
                        : `QR code will appear once a live HTTPS URL is selected.`}
                    </span>
                  </>
                )}
              </div>
            )}
          </div>

          <div className="space-y-1 text-sm">
            {displayInfo.phone && (
              <p className="font-bold text-[#0F2238] tabular-nums">
                Appointment Helpline: {displayInfo.phone}
              </p>
            )}
            {(displayInfo.medicinePhone || displayInfo.hours) && (
              <p className="text-xs text-slate-600 tabular-nums">
                {[
                  displayInfo.medicinePhone ? `Medicine Shop: ${displayInfo.medicinePhone}` : '',
                  displayInfo.hours ? `${displayInfo.hours}${isLegacy ? ' (Closed Sunday)' : ''}` : '',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            )}
            {displayInfo.address && (
              <p className="text-xs font-medium text-slate-700 pt-1">{displayInfo.address}</p>
            )}
          </div>
          <p className="text-[11px] font-mono text-slate-500 break-all max-w-xs">
            {canGenerateQr ? patientPortalQrUrl : defaultBookingUrl}
          </p>
        </div>
      </div>
    </div>
  );
}
