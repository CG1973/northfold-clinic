import type { BookingStatus, Language } from '../types';

export const STATUS_LABELS: Record<BookingStatus, { bn: string; en: string }> = {
  confirmed: { bn: 'নিশ্চিত', en: 'Confirmed' },
  arrived: { bn: 'উপস্থিত', en: 'Arrived' },
  completed: { bn: 'সম্পন্ন', en: 'Completed' },
  cancelled: { bn: 'বাতিল', en: 'Cancelled' },
  no_show: { bn: 'অনুপস্থিত', en: 'No Show' },
};

export const UI_TEXT = {
  brandShort: { bn: 'সুরক্ষা ক্লিনিক', en: 'Surokkha Clinic' },
  clinicName: {
    bn: 'সুরক্ষা ডক্টরস ক্লিনিক অ্যান্ড মেডিসিন শপ',
    en: "Surokkha Doctor's Clinic & Medicine Shop",
  },
  address: {
    bn: 'কোর্ট মোড়, বাগবাজার, চন্দননগর, হুগলি, পশ্চিমবঙ্গ',
    en: 'Court More, Bagbazar, Chandannagar, Hooghly, West Bengal',
  },
  navDoctors: { bn: 'ডাক্তারগণ', en: 'Doctors' },
  navBook: { bn: 'বুকিং', en: 'Book Now' },
  navLookup: { bn: 'বুকিং যাচাই', en: 'Check Booking' },
  navAdmin: { bn: 'অ্যাডমিন', en: 'Admin' },
  heroTitle: {
    bn: 'সহজ ও নির্ভরযোগ্য ডাক্তার অ্যাপয়েন্টমেন্ট বুকিং',
    en: 'Smart & reliable doctor appointment booking',
  },
  heroSubtitle: {
    bn: 'ডাক্তার নির্বাচন করুন, পরবর্তী উপলব্ধ তারিখ ও সময় দেখুন এবং সাথে সাথে আপনার সিরিয়াল নম্বর পান। কোনো লগইন বা অ্যাপ ডাউনলোডের প্রয়োজন নেই।',
    en: 'Choose your specialist, view the next open chamber session, and receive your confirmed serial number immediately. No login or app install needed.',
  },
  appointmentContact: { bn: 'অ্যাপয়েন্টমেন্ট', en: 'Appointment' },
  medicineContact: { bn: 'মেডিসিন শপ', en: 'Medicine Shop' },
  clinicHours: { bn: 'ক্লিনিকের সময়', en: 'Clinic Hours' },
  weeklyHoliday: { bn: 'সাপ্তাহিক ছুটি: রবিবার', en: 'Closed: Sunday' },
  selectDoctorBtn: { bn: 'অ্যাপয়েন্টমেন্ট নিন', en: 'Book Appointment' },
  bookFormTitle: { bn: 'রোগীর বিবরণ ও বুকিং', en: 'Patient Details & Booking' },
  selectSession: { bn: 'চেম্বার সেশন নির্বাচন করুন', en: 'Select Chamber Session' },
  patientName: { bn: 'রোগীর পুরো নাম', en: 'Patient Full Name' },
  patientNamePlaceholder: { bn: 'যেমন: অমিত কুমার দাস', en: 'e.g. Amit Kumar Das' },
  patientPhone: { bn: 'মোবাইল নম্বর (১০ ডিজিট)', en: 'Mobile Number (10-digit Indian)' },
  patientPhonePlaceholder: { bn: 'যেমন: 9876543210', en: 'e.g. 9876543210' },
  confirmBooking: { bn: 'বুকিং নিশ্চিত করুন', en: 'Confirm Booking' },
  bookingInProgress: { bn: 'বুকিং প্রক্রিয়াধীন...', en: 'Confirming booking...' },
  nextAvailableDate: { bn: 'পরবর্তী উপলব্ধ তারিখ', en: 'Next Available Date' },
  sessionTime: { bn: 'চেম্বারের সময়', en: 'Chamber Time' },
  availableSeats: { bn: 'উপলব্ধ সিট', en: 'Available Slots' },
  patientsAhead: { bn: 'আপনার আগে রোগী', en: 'Patients Ahead' },
  serialNumber: { bn: 'সিরিয়াল নম্বর', en: 'Serial Number' },
  confirmationId: { bn: 'কনফার্মেশন আইডি', en: 'Confirmation ID' },
  downloadSlipPdf: { bn: 'PDF ডাউনলোড', en: 'Download PDF' },
  printSlip: { bn: 'প্রিন্ট করুন', en: 'Print Slip' },
  bookAnother: { bn: 'নতুন বুকিং করুন', en: 'Book Another' },
  lookupTitle: { bn: 'আপনার বুকিং যাচাই করুন', en: 'Verify Your Booking' },
  lookupSubtitle: {
    bn: 'কনফার্মেশন আইডি এবং বুকিংয়ে ব্যবহৃত মোবাইল নম্বর দিয়ে আপনার নিজের অ্যাপয়েন্টমেন্ট স্লিপ দেখুন।',
    en: 'Enter your Confirmation ID and registered mobile number to view and print your appointment slip.',
  },
  lookupBtn: { bn: 'বুকিং খুঁজুন', en: 'Find Booking' },
  sequentialNotice: {
    bn: 'প্রতিটি ডাক্তার, তারিখ ও সেশনের জন্য আলাদাভাবে ক্রমিক সিরিয়াল নম্বর প্রদান করা হয়।',
    en: 'Each doctor, date, and session receives its own independent sequential serial number.',
  },
  setupNeededTitle: {
    bn: 'ডাক্তার তালিকা লোড হচ্ছে',
    en: 'Loading doctors',
  },
  setupNeededDesc: {
    bn: 'অনুগ্রহ করে কিছুক্ষণ অপেক্ষা করুন বা জরুরি বুকিংয়ের জন্য কল করুন 7003198854।',
    en: 'Please wait a moment or call 7003198854 for assistance.',
  },
  allSpecialties: { bn: 'সব বিভাগ', en: 'All Specialties' },
  searchDoctor: { bn: 'ডাক্তার বা বিভাগ খুঁজুন...', en: 'Search doctor or specialty...' },
  noDoctorsMatch: { bn: 'কোনো ডাক্তার পাওয়া যায়নি।', en: 'No doctors match your search.' },
  attachedHospital: { bn: 'হাসপাতাল', en: 'Hospital' },
  capacityUnconfiguredShort: {
    bn: 'বুকিং চালু আছে — সিরিয়াল অনুযায়ী নম্বর দেওয়া হবে।',
    en: 'Open for booking — sequential serials issued.',
  },
  sessionClosedShort: { bn: 'বুকিং বর্তমানে বন্ধ আছে', en: 'Booking is currently closed' },
  chooseYourDoctor: { bn: 'ডাক্তার নির্বাচন', en: 'Choose Your Doctor' },
  bookAppointmentCaps: { bn: 'অ্যাপয়েন্টমেন্ট বুক করুন', en: 'Book Appointment' },
  bookThisDate: { bn: 'তারিখ নির্বাচন', en: 'Select Date' },
  confirmAppointment: { bn: 'অ্যাপয়েন্টমেন্ট বুক করুন', en: 'Confirm Appointment' },
  bookingSuccessful: { bn: 'বুকিং সফল হয়েছে', en: 'Booking Successful' },
  fullLabel: { bn: 'পূর্ণ (FULL)', en: 'FULL' },
  lockedEarlierLabel: { bn: 'বন্ধ', en: 'Closed' },
  availableDatesTitle: { bn: 'তারিখ নির্বাচন', en: 'Select Chamber Date' },
  capacityLabel: { bn: 'সর্বোচ্চ সীমা', en: 'Max Limit' },
  bookedLabel: { bn: 'মোট বুকিং', en: 'Confirmed Bookings' },
  availableLabel: { bn: 'খালি সিট', en: 'Remaining Seats' },
  backToDoctors: { bn: 'সব ডাক্তারের তালিকায় ফিরুন', en: 'Back to All Doctors' },
} as const;

export function t(key: keyof typeof UI_TEXT, lang: Language): string {
  return UI_TEXT[key][lang];
}

export function statusLabel(status: BookingStatus, lang: Language): string {
  return STATUS_LABELS[status]?.[lang] || status;
}
