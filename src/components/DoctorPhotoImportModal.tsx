import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
} from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FileText,
  Images,
  Pencil,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  detectBatchDuplicates,
  getSafeAutoSelectedDraftIds,
  processBulkDoctorFiles,
  type BulkDoctorCandidate,
  type SourceDocumentText,
} from '../lib/bulkDoctorImportService';
import {
  validateDoctorImportFile,
  type ImportFieldKey,
  type OcrProgressUpdate,
} from '../lib/doctorOcrService';
import type {
  DoctorPhotoImportDraft,
  OcrFieldConfidence,
} from '../lib/saasServiceInterfaces';
import type { Clinic, Doctor, Language } from '../types';

type ModalStep = 'capture' | 'processing' | 'review';

interface Props {
  clinic: Clinic;
  existingDoctors: Doctor[];
  lang: Language;
  onClose: () => void;
  onConfirmDrafts: (drafts: DoctorPhotoImportDraft[]) => void;
}

const WEEKDAY_SHORT_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const WEEKDAY_SHORT_BN = ['রবি', 'সোম', 'মঙ্গল', 'বুধ', 'বৃহঃ', 'শুক্র', 'শনি'] as const;

function formatDaysCompact(days: number[], lang: Language): string {
  if (!days.length) return '—';
  const labels = lang === 'bn' ? WEEKDAY_SHORT_BN : WEEKDAY_SHORT_EN;
  return days
    .filter((d) => d >= 0 && d <= 6)
    .map((d) => labels[d])
    .join(', ');
}

function confidenceTone(conf: OcrFieldConfidence): string {
  if (conf === 'low') return 'border-orange-400 bg-orange-50/50';
  if (conf === 'medium') return 'border-amber-400 bg-amber-50/40';
  if (conf === 'missing') return 'border-slate-300 bg-slate-50/70';
  return 'border-slate-300 bg-white';
}

function splitList(raw: string): string[] {
  return raw
    .split(/\r?\n|,/)
    .map((v) => v.trim())
    .filter(Boolean);
}

function splitLines(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((v) => v.trim())
    .filter(Boolean);
}

function recomputeCandidateMeta(cand: BulkDoctorCandidate): BulkDoctorCandidate {
  const missingCriticalFields: ImportFieldKey[] = [];
  if (!cand.draft.name.trim()) missingCriticalFields.push('name');
  if (!cand.draft.qualifications.trim()) missingCriticalFields.push('qualifications');
  if (!cand.draft.specialty.trim()) missingCriticalFields.push('specialty');

  const uncertainFields = (Object.keys(cand.fieldMeta) as ImportFieldKey[]).filter(
    (k) => cand.fieldMeta[k].confidence === 'low' || cand.fieldMeta[k].confidence === 'medium'
  );

  const needsReview =
    !cand.draft.name.trim() ||
    cand.duplicateMatches.length > 0 ||
    cand.fieldMeta.name.confidence === 'low' ||
    uncertainFields.some((k) => k === 'name');

  return {
    ...cand,
    missingCriticalFields,
    uncertainFields,
    needsReview,
  };
}

