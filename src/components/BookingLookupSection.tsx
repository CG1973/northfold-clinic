import { useState, type FormEvent } from 'react';
import { AlertCircle, Loader2, Search } from 'lucide-react';
import { lookupBookingByCredentials, type BookingError } from '../lib/bookingService';
import { isLegacySurakshaClinic } from '../lib/clinicConfig';
import { normalizeBookingPrefix } from '../lib/crypto';
import { t } from '../lib/i18n';
import type { BookingLookupReceipt, Clinic, Language } from '../types';

interface Props {
  clinic?: Clinic;
  lang: Language;
  onFound: (receipt: BookingLookupReceipt) => void;
}

export function BookingLookupSection({ clinic, lang, onFound }: Props) {
  const [confirmationId, setConfirmationId] = useState('');
  const [phone, setPhone] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isLegacy = !clinic || isLegacySurakshaClinic(clinic);
  const prefix =
    !isLegacy && clinic?.bookingPrefix
      ? normalizeBookingPrefix(clinic.bookingPrefix)
      : 'SRK';
  const heading = isLegacy
    ? t('lookupTitle', lang)
    : lang === 'bn'
    ? 'আপনার বুকিং খুঁজুন'
    : 'Find Your Appointment';

  async function handleLookup(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const receipt = await lookupBookingByCredentials(confirmationId, phone, clinic);
      if (!receipt) {
        setError(
          lang === 'bn'
            ? 'এই কনফার্মেশন আইডি ও মোবাইল নম্বরে কোনো বুকিং পাওয়া যায়নি।'
            : 'No booking matched that Confirmation ID and mobile number.'
        );
      } else {
        onFound(receipt);
      }
    } catch (err) {
      const bErr = err as BookingError;
      setError(
        lang === 'bn' && bErr.messageBn
          ? bErr.messageBn
          : bErr.message || (lang === 'bn' ? 'যাচাই করা যায়নি।' : 'Lookup failed.')
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <section id="lookup" className="bg-white border border-slate-200 rounded-xl p-5 sm:p-8">
      <div className="max-w-2xl">
        <h2 className="text-xl sm:text-2xl font-bold text-[#0F2238]">{heading}</h2>
        <p className="text-sm text-slate-600 mt-1.5 leading-relaxed">{t('lookupSubtitle', lang)}</p>
      </div>

      <form onSubmit={handleLookup} className="mt-5 grid grid-cols-1 md:grid-cols-3 gap-3">
        <div>
          <label htmlFor="lookup-conf-id" className="block text-xs font-semibold text-slate-700 mb-1">
            {t('confirmationId', lang)}
          </label>
          <input
            id="lookup-conf-id"
            type="text"
            required
            value={confirmationId}
            onChange={(e) => setConfirmationId(e.target.value.toUpperCase())}
            placeholder={`${prefix}-261228-ABC123`}
            className="w-full min-h-[44px] px-3.5 rounded-lg border border-slate-300 text-sm font-mono uppercase focus:outline-none focus:ring-2 focus:ring-[#0B3B66]"
          />
        </div>
        <div>
          <label htmlFor="lookup-phone" className="block text-xs font-semibold text-slate-700 mb-1">
            {t('patientPhone', lang)}
          </label>
          <input
            id="lookup-phone"
            type="tel"
            inputMode="numeric"
            required
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="9876543210"
            className="w-full min-h-[44px] px-3.5 rounded-lg border border-slate-300 text-sm font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-[#0B3B66]"
          />
        </div>
        <div className="flex items-end">
          <button
            type="submit"
            disabled={loading}
            className="w-full min-h-[44px] px-5 py-2.5 rounded-lg bg-[#0B3B66] text-white text-sm font-semibold hover:bg-[#0E4D85] transition-colors flex items-center justify-center gap-2 whitespace-nowrap disabled:opacity-70"
          >
            {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
            <span>{t('lookupBtn', lang)}</span>
          </button>
        </div>
      </form>

      {error && (
        <div className="mt-3 p-3 rounded-lg bg-red-50 border border-red-200 text-red-800 text-xs flex items-start gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}
    </section>
  );
}
