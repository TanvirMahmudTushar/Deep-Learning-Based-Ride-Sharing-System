"use client";

import { useCallback, useEffect, useSyncExternalStore } from "react";
import { formatDateTime, formatKm, formatMinutes, formatTaka } from "@/lib/format";
import type { DocumentExpiryStatus, DocumentType, RiderDocument, TripStatus, VehicleType } from "@/lib/types";

export type RiderLang = "en" | "bn";

const STORAGE_KEY = "cholo:rider-lang";
const CHANGE_EVENT = "cholo:rider-lang-change";

function readStoredLang(): RiderLang {
  if (typeof window === "undefined") return "en";
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "bn" ? "bn" : "en";
  } catch {
    return "en";
  }
}

function subscribe(cb: () => void) {
  if (typeof window === "undefined") return () => {};
  const onStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY) cb();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(CHANGE_EVENT, cb);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(CHANGE_EVENT, cb);
  };
}

export function setRiderLang(next: RiderLang) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // ignore storage errors in private mode
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export function useRiderLang() {
  const lang = useSyncExternalStore<RiderLang>(subscribe, readStoredLang, () => "en");
  const isBn = lang === "bn";
  const setLang = useCallback((next: RiderLang) => setRiderLang(next), []);
  const toggleLang = useCallback(() => setRiderLang(lang === "bn" ? "en" : "bn"), [lang]);
  const tx = useCallback((en: string, bn: string) => (isBn ? bn : en), [isBn]);
  return { lang, isBn, setLang, toggleLang, tx };
}

/** Applies SolaimanLipi font scope to `document.body` only while inside the Rider portal. */
export function useRiderFontScope(active: boolean) {
  const { isBn } = useRiderLang();
  useEffect(() => {
    if (typeof document === "undefined") return;
    if (active && isBn) {
      document.body.classList.add("rider-lang-bn");
    } else {
      document.body.classList.remove("rider-lang-bn");
    }
    return () => {
      document.body.classList.remove("rider-lang-bn");
    };
  }, [active, isBn]);
}

const VEHICLE_BN: Record<VehicleType, string> = {
  bike: "বাইক",
  cng: "সিএনজি",
  car: "কার",
};

const STATUS_BN: Record<TripStatus, string> = {
  requested: "অনুরোধ করা হয়েছে",
  accepted: "গৃহীত",
  ongoing: "চলমান",
  completed: "সম্পন্ন",
  cancelled: "বাতিল",
};

const DOC_STATUS_BN: Record<RiderDocument["status"], string> = {
  pending: "পর্যালোচনাধীন",
  approved: "অনুমোদিত",
  rejected: "বাতিলকৃত",
};

const DOC_HINT_BN: Record<DocumentType, string> = {
  license: "উভয় পাশ স্পষ্ট ও মেয়াদোত্তীর্ণ নয় এমন ছবি",
  insurance: "বৈধ গাড়ির বীমা সনদপত্র",
  registration: "গাড়ির রেজিস্ট্রেশন সনদ (ব্লু বুক / স্মার্ট কার্ড)",
  photo: "চশমা ছাড়া স্পষ্ট মুখের ছবি বা সেলফি",
  vehicle_photo: "নম্বর প্লেট স্পষ্ট দেখা যায় এমন পুরো গাড়ির ছবি",
  nid: "স্পষ্ট জাতীয় পরিচয়পত্র (সামনে ও পেছনের উভয় পাশ)",
  tax_token: "হালনাগাদ BRTA ট্যাক্স টোকেন (মেয়াদের তারিখসহ)",
  fitness_certificate: "হালনাগাদ BRTA ফিটনেস সনদ (গাড়ি ও সিএনজির জন্য)",
  enlistment_certificate: "BRTA রাইডশেয়ারিং এনলিস্টমেন্ট সনদপত্র",
};

const DOC_LABEL_BN: Record<DocumentType, string> = {
  license: "ড্রাইভিং লাইসেন্স",
  insurance: "গাড়ির ইন্স্যুরেন্স",
  registration: "গাড়ির রেজিস্ট্রেশন",
  photo: "স্পষ্ট মুখের ছবি / সেলফি",
  vehicle_photo: "গাড়ির ছবি",
  nid: "জাতীয় পরিচয়পত্র (NID)",
  tax_token: "ট্যাক্স টোকেন",
  fitness_certificate: "ফিটনেস সনদ",
  enlistment_certificate: "BRTA এনলিস্টমেন্ট সনদ",
};