export function DoctorPhotoImportModal({
  clinic,
  existingDoctors,
  lang,
  onClose,
  onConfirmDrafts,
}: Props) {
  const [step, setStep] = useState<ModalStep>('capture');
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [progress, setProgress] = useState<OcrProgressUpdate>({
    stage: 'Preparing files...',
    progress: 0,
  });

  const [candidates, setCandidates] = useState<BulkDoctorCandidate[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [sourceTexts, setSourceTexts] = useState<SourceDocumentText[]>([]);
  const [showRawText, setShowRawText] = useState(false);
  const [totalFilesProcessed, setTotalFilesProcessed] = useState(0);
  const [totalPagesProcessed, setTotalPagesProcessed] = useState(0);

  const [editingDraftId, setEditingDraftId] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);

  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const imagesInputRef = useRef<HTMLInputElement | null>(null);
  const pdfInputRef = useRef<HTMLInputElement | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  const activeClinicName = lang === 'bn' && clinic.nameBn ? clinic.nameBn : clinic.name;
  const weekdayLabels = lang === 'bn' ? WEEKDAY_SHORT_BN : WEEKDAY_SHORT_EN;

  const editingCandidate = useMemo(
    () => candidates.find((c) => c.draftId === editingDraftId) || null,
    [candidates, editingDraftId]
  );

  const stats = useMemo(() => {
    const total = candidates.length;
    const selected = candidates.filter((c) => selectedIds.has(c.draftId)).length;
    const duplicates = candidates.filter((c) => c.duplicateMatches.length > 0).length;
    const needsReview = candidates.filter((c) => c.needsReview).length;
    const selectedWithWarnings = candidates.filter(
      (c) =>
        selectedIds.has(c.draftId) &&
        (c.needsReview || c.duplicateMatches.length > 0 || c.missingCriticalFields.length > 0)
    ).length;
    return { total, selected, duplicates, needsReview, selectedWithWarnings };
  }, [candidates, selectedIds]);

  async function processFiles(fileList: File[], append = false) {
    setError(null);
    if (!fileList.length) return;

    const validFiles: File[] = [];
    const localWarnings: string[] = [];
    for (const f of fileList) {
      const vErr = validateDoctorImportFile(f);
      if (vErr) localWarnings.push(vErr);
      else validFiles.push(f);
    }

    if (!validFiles.length) {
      setError(localWarnings[0] || 'No valid JPG, PNG, WebP, or PDF files selected.');
      return;
    }

    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setConfirmed(false);
    setProgress({ stage: 'Starting local document scan...', progress: 4 });
    setStep('processing');

    try {
      const result = await processBulkDoctorFiles({
        clinicId: clinic.clinicId,
        files: validFiles,
        existingClinicDoctors: existingDoctors,
        signal: controller.signal,
        onProgress: (u) => {
          if (!controller.signal.aborted) setProgress(u);
        },
      });

      if (controller.signal.aborted) return;

      const combinedRaw = append
        ? [...candidates, ...result.candidates]
        : result.candidates;

      // Re-run duplicate detection strictly within active clinic + combined batch
      const checked = detectBatchDuplicates(
        combinedRaw.map((c) => ({
          ...c,
          draft: { ...c.draft, clinicId: clinic.clinicId },
        })),
        existingDoctors
      );

      setCandidates(checked);
      setSourceTexts((prev) =>
        append ? [...prev, ...result.sourceTexts] : result.sourceTexts
      );
      setWarnings((prev) =>
        append
          ? [...prev, ...localWarnings, ...result.warnings]
          : [...localWarnings, ...result.warnings]
      );
      setTotalFilesProcessed((prev) =>
        append ? prev + result.totalFilesProcessed : result.totalFilesProcessed
      );
      setTotalPagesProcessed((prev) =>
        append ? prev + result.totalPagesProcessed : result.totalPagesProcessed
      );

      // Safe pre-selection: NEVER auto-select uncertain or duplicate rows
      if (append) {
        const newlySafe = getSafeAutoSelectedDraftIds(
          checked.filter((c) => result.candidates.some((nc) => nc.draftId === c.draftId))
        );
        setSelectedIds((prev) => {
          const next = new Set(prev);
          newlySafe.forEach((id) => next.add(id));
          return next;
        });
      } else {
        setSelectedIds(getSafeAutoSelectedDraftIds(checked));
      }

      setStep('review');
    } catch (err) {
      if (controller.signal.aborted) {
        setStep(candidates.length > 0 ? 'review' : 'capture');
        return;
      }
      setError(
        err instanceof Error
          ? err.message
          : 'Could not read the uploaded document. Please try a clearer photo or PDF.'
      );
      setStep(candidates.length > 0 ? 'review' : 'capture');
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
    }
  }

  function handleFileInput(e: ChangeEvent<HTMLInputElement>, append = false) {
    const files = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    if (!files.length) return;
    void processFiles(files, append);
  }

  function handleCancelProcessing() {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setStep(candidates.length > 0 ? 'review' : 'capture');
    setError(lang === 'bn' ? 'স্ক্যান বাতিল করা হয়েছে।' : 'Scan cancelled.');
  }

  function updateDraftField<K extends keyof DoctorPhotoImportDraft>(
    draftId: string,
    key: K,
    value: DoctorPhotoImportDraft[K]
  ) {
    setCandidates((prev) => {
      const updated = prev.map((cand) => {
        if (cand.draftId !== draftId) return cand;
        const nextDraft: DoctorPhotoImportDraft = {
          ...cand.draft,
          clinicId: clinic.clinicId,
          [key]: value,
        };
        const nextMeta = { ...cand.fieldMeta };
        const fieldKeyMap: Partial<Record<keyof DoctorPhotoImportDraft, ImportFieldKey>> = {
          name: 'name',
          qualifications: 'qualifications',
          specialty: 'specialty',
          weekdays: 'weekdays',
          visitingDates: 'visitingDates',
          visitingHours: 'visitingHours',
          chamberTimings: 'chamberTimings',
          consultationFee: 'consultationFee',
          maxCapacity: 'maxCapacity',
          additionalInfo: 'additionalInfo',
        };
        const metaKey = fieldKeyMap[key];
        if (metaKey) {
          const hasVal = Array.isArray(value)
            ? value.length > 0
            : Boolean(String(value || '').trim());
          nextMeta[metaKey] = hasVal
            ? { confidence: 'high', reason: 'Manually edited / verified by admin.' }
            : { confidence: 'missing', reason: 'Cleared by admin.' };
        }
        return recomputeCandidateMeta({
          ...cand,
          draft: nextDraft,
          fieldMeta: nextMeta,
        });
      });

      if (key === 'name') {
        return detectBatchDuplicates(updated, existingDoctors);
      }
      return updated;
    });
  }

  function removeDraft(draftId: string) {
    setCandidates((prev) => {
      const remaining = prev.filter((c) => c.draftId !== draftId);
      return detectBatchDuplicates(remaining, existingDoctors);
    });
    setSelectedIds((prev) => {
      const next = new Set(prev);
      next.delete(draftId);
      return next;
    });
    if (editingDraftId === draftId) setEditingDraftId(null);
  }

  function toggleSelected(draftId: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(draftId)) next.delete(draftId);
      else next.add(draftId);
      return next;
    });
  }

  function selectAll() {
    setSelectedIds(new Set(candidates.map((c) => c.draftId)));
  }

  function selectCleanOnly() {
    setSelectedIds(getSafeAutoSelectedDraftIds(candidates));
  }

  function clearSelection() {
    setSelectedIds(new Set());
  }

  function handleConfirmSelected() {
    const chosen = candidates.filter((c) => selectedIds.has(c.draftId));
    if (!chosen.length) {
      setError(
        lang === 'bn'
          ? 'অনুগ্রহ করে অন্তত একজন ডাক্তার নির্বাচন করুন।'
          : 'Please select at least one doctor to confirm.'
      );
      return;
    }
    const missingName = chosen.find((c) => !c.draft.name.trim());
    if (missingName) {
      setError(
        lang === 'bn'
          ? 'নির্বাচিত এক বা একাধিক ডাক্তারের নাম ফাঁকা আছে।'
          : 'One or more selected doctors are missing a full name. Edit or deselect them first.'
      );
      setEditingDraftId(missingName.draftId);
      return;
    }
    if (!confirmed) {
      setError(
        lang === 'bn'
          ? 'অনুগ্রহ করে নিশ্চিতকরণ বক্সটি টিক দিন।'
          : 'Please tick the verification confirmation box before confirming.'
      );
      return;
    }

    const scopedDrafts: DoctorPhotoImportDraft[] = chosen.map((c) => ({
      ...c.draft,
      draftId: c.draftId,
      clinicId: clinic.clinicId,
      name: c.draft.name.trim().slice(0, 140),
      qualifications: c.draft.qualifications.trim().slice(0, 240),
      specialty: c.draft.specialty.trim().slice(0, 120),
      visitingHours: (c.draft.visitingHours || '').trim().slice(0, 180),
      consultationFee: c.draft.consultationFee.trim().slice(0, 40),
      maxCapacity: (c.draft.maxCapacity || '').trim().slice(0, 20),
      additionalInfo: c.draft.additionalInfo.trim().slice(0, 1000),
      importedAt: new Date().toISOString(),
    }));

    onConfirmDrafts(scopedDrafts);
    onClose();
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/65 p-2 sm:p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="bulk-import-title"
    >
      {/* Hidden inputs */}
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        onChange={(e) => handleFileInput(e, step === 'review')}
        className="hidden"
        aria-label="Take photo with camera"
      />
      <input
        ref={imagesInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/bmp,image/gif"
        multiple
        onChange={(e) => handleFileInput(e, step === 'review')}
        className="hidden"
        aria-label="Upload one or more doctor list photos"
      />
      <input
        ref={pdfInputRef}
        type="file"
        accept="application/pdf,.pdf"
        multiple
        onChange={(e) => handleFileInput(e, step === 'review')}
        className="hidden"
        aria-label="Upload single or multi-page PDF"
      />

      <div className="w-full max-w-7xl bg-white rounded-2xl border border-slate-200 shadow-2xl my-auto flex flex-col max-h-[95vh] overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-4 bg-slate-50/80">
          <div>
            <h2
              id="bulk-import-title"
              className="text-lg font-bold text-[#0F2238] flex items-center gap-2"
            >
              <Upload className="w-5 h-5 text-[var(--clinic-primary,#0B3B66)] shrink-0" />
              <span>
                {lang === 'bn'
                  ? 'এক ছবি বা PDF থেকে একসাথে সব ডাক্তার যোগ করুন'
                  : 'Bulk Doctor Import (Photo or Multi-Page PDF)'}
              </span>
            </h2>
            <p className="text-xs text-slate-600 mt-0.5">
              {lang === 'bn'
                ? `সক্রিয় ক্লিনিক: ${activeClinicName} · সম্পূর্ণ ফ্রি ও লোকাল PDF + OCR (pdf.js + Tesseract.js)`
                : `Active clinic: ${activeClinicName} · Free local PDF parsing & OCR (pdfjs-dist + Tesseract.js)`}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              abortControllerRef.current?.abort();
              onClose();
            }}
            aria-label="Close bulk import modal"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-200/70"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Phase 1 Notice */}
        <div className="px-5 py-2 bg-sky-50 border-b border-sky-200 text-xs text-sky-900 flex items-start gap-2">
          <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5 text-sky-700" />
          <p className="leading-relaxed">
            {lang === 'bn'
              ? 'ফেজ ১ নিরাপত্তা: সব ফাইল কেবল আপনার ব্রাউজারেই প্রসেস হয় (কোনো পেইড AI API নেই)। নিশ্চিত করা ডাক্তাররা কেবল এই সেশনের মেমোরিতে থাকবে — Firestore-এ কোনো লেখা হবে না।'
              : 'Phase 1 safety: Documents are processed strictly inside your browser with zero paid AI APIs or server uploads. Confirmed doctors stay in clinic-scoped session memory only — zero Firestore writes.'}
          </p>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          {error && (
            <div className="rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs sm:text-sm text-red-900 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-700" />
              <span>{error}</span>
            </div>
          )}

          {warnings.length > 0 && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 space-y-1">
              {warnings.map((w, i) => (
                <p key={i} className="flex items-start gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <span>{w}</span>
                </p>
              ))}
            </div>
          )}

          {/* STEP 1: Upload / Capture */}
          {step === 'capture' && (
            <div className="space-y-6 py-2">
              <div className="text-center max-w-2xl mx-auto space-y-1.5">
                <h3 className="text-base sm:text-lg font-bold text-[#0F2238]">
                  {lang === 'bn'
                    ? 'ছাপা ডাক্তার তালিকা, ব্রোশিওর, ভিজিটিং কার্ড বা PDF আপলোড করুন'
                    : 'Upload one photo of a printed doctor list, multiple photos, or a multi-page PDF'}
                </h3>
                <p className="text-xs sm:text-sm text-slate-600">
                  {lang === 'bn'
                    ? 'সিস্টেম স্বয়ংক্রিয়ভাবে প্রতিটি ডাক্তারের তথ্য আলাদা করে পড়বে — ১০, ২০, ৫০+ ডাক্তার পর্যন্ত সমর্থিত (ছবির মানের ওপর নির্ভরশীল)।'
                    : 'Automatically detects and separates every doctor across lists, tables, and multi-column layouts (10, 20, 50+ doctors where print quality permits).'}
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 max-w-4xl mx-auto">
                <button
                  type="button"
                  onClick={() => cameraInputRef.current?.click()}
                  className="p-6 rounded-xl border-2 border-dashed border-[var(--clinic-primary,#0B3B66)]/40 bg-slate-50 hover:bg-sky-50 hover:border-[var(--clinic-primary,#0B3B66)] transition-colors flex flex-col items-center text-center gap-2.5"
                >
                  <div className="w-12 h-12 rounded-full bg-[var(--clinic-primary,#0B3B66)] text-white flex items-center justify-center">
                    <Camera className="w-6 h-6" />
                  </div>
                  <span className="text-sm font-bold text-[#0F2238]">
                    {lang === 'bn' ? 'মোবাইল ক্যামেরা' : 'Mobile Camera'}
                  </span>
                  <span className="text-xs text-slate-600">
                    {lang === 'bn'
                      ? 'ছাপা ডাক্তার তালিকা বা ভিজিটিং কার্ডের ছবি তুলুন'
                      : 'Snap a printed doctor list or single card'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => imagesInputRef.current?.click()}
                  className="p-6 rounded-xl border-2 border-dashed border-slate-300 bg-white hover:bg-slate-50 hover:border-[var(--clinic-primary,#0B3B66)] transition-colors flex flex-col items-center text-center gap-2.5"
                >
                  <div className="w-12 h-12 rounded-full bg-slate-100 text-[var(--clinic-primary,#0B3B66)] flex items-center justify-center">
                    <Images className="w-6 h-6" />
                  </div>
                  <span className="text-sm font-bold text-[#0F2238]">
                    {lang === 'bn' ? 'এক বা একাধিক ছবি' : 'Upload Photos (JPG/PNG)'}
                  </span>
                  <span className="text-xs text-slate-600">
                    {lang === 'bn'
                      ? 'একসাথে একাধিক JPG, JPEG, PNG বা WebP (সর্বোচ্চ ১০ MB/ছবি)'
                      : 'Single or multiple images (max 10 MB each)'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => pdfInputRef.current?.click()}
                  className="p-6 rounded-xl border-2 border-dashed border-slate-300 bg-white hover:bg-slate-50 hover:border-[var(--clinic-primary,#0B3B66)] transition-colors flex flex-col items-center text-center gap-2.5"
                >
                  <div className="w-12 h-12 rounded-full bg-slate-100 text-[var(--clinic-primary,#0B3B66)] flex items-center justify-center">
                    <FileText className="w-6 h-6" />
                  </div>
                  <span className="text-sm font-bold text-[#0F2238]">
                    {lang === 'bn' ? 'PDF আপলোড (একাধিক পেজ)' : 'Upload PDF (Multi-Page)'}
                  </span>
                  <span className="text-xs text-slate-600">
                    {lang === 'bn'
                      ? 'টেক্সট PDF দ্রুত পড়া হয়; স্ক্যান PDF-এ লোকাল OCR চলে'
                      : 'Direct text read + automatic OCR for scanned pages (max 25 MB)'}
                  </span>
                </button>
              </div>

              <div className="max-w-4xl mx-auto rounded-xl bg-slate-50 border border-slate-200 p-4 text-xs text-slate-700 grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <p className="font-semibold text-[#0F2238] mb-1">
                    {lang === 'bn' ? 'যে তথ্যগুলো বের করা হবে (থাকলে):' : 'Extracted fields (never invented):'}
                  </p>
                  <p className="text-slate-600 leading-relaxed">
                    Doctor full name, degrees & qualifications, speciality, visiting days, chamber dates, visiting hours, session timings, consultation fee, and maximum patient capacity (only if printed).
                  </p>
                </div>
                <div>
                  <p className="font-semibold text-[#0F2238] mb-1">
                    {lang === 'bn' ? 'নিরাপদ রিভিউ নিয়ম:' : 'Safe review rules:'}
                  </p>
                  <p className="text-slate-600 leading-relaxed">
                    Uncertain OCR entries and duplicates remain unchecked by default. Every doctor gets a separate record and is verified against this clinic only.
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* STEP 2: Processing */}
          {step === 'processing' && (
            <div className="py-10 max-w-xl mx-auto text-center space-y-5">
              <div className="w-14 h-14 mx-auto rounded-2xl bg-sky-50 border border-sky-200 flex items-center justify-center text-[var(--clinic-primary,#0B3B66)]">
                <FileText className="w-7 h-7" />
              </div>
              <div className="space-y-2">
                <p className="text-sm font-bold text-[#0F2238]">{progress.stage}</p>
                <progress
                  max={100}
                  value={progress.progress}
                  className="w-full h-3 rounded-full overflow-hidden accent-[var(--clinic-primary,#0B3B66)]"
                />
                <p className="text-xs text-slate-500 tabular-nums">
                  {progress.progress}% ·{' '}
                  {lang === 'bn'
                    ? 'বড় PDF বা স্ক্যান ছবির ক্ষেত্রে কিছুটা সময় লাগতে পারে'
                    : 'Scanned photos and large PDFs are processed locally in your browser'}
                </p>
              </div>
              <button
                type="button"
                onClick={handleCancelProcessing}
                className="min-h-[42px] px-5 rounded-lg border border-slate-300 bg-white text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                {lang === 'bn' ? 'স্ক্যান বাতিল করুন' : 'Cancel Scan'}
              </button>
            </div>
          )}

          {/* STEP 3: Bulk Review Editable Table */}
          {step === 'review' && (
            <div className="space-y-4">
              {/* Summary Metrics Strip */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    {lang === 'bn' ? 'মোট ডাক্তার শনাক্ত' : 'Total Doctors Detected'}
                  </p>
                  <p className="text-2xl font-bold text-[#0F2238] tabular-nums mt-0.5">
                    {stats.total}
                  </p>
                  <p className="text-[11px] text-slate-500 tabular-nums">
                    {totalFilesProcessed} file(s) · {totalPagesProcessed} page(s)
                  </p>
                </div>
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-emerald-800">
                    {lang === 'bn' ? 'নির্বাচিত' : 'Selected'}
                  </p>
                  <p className="text-2xl font-bold text-emerald-900 tabular-nums mt-0.5">
                    {stats.selected}
                  </p>
                  <p className="text-[11px] text-emerald-800">
                    {stats.selectedWithWarnings > 0
                      ? `${stats.selectedWithWarnings} with warnings`
                      : 'Ready for preview'}
                  </p>
                </div>
                <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-amber-800">
                    {lang === 'bn' ? 'যাচাই প্রয়োজন' : 'Needs Review'}
                  </p>
                  <p className="text-2xl font-bold text-amber-900 tabular-nums mt-0.5">
                    {stats.needsReview}
                  </p>
                  <p className="text-[11px] text-amber-800">
                    Unchecked until reviewed
                  </p>
                </div>
                <div className="rounded-xl border border-orange-200 bg-orange-50/70 p-3">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-orange-800">
                    {lang === 'bn' ? 'সম্ভাব্য ডুপ্লিকেট' : 'Duplicates'}
                  </p>
                  <p className="text-2xl font-bold text-orange-900 tabular-nums mt-0.5">
                    {stats.duplicates}
                  </p>
                  <p className="text-[11px] text-orange-800">
                    Active clinic & batch check
                  </p>
                </div>
              </div>

              {/* Bulk Controls Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={selectAll}
                    className="min-h-[36px] px-3 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-[#0F2238] hover:bg-slate-50"
                  >
                    {lang === 'bn' ? 'সব নির্বাচন করুন' : 'Select All'}
                  </button>
                  <button
                    type="button"
                    onClick={selectCleanOnly}
                    className="min-h-[36px] px-3 rounded-lg border border-emerald-300 bg-emerald-50 text-xs font-semibold text-emerald-900 hover:bg-emerald-100"
                  >
                    {lang === 'bn' ? 'শুধু পরিষ্কারগুলো' : 'Select Clean Only'}
                  </button>
                  <button
                    type="button"
                    onClick={clearSelection}
                    className="min-h-[36px] px-3 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    {lang === 'bn' ? 'নির্বাচন বাতিল' : 'Clear Selection'}
                  </button>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => cameraInputRef.current?.click()}
                    className="min-h-[36px] px-3 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-[#0F2238] hover:bg-slate-50 inline-flex items-center gap-1.5"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>{lang === 'bn' ? 'আরও ছবি' : 'Add Photo'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => imagesInputRef.current?.click()}
                    className="min-h-[36px] px-3 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-[#0F2238] hover:bg-slate-50 inline-flex items-center gap-1.5"
                  >
                    <Images className="w-3.5 h-3.5" />
                    <span>{lang === 'bn' ? 'আরও ছবি আপলোড' : 'Add Images'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => pdfInputRef.current?.click()}
                    className="min-h-[36px] px-3 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-[#0F2238] hover:bg-slate-50 inline-flex items-center gap-1.5"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span>{lang === 'bn' ? 'PDF যোগ করুন' : 'Add PDF'}</span>
                  </button>
                </div>
              </div>

              {/* Editable Review Table */}
              {candidates.length === 0 ? (
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-8 text-center space-y-2">
                  <p className="text-sm font-bold text-[#0F2238]">
                    {lang === 'bn'
                      ? 'কোনো ডাক্তার স্পষ্টভাবে শনাক্ত হয়নি।'
                      : 'No doctors were clearly detected.'}
                  </p>
                  <p className="text-xs text-slate-600">
                    Try a sharper, well-lit image or a text-based PDF, or inspect the extracted text below.
                  </p>
                </div>
              ) : (
                <div className="rounded-xl border border-slate-200 overflow-hidden bg-white">
                  <div className="overflow-x-auto max-h-[46vh]">
                    <table className="w-full min-w-[1040px] text-left border-collapse text-xs">
                      <thead className="sticky top-0 z-10 bg-slate-100 border-b border-slate-200 text-slate-700">
                        <tr>
                          <th className="p-2.5 w-10 text-center">
                            <input
                              type="checkbox"
                              checked={candidates.length > 0 && stats.selected === candidates.length}
                              onChange={(e) =>
                                e.target.checked ? selectAll() : clearSelection()
                              }
                              aria-label="Select all doctors"
                              className="w-4 h-4 accent-[var(--clinic-primary,#0B3B66)]"
                            />
                          </th>
                          <th className="p-2.5 w-16"># / Src</th>
                          <th className="p-2.5 min-w-[180px]">Doctor Full Name *</th>
                          <th className="p-2.5 min-w-[150px]">Degrees</th>
                          <th className="p-2.5 min-w-[130px]">Speciality</th>
                          <th className="p-2.5 min-w-[110px]">Days & Dates</th>
                          <th className="p-2.5 min-w-[150px]">Visiting Hours / Sessions</th>
                          <th className="p-2.5 w-24">Fee</th>
                          <th className="p-2.5 w-20">Max Cap</th>
                          <th className="p-2.5 min-w-[150px]">Warnings</th>
                          <th className="p-2.5 w-24 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {candidates.map((cand, idx) => {
                          const isSelected = selectedIds.has(cand.draftId);
                          const hasDup = cand.duplicateMatches.length > 0;
                          const rowBg = hasDup
                            ? 'bg-orange-50/40'
                            : cand.needsReview
                            ? 'bg-amber-50/35'
                            : isSelected
                            ? 'bg-emerald-50/20'
                            : 'bg-white';

                          return (
                            <tr key={cand.draftId} className={`${rowBg} align-top`}>
                              <td className="p-2.5 text-center pt-3">
                                <input
                                  type="checkbox"
                                  checked={isSelected}
                                  onChange={() => toggleSelected(cand.draftId)}
                                  aria-label={`Select ${cand.draft.name || `row ${idx + 1}`}`}
                                  className="w-4 h-4 accent-[var(--clinic-primary,#0B3B66)]"
                                />
                              </td>
                              <td className="p-2.5 pt-3 text-[11px] font-mono text-slate-600 whitespace-nowrap">
                                <div className="font-bold text-[#0F2238]">#{idx + 1}</div>
                                <div>
                                  {cand.draft.sourcePage
                                    ? `PDF p.${cand.draft.sourcePage}`
                                    : cand.draft.extractionSource === 'pdf_text'
                                    ? 'PDF'
                                    : `OCR ${cand.draft.averageConfidence}%`}
                                </div>
                              </td>
                              <td className="p-2">
                                <input
                                  type="text"
                                  value={cand.draft.name}
                                  onChange={(e) =>
                                    updateDraftField(cand.draftId, 'name', e.target.value)
                                  }
                                  placeholder="Missing name"
                                  className={`w-full px-2 py-1.5 rounded border text-xs font-semibold text-[#0F2238] ${confidenceTone(
                                    cand.fieldMeta.name.confidence
                                  )}`}
                                />
                              </td>
                              <td className="p-2">
                                <input
                                  type="text"
                                  value={cand.draft.qualifications}
                                  onChange={(e) =>
                                    updateDraftField(
                                      cand.draftId,
                                      'qualifications',
                                      e.target.value
                                    )
                                  }
                                  placeholder="—"
                                  className={`w-full px-2 py-1.5 rounded border text-xs ${confidenceTone(
                                    cand.fieldMeta.qualifications.confidence
                                  )}`}
                                />
                              </td>
                              <td className="p-2">
                                <input
                                  type="text"
                                  value={cand.draft.specialty}
                                  onChange={(e) =>
                                    updateDraftField(
                                      cand.draftId,
                                      'specialty',
                                      e.target.value
                                    )
                                  }
                                  placeholder="—"
                                  className={`w-full px-2 py-1.5 rounded border text-xs ${confidenceTone(
                                    cand.fieldMeta.specialty.confidence
                                  )}`}
                                />
                              </td>
                              <td className="p-2.5 text-[11px] text-slate-700 space-y-0.5">
                                <div className="font-medium">
                                  {formatDaysCompact(cand.draft.weekdays, lang)}
                                </div>
                                {cand.draft.visitingDates.length > 0 && (
                                  <div className="text-slate-500">
                                    {cand.draft.visitingDates.slice(0, 2).join(', ')}
                                    {cand.draft.visitingDates.length > 2 ? '…' : ''}
                                  </div>
                                )}
                              </td>
                              <td className="p-2">
                                <input
                                  type="text"
                                  value={cand.draft.visitingHours || ''}
                                  onChange={(e) =>
                                    updateDraftField(
                                      cand.draftId,
                                      'visitingHours',
                                      e.target.value
                                    )
                                  }
                                  placeholder="—"
                                  className={`w-full px-2 py-1.5 rounded border text-xs ${confidenceTone(
                                    cand.fieldMeta.visitingHours.confidence
                                  )}`}
                                />
                                {cand.draft.chamberTimings.length > 1 && (
                                  <div className="text-[10px] text-slate-500 mt-0.5">
                                    {cand.draft.chamberTimings.length} sessions
                                  </div>
                                )}
                              </td>
                              <td className="p-2">
                                <input
                                  type="text"
                                  value={cand.draft.consultationFee}
                                  onChange={(e) =>
                                    updateDraftField(
                                      cand.draftId,
                                      'consultationFee',
                                      e.target.value
                                    )
                                  }
                                  placeholder="—"
                                  className={`w-full px-2 py-1.5 rounded border text-xs tabular-nums ${confidenceTone(
                                    cand.fieldMeta.consultationFee.confidence
                                  )}`}
                                />
                              </td>
                              <td className="p-2">
                                <input
                                  type="text"
                                  value={cand.draft.maxCapacity || ''}
                                  onChange={(e) =>
                                    updateDraftField(
                                      cand.draftId,
                                      'maxCapacity',
                                      e.target.value
                                    )
                                  }
                                  placeholder="—"
                                  className={`w-full px-2 py-1.5 rounded border text-xs tabular-nums ${confidenceTone(
                                    cand.fieldMeta.maxCapacity.confidence
                                  )}`}
                                />
                              </td>
                              <td className="p-2 space-y-1">
                                {hasDup && (
                                  <span
                                    title={cand.duplicateMatches.map((m) => m.reason).join(' | ')}
                                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-orange-300 bg-orange-100 text-orange-900 text-[10px] font-semibold"
                                  >
                                    <AlertTriangle className="w-3 h-3" />
                                    Duplicate
                                  </span>
                                )}
                                {cand.uncertainFields.length > 0 && (
                                  <span
                                    title={`Verify: ${cand.uncertainFields.join(', ')}`}
                                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-amber-300 bg-amber-100 text-amber-900 text-[10px] font-semibold"
                                  >
                                    Uncertain ({cand.uncertainFields.length})
                                  </span>
                                )}
                                {cand.missingCriticalFields.length > 0 && (
                                  <span
                                    title={`Missing: ${cand.missingCriticalFields.join(', ')}`}
                                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-slate-300 bg-slate-100 text-slate-700 text-[10px] font-semibold"
                                  >
                                    Missing ({cand.missingCriticalFields.length})
                                  </span>
                                )}
                                {!hasDup &&
                                  cand.uncertainFields.length === 0 &&
                                  cand.missingCriticalFields.length === 0 && (
                                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-emerald-200 bg-emerald-50 text-emerald-800 text-[10px] font-semibold">
                                      <CheckCircle2 className="w-3 h-3" />
                                      Clean
                                    </span>
                                  )}
                              </td>
                              <td className="p-2 text-right whitespace-nowrap">
                                <div className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => setEditingDraftId(cand.draftId)}
                                    title="Edit all details"
                                    className="min-h-[32px] px-2 rounded border border-slate-300 bg-white text-[11px] font-semibold text-[#0F2238] hover:bg-slate-50 inline-flex items-center gap-1"
                                  >
                                    <Pencil className="w-3 h-3" />
                                    Edit
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => removeDraft(cand.draftId)}
                                    aria-label="Remove draft"
                                    title="Remove draft"
                                    className="min-h-[32px] min-w-[32px] flex items-center justify-center rounded border border-slate-200 text-slate-500 hover:text-red-700 hover:bg-red-50"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Original Extracted Text Viewer */}
              <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
                <button
                  type="button"
                  onClick={() => setShowRawText((v) => !v)}
                  className="w-full px-4 py-2.5 flex items-center justify-between text-xs font-semibold text-[#0F2238] hover:bg-slate-50"
                >
                  <span>
                    {lang === 'bn'
                      ? `মূল নিষ্কাশিত টেক্সট দেখুন (${sourceTexts.length} টি উৎস/পেজ)`
                      : `View Original Extracted Text (${sourceTexts.length} source/page block(s))`}
                  </span>
                  {showRawText ? (
                    <ChevronUp className="w-4 h-4 text-slate-500" />
                  ) : (
                    <ChevronDown className="w-4 h-4 text-slate-500" />
                  )}
                </button>
                {showRawText && (
                  <div className="border-t border-slate-200 max-h-64 overflow-y-auto divide-y divide-slate-200 bg-slate-50">
                    {sourceTexts.map((st, idx) => (
                      <div key={idx} className="p-3 space-y-1">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-semibold text-slate-700">
                          <span>
                            {st.sourceFileName}
                            {st.sourcePage ? ` — Page ${st.sourcePage}` : ''}
                          </span>
                          <span className="font-mono text-slate-500">
                            {st.extractionSource === 'pdf_text'
                              ? 'PDF embedded text'
                              : `Local OCR (${st.averageConfidence}%)`}
                          </span>
                        </div>
                        <pre className="text-[11px] leading-relaxed text-slate-700 whitespace-pre-wrap break-words font-mono">
                          {st.rawText || 'No readable text extracted.'}
                        </pre>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Explicit Confirmation Checkbox */}
              {candidates.length > 0 && (
                <label className="flex items-start gap-2.5 p-3.5 rounded-xl border border-slate-200 bg-slate-50 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={confirmed}
                    onChange={(e) => {
                      setConfirmed(e.target.checked);
                      if (e.target.checked) setError(null);
                    }}
                    className="mt-0.5 w-4 h-4 accent-[var(--clinic-primary,#0B3B66)]"
                  />
                  <span className="text-xs text-slate-800 leading-relaxed font-medium">
                    {lang === 'bn'
                      ? `আমি নির্বাচিত ${stats.selected} জন ডাক্তারের তথ্য যাচাই করেছি এবং নিশ্চিত করছি যে এরা কেবল "${activeClinicName}" ক্লিনিকের ফেজ ১ সেশন প্রিভিউ তালিকায় যুক্ত হবে (Firestore-এ কোনো লেখা হবে না)।`
                      : `I have reviewed the ${stats.selected} selected doctor(s)${
                          stats.selectedWithWarnings > 0
                            ? ` (including ${stats.selectedWithWarnings} flagged for review)`
                            : ''
                        } and confirm adding them to "${activeClinicName}" session preview only (no Firestore write).`}
                  </span>
                </label>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-slate-600">
            {step === 'review' &&
              `${stats.selected} of ${stats.total} doctor(s) selected · Clinic: ${activeClinicName}`}
          </div>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => {
                abortControllerRef.current?.abort();
                onClose();
              }}
              className="min-h-[42px] px-4 rounded-lg border border-slate-300 bg-white text-sm font-semibold text-slate-700 hover:bg-slate-50"
            >
              {lang === 'bn' ? 'বাতিল' : 'Cancel'}
            </button>
            {step === 'review' && candidates.length > 0 && (
              <button
                type="button"
                disabled={!confirmed || stats.selected === 0}
                onClick={handleConfirmSelected}
                className="min-h-[42px] px-5 rounded-lg bg-[var(--clinic-primary,#0B3B66)] text-white text-sm font-semibold hover:bg-[var(--clinic-accent,#0E4D85)] disabled:opacity-50 disabled:cursor-not-allowed inline-flex items-center gap-2"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>
                  {lang === 'bn'
                    ? `নির্বাচিত ডাক্তার যোগ করুন (${stats.selected})`
                    : `Confirm Selected Doctors (${stats.selected})`}
                </span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Individual Doctor Detail Editor Drawer / Modal */}
      {editingCandidate && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/55 p-3">
          <div className="w-full max-w-2xl bg-white rounded-2xl border border-slate-200 shadow-2xl max-h-[90vh] flex flex-col overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between bg-slate-50">
              <div>
                <h3 className="text-base font-bold text-[#0F2238]">
                  Edit Extracted Doctor
                </h3>
                <p className="text-xs text-slate-600">
                  {editingCandidate.draft.sourceFileName}
                  {editingCandidate.draft.sourcePage
                    ? ` · Page ${editingCandidate.draft.sourcePage}`
                    : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingDraftId(null)}
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-200"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-3.5 text-xs">
              {editingCandidate.duplicateMatches.length > 0 && (
                <div className="rounded-xl border border-orange-300 bg-orange-50 p-3 text-orange-950 space-y-1">
                  <p className="font-bold">Duplicate Warning</p>
                  {editingCandidate.duplicateMatches.map((m, i) => (
                    <p key={i}>
                      {m.name} — {m.reason}
                    </p>
                  ))}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="sm:col-span-2">
                  <label className="block font-semibold text-slate-800 mb-1">
                    Doctor Full Name *
                  </label>
                  <input
                    type="text"
                    value={editingCandidate.draft.name}
                    onChange={(e) =>
                      updateDraftField(editingCandidate.draftId, 'name', e.target.value)
                    }
                    className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 text-sm"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block font-semibold text-slate-800 mb-1">
                    Degrees & Qualifications
                  </label>
                  <input
                    type="text"
                    value={editingCandidate.draft.qualifications}
                    onChange={(e) =>
                      updateDraftField(
                        editingCandidate.draftId,
                        'qualifications',
                        e.target.value
                      )
                    }
                    className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-800 mb-1">
                    Speciality
                  </label>
                  <input
                    type="text"
                    value={editingCandidate.draft.specialty}
                    onChange={(e) =>
                      updateDraftField(editingCandidate.draftId, 'specialty', e.target.value)
                    }
                    className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-800 mb-1">
                    Consultation Fee
                  </label>
                  <input
                    type="text"
                    value={editingCandidate.draft.consultationFee}
                    onChange={(e) =>
                      updateDraftField(
                        editingCandidate.draftId,
                        'consultationFee',
                        e.target.value
                      )
                    }
                    className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 text-sm tabular-nums"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-800 mb-1">
                    Visiting Hours
                  </label>
                  <input
                    type="text"
                    value={editingCandidate.draft.visitingHours || ''}
                    onChange={(e) =>
                      updateDraftField(
                        editingCandidate.draftId,
                        'visitingHours',
                        e.target.value
                      )
                    }
                    className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-800 mb-1">
                    Max Patient Capacity (only if printed)
                  </label>
                  <input
                    type="text"
                    value={editingCandidate.draft.maxCapacity || ''}
                    onChange={(e) =>
                      updateDraftField(
                        editingCandidate.draftId,
                        'maxCapacity',
                        e.target.value
                      )
                    }
                    placeholder="Leave blank if not printed"
                    className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 text-sm tabular-nums"
                  />
                </div>
                <div className="sm:col-span-2">
                  <span className="block font-semibold text-slate-800 mb-1.5">
                    Visiting Days
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {weekdayLabels.map((lbl, dayIdx) => {
                      const active = editingCandidate.draft.weekdays.includes(dayIdx);
                      return (
                        <button
                          key={lbl}
                          type="button"
                          onClick={() => {
                            const next = active
                              ? editingCandidate.draft.weekdays.filter((d) => d !== dayIdx)
                              : [...editingCandidate.draft.weekdays, dayIdx].sort(
                                  (a, b) => a - b
                                );
                            updateDraftField(editingCandidate.draftId, 'weekdays', next);
                          }}
                          className={`min-h-[34px] px-3 rounded-lg border text-xs font-semibold ${
                            active
                              ? 'bg-[var(--clinic-primary,#0B3B66)] text-white border-[var(--clinic-primary,#0B3B66)]'
                              : 'bg-white text-slate-700 border-slate-300'
                          }`}
                        >
                          {lbl}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <div className="sm:col-span-2">
                  <label className="block font-semibold text-slate-800 mb-1">
                    Chamber Dates (comma-separated)
                  </label>
                  <input
                    type="text"
                    value={editingCandidate.draft.visitingDates.join(', ')}
                    onChange={(e) =>
                      updateDraftField(
                        editingCandidate.draftId,
                        'visitingDates',
                        splitList(e.target.value)
                      )
                    }
                    className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 text-sm"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block font-semibold text-slate-800 mb-1">
                    Session Timings (one per line)
                  </label>
                  <textarea
                    rows={2}
                    value={editingCandidate.draft.chamberTimings.join('\n')}
                    onChange={(e) =>
                      updateDraftField(
                        editingCandidate.draftId,
                        'chamberTimings',
                        splitLines(e.target.value)
                      )
                    }
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block font-semibold text-slate-800 mb-1">
                    Additional Professional Info
                  </label>
                  <textarea
                    rows={2}
                    value={editingCandidate.draft.additionalInfo}
                    onChange={(e) =>
                      updateDraftField(
                        editingCandidate.draftId,
                        'additionalInfo',
                        e.target.value
                      )
                    }
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                  />
                </div>
                <div className="sm:col-span-2">
                  <span className="block font-semibold text-slate-700 mb-1">
                    Original Extracted Text for this Doctor
                  </span>
                  <pre className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 text-[11px] font-mono whitespace-pre-wrap break-words text-slate-700">
                    {editingCandidate.draft.rawOcrText || '—'}
                  </pre>
                </div>
              </div>
            </div>

            <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => removeDraft(editingCandidate.draftId)}
                className="min-h-[38px] px-3 rounded-lg border border-red-200 text-red-700 bg-white text-xs font-semibold hover:bg-red-50"
              >
                Remove Draft
              </button>
              <button
                type="button"
                onClick={() => setEditingDraftId(null)}
                className="min-h-[38px] px-5 rounded-lg bg-[var(--clinic-primary,#0B3B66)] text-white text-xs font-semibold"
              >
                Done Editing
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
