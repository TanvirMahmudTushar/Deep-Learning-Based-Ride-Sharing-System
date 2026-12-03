import useSWR from "swr";
import { fetcher } from "@/lib/api";
import type { VehicleType } from "@/lib/types";

export interface BrtaRegion {
  code: string;
  bengali: string;
}

export interface BrtaClassCode {
  code: string;
  bengali: string;
  vehicle_type: VehicleType;
}

export const BRTA_REGIONS: BrtaRegion[] = [
  { code: "DHAKA METRO", bengali: "ঢাকা মেট্রো" },
  { code: "CHATTO METRO", bengali: "চট্ট মেট্রো" },
  { code: "GAZIPUR METRO", bengali: "গাজীপুর মেট্রো" },
  { code: "RAJ METRO", bengali: "রাজ মেট্রো" },
  { code: "KHULNA METRO", bengali: "খুলনা মেট্রো" },
  { code: "SYLHET METRO", bengali: "সিলেট মেট্রো" },
  { code: "BARISHAL METRO", bengali: "বরিশাল মেট্রো" },
  { code: "RANGPUR METRO", bengali: "রংপুর মেট্রো" },
  { code: "MYMENSINGH METRO", bengali: "ময়মনসিংহ মেট্রো" },
  { code: "DHAKA", bengali: "ঢাকা" },
  { code: "GAZIPUR", bengali: "গাজীপুর" },
  { code: "NARAYANGANJ", bengali: "নারায়ণগঞ্জ" },
  { code: "NARSINGDI", bengali: "নরসিংদী" },
  { code: "TANGAIL", bengali: "টাঙ্গাইল" },
  { code: "KISHOREGANJ", bengali: "কিশোরগঞ্জ" },
  { code: "MANIKGANJ", bengali: "মানিকগঞ্জ" },
  { code: "MUNSHIGANJ", bengali: "মুন্সীগঞ্জ" },
  { code: "FARIDPUR", bengali: "ফরিদপুর" },
  { code: "GOPALGANJ", bengali: "গোপালগঞ্জ" },
  { code: "MADARIPUR", bengali: "মাদারীপুর" },
  { code: "RAJBARI", bengali: "রাজবাড়ী" },
  { code: "SHARIATPUR", bengali: "শরীয়তপুর" },
  { code: "CHATTOGRAM", bengali: "চট্টগ্রাম" },
  { code: "COX'S BAZAR", bengali: "কক্সবাজার" },
  { code: "CUMILLA", bengali: "কুমিল্লা" },
  { code: "FENI", bengali: "ফেনী" },
  { code: "BRAHMANBARIA", bengali: "ব্রাহ্মণবাড়িয়া" },
  { code: "NOAKHALI", bengali: "নোয়াখালী" },
  { code: "CHANDPUR", bengali: "চাঁদপুর" },
  { code: "LAKSHMIPUR", bengali: "লক্ষ্মীপুর" },
  { code: "KHAGRACHHARI", bengali: "খাগড়াছড়ি" },
  { code: "RANGAMATI", bengali: "রাঙ্গামাটি" },
  { code: "BANDARBAN", bengali: "বান্দরবান" },
  { code: "RAJSHAHI", bengali: "রাজশাহী" },
  { code: "BOGURA", bengali: "বগুড়া" },
  { code: "PABNA", bengali: "পাবনা" },
  { code: "SIRAJGANJ", bengali: "সিরাজগঞ্জ" },
  { code: "NAOGAON", bengali: "নওগাঁ" },
  { code: "NATORE", bengali: "নাটোর" },
  { code: "CHAPAINAWABGANJ", bengali: "চাঁপাইনবাবগঞ্জ" },
  { code: "JOYPURHAT", bengali: "জয়পুরহাট" },
  { code: "KHULNA", bengali: "খুলনা" },
  { code: "JASHORE", bengali: "যশোর" },
  { code: "KUSHTIA", bengali: "কুষ্টিয়া" },
  { code: "SATKHIRA", bengali: "সাতক্ষীরা" },
  { code: "BAGERHAT", bengali: "বাগেরহাট" },
  { code: "JHENAIDAH", bengali: "ঝিনাইদহ" },
  { code: "CHUADANGA", bengali: "চুয়াডাঙ্গা" },
  { code: "MAGURA", bengali: "মাগুরা" },
  { code: "MEHERPUR", bengali: "মেহেরপুর" },
  { code: "NARAIL", bengali: "নড়াইল" },
  { code: "BARISHAL", bengali: "বরিশাল" },
  { code: "BHOLA", bengali: "ভোলা" },
  { code: "PATUAKHALI", bengali: "পটুয়াখালী" },
  { code: "PIROJPUR", bengali: "পিরোজপুর" },
  { code: "BARGUNA", bengali: "বরগুনা" },
  { code: "JHALOKATI", bengali: "ঝালকাঠি" },
  { code: "SYLHET", bengali: "সিলেট" },
  { code: "MOULVIBAZAR", bengali: "মৌলভীবাজার" },
  { code: "HABIGANJ", bengali: "হবিগঞ্জ" },
  { code: "SUNAMGANJ", bengali: "সুনামগঞ্জ" },
  { code: "RANGPUR", bengali: "রংপুর" },
  { code: "DINAJPUR", bengali: "দিনাজপুর" },
  { code: "KURIGRAM", bengali: "কুড়িগ্রাম" },
  { code: "GAIBANDHA", bengali: "গাইবান্ধা" },
  { code: "NILPHAMARI", bengali: "নীলফামারী" },
  { code: "PANCHAGARH", bengali: "পঞ্চগড়" },
  { code: "THAKURGAON", bengali: "ঠাকুরগাঁও" },
  { code: "LALMONIRHAT", bengali: "লালমনিরহাট" },
  { code: "MYMENSINGH", bengali: "ময়মনসিংহ" },
  { code: "JAMALPUR", bengali: "জামালপুর" },
  { code: "NETROKONA", bengali: "নেত্রকোণা" },
  { code: "SHERPUR", bengali: "শেরপুর" },
];