export function riderVehicleLabel(type: VehicleType, lang: RiderLang): string {
  if (lang === "bn") return VEHICLE_BN[type];
  return type === "bike" ? "Bike" : type === "cng" ? "CNG" : "Car";
}

export function riderTripStatusLabel(status: TripStatus, lang: RiderLang): string | undefined {
  return lang === "bn" ? STATUS_BN[status] : undefined;
}

export function riderDocStatusLabel(status: RiderDocument["status"], lang: RiderLang): string {
  if (lang === "bn") return DOC_STATUS_BN[status];
  return status === "pending" ? "In review" : status === "approved" ? "Approved" : "Rejected";
}

export function riderDocHint(docType: DocumentType, lang: RiderLang, fallbackEn: string): string {
  return lang === "bn" ? DOC_HINT_BN[docType] : fallbackEn;
}

export function riderDocLabel(docType: DocumentType, labelEn: string, lang: RiderLang): string {
  return lang === "bn" ? DOC_LABEL_BN[docType] ?? labelEn : labelEn;
}

export function riderDocExpiryLabel(
  status: DocumentExpiryStatus | null | undefined,
  daysLeft: number | null | undefined,
  lang: RiderLang,
): string | null {
  if (!status) return null;
  if (status === "expired") {
    const overdue = daysLeft != null ? Math.abs(daysLeft) : null;
    if (lang === "bn") {
      return overdue ? `মেয়াদ শেষ (${overdue} দিন আগে)` : "মেয়াদোত্তীর্ণ";
    }
    return overdue ? `Expired (${overdue}d ago)` : "Expired";
  }
  if (status === "expiring_soon") {
    if (daysLeft === 0) return lang === "bn" ? "আজ মেয়াদ শেষ" : "Expires today";
    if (lang === "bn") {
      return daysLeft != null ? `${daysLeft} দিনে মেয়াদ শেষ` : "শীঘ্রই মেয়াদ শেষ";
    }
    return daysLeft != null ? `Expiring in ${daysLeft}d` : "Expiring soon";
  }
  return lang === "bn" ? "মেয়াদ বৈধ" : "Valid";
}

export function riderMinutes(value: number | null | undefined, lang: RiderLang): string {
  if (lang !== "bn") return formatMinutes(value);
  if (value == null) return "—";
  if (value < 1) return "<১ মি.";
  const total = Math.round(value);
  if (total < 60) return `${total} মি.`;
  const hours = Math.floor(total / 60);
  const mins = total % 60;
  return mins === 0 ? `${hours} ঘ.` : `${hours} ঘ. ${mins} মি.`;
}

export function riderKm(value: number | null | undefined, lang: RiderLang): string {
  if (lang !== "bn") return formatKm(value);
  return value == null ? "—" : `${value.toFixed(1)} কি.মি.`;
}

export function riderTaka(value: number | null | undefined, lang: RiderLang): string {
  return formatTaka(value);
}

export function riderDateTime(iso: string | null | undefined, lang: RiderLang): string {
  if (!iso) return "—";
  if (lang !== "bn") return formatDateTime(iso);
  return new Date(iso).toLocaleString("bn-BD", { dateStyle: "medium", timeStyle: "short" });
}

export function riderCount(n: number, singularEn: string, pluralEn: string, bnUnit: string, lang: RiderLang): string {
  if (lang === "bn") return `${n} ${bnUnit}`;
  return `${n} ${n === 1 ? singularEn : pluralEn}`;
}

export function riderTimeAgo(iso: string | null | undefined, lang: RiderLang): string {
  if (!iso) return "";
  if (lang !== "bn") {
    const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
    if (mins < 1) return "just now";
    if (mins === 1) return "1 min ago";
    return `${mins} mins ago`;
  }
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  if (mins < 1) return "এইমাত্র";
  return `${mins} মি. আগে`;
}

const ERROR_PATTERNS: [RegExp, string][] = [
  [/something went wrong/i, "কিছু একটা সমস্যা হয়েছে"],
  [/current password is required/i, "ইমেইল পরিবর্তনের জন্য বর্তমান পাসওয়ার্ড প্রয়োজন"],
  [/wrong.*password|incorrect.*password/i, "বর্তমান পাসওয়ার্ডটি সঠিক নয়"],
  [/email.*already|already registered/i, "এই ইমেইলটি ইতিমধ্যে নিবন্ধিত"],
  [/phone.*already|phone number.*in use/i, "এই ফোন নম্বরটি ইতিমধ্যে ব্যবহৃত হচ্ছে"],
  [/plate.*already|already registered/i, "এই নম্বর প্লেটটি ইতিমধ্যে নিবন্ধিত"],
  [/offer expired|no longer available/i, "অনুরোধের সময় শেষ হয়ে গেছে"],
  [/too far from.*pickup|closer to pickup/i, "পিকআপ পয়েন্টের আরও কাছে গিয়ে চেষ্টা করুন"],
  [/too far from.*drop|closer to drop/i, "গন্তব্যের আরও কাছে গিয়ে চেষ্টা করুন"],
  [/trip duration|too short|wait at least/i, "ট্রিপ শেষ করার আগে ন্যূনতম সময় অপেক্ষা করুন"],
  [/could not cancel|cannot cancel/i, "ট্রিপ বাতিল করা যায়নি"],
  [/could not submit rating/i, "রেটিং জমা দেওয়া যায়নি"],
  [/already rated/i, "এই যাত্রীকে ইতিমধ্যে রেটিং দেওয়া হয়েছে"],
  [/could not send safety alert/i, "নিরাপত্তা সতর্কতা পাঠানো যায়নি"],
  [/failed to update personal details/i, "ব্যক্তিগত তথ্য হালনাগাদ করা যায়নি"],
  [/failed to request vehicle change/i, "গাড়ি পরিবর্তনের অনুরোধ পাঠানো যায়নি"],
  [/failed to cancel request/i, "অনুরোধ বাতিল করা যায়নি"],
  [/could not save vehicle details/i, "গাড়ির তথ্য সংরক্ষণ করা যায়নি"],
  [/failed to refresh verification status/i, "যাচাইয়ের অবস্থা রিফ্রেশ করা যায়নি"],
  [/upload failed/i, "ফাইল আপলোড ব্যর্থ হয়েছে"],
  [/could not upload selfie/i, "সেলফি আপলোড করা যায়নি"],
  [/could not open the file/i, "ফাইলটি খোলা যায়নি"],
  [/message not sent/i, "মেসেজ পাঠানো যায়নি"],
  [/network error|failed to fetch/i, "নেটওয়ার্ক ত্রুটি, আবার চেষ্টা করুন"],
  [/you appear to be offline/i, "আপনি অফলাইনে আছেন। মোবাইল ডাটা চালু করে আবার চেষ্টা করুন।"],
  [/timed out|aborted/i, "সংযোগে সময় বেশি লাগছে, আবার চেষ্টা করুন।"],
  [/suspended/i, "আপনার অ্যাকাউন্ট স্থগিত রয়েছে"],
  [/valid bangladesh mobile|valid phone number/i, "সঠিক বাংলাদেশি মোবাইল নম্বর দিন (+88013–019, যেমন +8801712345678)"],
  [/valid brta driving licence/i, "সঠিক BRTA ড্রাইভিং লাইসেন্স নম্বর দিন (যেমন DK-0451278C00012 বা DK-0451278)"],
  [/valid expiry date/i, "সঠিক মেয়াদোত্তীর্ণ হওয়ার তারিখ দিন (YYYY-MM-DD)"],
  [/already have a queued|current trip before starting this queued/i, "বর্তমান ট্রিপ শেষ করার পর পরবর্তী ট্রিপ শুরু হবে"],
];

export function translateRiderError(message: string, lang: RiderLang): string {
  if (lang !== "bn") return message;
  for (const [pattern, bn] of ERROR_PATTERNS) {
    if (pattern.test(message)) return bn;
  }
  return message;
}