export const BRTA_CLASS_CODES: Record<VehicleType, { code: string; bengali: string }[]> = {
  bike: [
    { code: "E", bengali: "এ" },
    { code: "HA", bengali: "হ" },
    { code: "LA", bengali: "ল" },
  ],
  car: [
    { code: "KA", bengali: "ক" },
    { code: "KHA", bengali: "খ" },
    { code: "GA", bengali: "গ" },
    { code: "BHA", bengali: "ভ" },
    { code: "GHA", bengali: "ঘ" },
    { code: "CHA", bengali: "চ" },
    { code: "CHHA", bengali: "ছ" },
    { code: "PA", bengali: "প" },
  ],
  cng: [
    { code: "THA", bengali: "থ" },
    { code: "DA", bengali: "দ" },
  ],
};

const SORTED_REGIONS = [...BRTA_REGIONS].sort((a, b) => b.code.length - a.code.length);

const BENGALI_TO_ASCII: Record<string, string> = {
  "০": "0",
  "১": "1",
  "২": "2",
  "৩": "3",
  "৪": "4",
  "৫": "5",
  "৬": "6",
  "৭": "7",
  "৮": "8",
  "৯": "9",
};

/** Converts Bengali numerals (০-৯) to ASCII digits (0-9). */
export function toAsciiDigits(raw: string): string {
  return raw.replace(/[০-৯]/g, (ch) => BENGALI_TO_ASCII[ch] ?? ch);
}

interface BrtaSpecsApi {
  regions: BrtaRegion[];
  class_codes: BrtaClassCode[];
}

const FALLBACK_SPECS: BrtaSpecsApi = {
  regions: BRTA_REGIONS,
  class_codes: (Object.keys(BRTA_CLASS_CODES) as VehicleType[]).flatMap((vt) =>
    BRTA_CLASS_CODES[vt].map((c) => ({ ...c, vehicle_type: vt })),
  ),
};

/** Fetches canonical BRTA region and class specs from `/api/brta` with instant local fallback. */
export function useBrtaSpecs() {
  const { data } = useSWR<BrtaSpecsApi>("/api/brta", fetcher, {
    fallbackData: FALLBACK_SPECS,
    revalidateOnFocus: false,
    dedupingInterval: 60_000,
  });
  const regions = data?.regions?.length ? data.regions : BRTA_REGIONS;
  const classCodesByVehicle: Record<VehicleType, { code: string; bengali: string }[]> = {
    bike: [],
    car: [],
    cng: [],
  };
  for (const item of data?.class_codes ?? FALLBACK_SPECS.class_codes) {
    if (classCodesByVehicle[item.vehicle_type]) {
      classCodesByVehicle[item.vehicle_type].push({ code: item.code, bengali: item.bengali });
    }
  }
  return { regions, classCodesByVehicle };
}

/** Parses any plate string into { region, classCode, number6 } */
export function parsePlate(
  raw: string,
  vehicleType: VehicleType = "bike",
  regionsList: BrtaRegion[] = BRTA_REGIONS,
  classCodesMap: Record<VehicleType, { code: string; bengali: string }[]> = BRTA_CLASS_CODES,
): { region: string; classCode: string; number6: string } {
  let clean = toAsciiDigits(raw).trim().toUpperCase().replace(/_/g, " ");
  if (clean.startsWith("COXS BAZAR")) {
    clean = `COX'S BAZAR${clean.slice("COXS BAZAR".length)}`;
  }
  const available = classCodesMap[vehicleType] || BRTA_CLASS_CODES[vehicleType];
  const fallbackClass = available?.[0]?.code ?? "HA";
  const sortedRegions = [...regionsList].sort((a, b) => b.code.length - a.code.length);

  for (const r of sortedRegions) {
    const regNorm = r.code.replace(/_/g, " ");
    if (clean.startsWith(regNorm)) {
      const rest = clean.slice(regNorm.length).trim().replace(/^[ -]+/, "");
      const match = rest.match(/^([A-Z]+)[\s-_]*(\d{2})[\s-_]*(\d{4})$/);
      if (match) {
        return {
          region: r.code,
          classCode: match[1],
          number6: `${match[2]}-${match[3]}`,
        };
      }
      // Partial or digits without hyphen
      const digitsOnly = rest.replace(/\D/g, "").slice(0, 6);
      const lettersOnly = rest.replace(/[^A-Z]/g, "");
      const matchedClass =
        available?.find((c) => c.code === lettersOnly)?.code ||
        lettersOnly ||
        fallbackClass;
      const formattedNum =
        digitsOnly.length > 2 ? `${digitsOnly.slice(0, 2)}-${digitsOnly.slice(2)}` : digitsOnly;
      return {
        region: r.code,
        classCode: matchedClass,
        number6: formattedNum,
      };
    }
  }

  return {
    region: "DHAKA METRO",
    classCode: fallbackClass,
    number6: "",
  };
}

/** Formats into standard <A> <B>-<C> */
export function formatPlate(region: string, classCode: string, number6: string): string {
  const digits = toAsciiDigits(number6).replace(/\D/g, "").slice(0, 6);
  const formattedNum = digits.length > 2 ? `${digits.slice(0, 2)}-${digits.slice(2)}` : digits;
  if (!region.trim() || !classCode.trim() || !formattedNum) return "";
  return `${region.trim().toUpperCase()} ${classCode.trim().toUpperCase()}-${formattedNum}`;
}

const BD_PHONE_RE = /^\+8801[3-9]\d{8}$/;
const BRTA_DL_RE = /^([A-Z]{2,3})[\s\-_]*(\d{7})(?:[\s\-_]*([A-Z]\d{4,5}))?$/;

/** Normalize a Bangladesh mobile number into +8801XXXXXXXXX when valid. */
export function normalizeBdPhone(raw: string): string {
  const compact = toAsciiDigits(raw).trim().replace(/[\s()-]+/g, "");
  if (compact.startsWith("01") && compact.length === 11 && /^\d+$/.test(compact)) {
    return `+88${compact}`;
  }
  if (compact.startsWith("8801") && compact.length === 13 && /^\d+$/.test(compact)) {
    return `+${compact}`;
  }
  return compact;
}

/** Validate a Bangladesh mobile operator number (+88013-019). */
export function isValidBdPhone(raw: string): boolean {
  return BD_PHONE_RE.test(normalizeBdPhone(raw));
}

/** Normalize a BRTA Driving Licence number into <CIRCLE>-<7 DIGITS>[<SUFFIX>]. */
export function normalizeDrivingLicense(raw: string): string {
  const clean = toAsciiDigits(raw).trim().toUpperCase();
  const match = clean.match(BRTA_DL_RE);
  if (!match) return clean;
  const [, prefix, serial, suffix] = match;
  return `${prefix}-${serial}${suffix ?? ""}`;
}

/** Validate a BRTA Smart Card or legacy Driving Licence number. */
export function isValidDrivingLicense(raw: string): boolean {
  return BRTA_DL_RE.test(toAsciiDigits(raw).trim().toUpperCase());
}

