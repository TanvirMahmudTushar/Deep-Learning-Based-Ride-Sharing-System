"use client";

import { useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import { toast } from "sonner";
import { AlertTriangle, Banknote, Check, Clock, CornerDownRight, ExternalLink, Layers, Loader2, MapPin, Navigation, Navigation2, Phone, ShieldAlert, Star, X } from "lucide-react";
import { TripStatusBadge, VehicleTag } from "@/components/ride-bits";
import { RiderCancelDialog } from "@/components/rider/cancel-dialog";
import { TripChat } from "@/components/trip-chat";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Switch } from "@/components/ui/switch";
import { SPRING_UI } from "@/components/ui/motion";
import { api, apiWithRetry } from "@/lib/api";
import { formatTaka } from "@/lib/format";
import { haversineKm } from "@/lib/geo";
import { riderKm, riderMinutes, riderTripStatusLabel, riderVehicleLabel, translateRiderError, useRiderLang } from "@/lib/rider-i18n";
import { cn } from "@/lib/utils";
import type { LatLng, Offer, RiderMe, Trip } from "@/lib/types";

const OFFER_SECONDS = 30;
/** Start/complete further than this from the pickup/drop-off asks for a second tap. */
const FAR_KM = 0.3;
const MAX_TOLL_BDT = 500;

const DHAKA_TOLL_PRESETS: { label: string; bn: string; note: string; feeByVehicle: Record<"bike" | "cng" | "car", number> }[] = [
  { label: "Mayor Hanif Flyover", bn: "মেয়র হানিফ ফ্লাইওভার", note: "Mayor Hanif Flyover", feeByVehicle: { bike: 10, cng: 25, car: 60 } },
  { label: "Elevated Expressway", bn: "এলিভেটেড এক্সপ্রেসওয়ে", note: "Dhaka Elevated Expressway", feeByVehicle: { bike: 0, cng: 0, car: 80 } },
  { label: "Padma / Bridge Toll", bn: "সেতু টোল", note: "Bridge toll", feeByVehicle: { bike: 30, cng: 80, car: 120 } },
];

function useNow(intervalMs: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

export async function run(action: () => Promise<unknown>, success?: string) {
  const lang = typeof window !== "undefined" && window.localStorage.getItem("cholo:rider-lang") === "bn" ? "bn" : "en";
  try {
    await action();
    if (success) toast.success(success);
    return true;
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Something went wrong";
    toast.error(translateRiderError(msg, lang));
    return false;
  }
}

function initials(name: string) {
  return name
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase())
    .join("");
}

function useOfferResponder(offer: Offer, onDone: () => void, acceptMsg?: string, declineMsg?: string) {
  const { tx } = useRiderLang();
  const now = useNow(500);
  const [busy, setBusy] = useState<"accept" | "decline" | null>(null);
  const [retryNote, setRetryNote] = useState<string | null>(null);
  const expiredFired = useRef(false);
  const offerKey = `${offer.trip.id}:${offer.expires_at}:${offer.remaining_seconds}`;
  const [anchor, setAnchor] = useState<{ key: string; at: number; remaining: number }>(() => ({
    key: offerKey,
    at: Date.now(),
    remaining: Math.max(0, Math.min(OFFER_SECONDS, offer.remaining_seconds ?? (new Date(offer.expires_at).getTime() - Date.now()) / 1000)),
  }));
  if (anchor.key !== offerKey) {
    setAnchor({
      key: offerKey,
      at: Date.now(),
      remaining: Math.max(0, Math.min(OFFER_SECONDS, offer.remaining_seconds ?? (new Date(offer.expires_at).getTime() - Date.now()) / 1000)),
    });
  }
  const left = Math.max(0, Math.min(OFFER_SECONDS, anchor.remaining - (now - anchor.at) / 1000));
  const progressPct = Math.max(0, Math.min(100, (left / OFFER_SECONDS) * 100));

  useEffect(() => {
    expiredFired.current = false;
  }, [offer.trip.id, offer.expires_at]);

  useEffect(() => {
    if (left <= 0 && !busy && !expiredFired.current) {
      expiredFired.current = true;
      onDone();
    }
  }, [left, busy, onDone]);

  async function respond(kind: "accept" | "decline") {
    setBusy(kind);
    setRetryNote(null);
    await run(
      () =>
        kind === "accept"
          ? apiWithRetry(`/api/rider/offers/${offer.trip.id}/accept`, {
              method: "POST",
              onRetry: (attempt, maxRetries) =>
                setRetryNote(tx(`Retrying (${attempt}/${maxRetries})…`, `পুনরায় চেষ্টা (${attempt}/${maxRetries})…`)),
            })
          : api(`/api/rider/offers/${offer.trip.id}/decline`, { method: "POST" }),
      kind === "accept"
        ? acceptMsg ?? tx("Trip accepted. Head to the pickup.", "ট্রিপ গৃহীত হয়েছে। পিকআপে রওনা দিন।")
        : declineMsg ?? tx("Request rejected", "অনুরোধ বাতিল করা হয়েছে"),
    );
    setBusy(null);
    setRetryNote(null);
    onDone();
  }

  return { left, progressPct, busy, retryNote, respond };
}

export function OfferCard({
  offer,
  me,
  onDone,
  className,
}: {
  offer: Offer;
  me: RiderMe;
  onDone: () => void;
  className?: string;
}) {
  const { lang, tx } = useRiderLang();
  const { left, progressPct, busy, retryNote, respond } = useOfferResponder(offer, onDone);
  const t = offer.trip;
  const landmark = (offer.pickup_landmark ?? t.pickup_landmark)?.trim() || null;

  return (
    <div className={cn("space-y-3 rounded-2xl border border-ring/60 bg-background/95 p-4 shadow-2xl backdrop-blur-md", className)}>
      {/* Top countdown & vehicle row */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="size-2 shrink-0 animate-pulse rounded-full bg-emerald-400" />
          <span className="truncate text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            {tx("Incoming request", "নতুন অনুরোধ")}
          </span>
          {me.vehicle && (
            <VehicleTag
              type={me.vehicle.vehicle_type}
              label={riderVehicleLabel(me.vehicle.vehicle_type, lang)}
              className="shrink-0 text-xs"
            />
          )}
        </div>
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs font-semibold tabular-nums">
          <Clock className="size-3" /> {Math.ceil(left)}
          {tx("s", "সে.")}
        </span>
      </div>
      <Progress value={progressPct} className="h-1.5" />

      {/* Passenger photo, name, rating, distance + big fare */}
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <Avatar className="size-12 shrink-0 border border-border">
            <AvatarImage src={t.passenger_photo ?? undefined} alt={t.passenger_name} />
            <AvatarFallback className="text-sm font-semibold">{initials(t.passenger_name)}</AvatarFallback>
          </Avatar>
          <div className="min-w-0">
            <div className="truncate text-base font-semibold">{t.passenger_name}</div>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1 text-foreground">
                <Star className="size-3.5 fill-amber-300 text-amber-300" aria-hidden />
                {t.passenger_rating != null ? t.passenger_rating.toFixed(1) : tx("New passenger", "নতুন যাত্রী")}
                {t.passenger_rating_count ? <span className="text-muted-foreground">({t.passenger_rating_count})</span> : null}
              </span>
              <span>·</span>
              <span className="tabular-nums">
                {riderKm(offer.pickup_distance_km, lang)} {tx("away", "দূরে")}
                {t.pickup_eta_min != null ? ` · ~${riderMinutes(t.pickup_eta_min, lang)}` : ""}
              </span>
            </div>
          </div>
        </div>
        <div className="shrink-0 text-right">
          <div className="text-3xl font-bold leading-none tracking-tight tabular-nums">{formatTaka(t.fare_estimate)}</div>
          <div className="mt-1 text-[11px] text-muted-foreground">
            {offer.estimated_earning != null ? (
              <span className="font-medium text-emerald-400">
                {tx("Net", "নিট")} {formatTaka(offer.estimated_earning)}
              </span>
            ) : (
              <span>{tx("Gross cash", "মোট নগদ")}</span>
            )}
          </div>
        </div>
      </div>

      {/* Trip distance, duration ETA, fee & adjustment summary */}
      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
        <span className="rounded-md bg-muted px-2 py-0.5 tabular-nums text-foreground">
          {tx("Trip", "ট্রিপ")} {riderKm(t.distance_km, lang)} · ~{riderMinutes(t.predicted_eta_min, lang)}
        </span>
        {offer.commission_pct != null && (
          <span className="rounded-md bg-muted px-2 py-0.5 tabular-nums">
            {tx("Fee", "ফি")} {offer.commission_pct}%
          </span>
        )}
        {t.price_multiplier > 1 && (
          <span className="rounded-md bg-amber-500/15 px-2 py-0.5 font-medium text-amber-300 tabular-nums">
            {t.price_multiplier}x {tx("surge", "সার্জ")}
          </span>
        )}
        {!!t.fee_adjustment && (
          <span className="rounded-md bg-sky-500/15 px-2 py-0.5 font-medium text-sky-300 tabular-nums">
            {t.fee_adjustment > 0
              ? `+${formatTaka(t.fee_adjustment)} ${tx("carried fee", "পূর্ববর্তী ফি")}`
              : `${formatTaka(t.fee_adjustment)} ${tx("credit", "ক্রেডিট")}`}
          </span>
        )}
      </div>

      {/* Pickup & Destination */}
      <div className="space-y-1.5 rounded-xl bg-muted/50 px-3 py-2.5 text-sm">
        <div className="flex items-start gap-2">
          <span className="mt-1.5 size-2 shrink-0 rounded-full bg-foreground" />
          <div className="min-w-0 flex-1">
            <span className="text-[11px] text-muted-foreground">{tx("Pickup", "পিকআপ")} · </span>
            <span className="font-medium">{t.pickup_address}</span>
          </div>
        </div>
        {landmark && (
          <div
            data-testid="offer-pickup-landmark"
            className="flex items-start gap-1.5 rounded-lg border border-amber-400/35 bg-amber-400/10 px-2.5 py-1.5 text-xs text-amber-200"
          >
            <CornerDownRight className="mt-0.5 size-3.5 shrink-0 text-amber-300" />
            <div className="min-w-0">
              <span className="font-semibold">{tx("Pickup landmark:", "পিকআপ ল্যান্ডমার্ক:")} </span>
              <span className="break-words text-foreground">{landmark}</span>
            </div>
          </div>
        )}
        <div className="flex items-start gap-2">
          <span className="mt-1.5 size-2 shrink-0 rounded-full border-2 border-foreground" />
          <div className="min-w-0 flex-1">
            <span className="text-[11px] text-muted-foreground">{tx("Destination", "গন্তব্য")} · </span>
            <span className="font-medium">{t.drop_address}</span>
          </div>
        </div>
      </div>

      {t.route_warnings && t.route_warnings.length > 0 && (
        <div className="flex flex-wrap gap-1.5" data-testid="offer-corridor-warnings">
          {t.route_warnings.map((w) => (
            <span
              key={w.code}
              className="inline-flex items-center gap-1 rounded-full border border-amber-400/40 bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-medium text-amber-200"
            >
              <AlertTriangle className="size-3 shrink-0" />
              {tx(`Bike restricted: ${w.corridor}`, `বাইক নিষিদ্ধ: ${w.corridor}`)}
            </span>
          ))}
        </div>
      )}

      {/* Clearly separated Reject & Accept buttons with spring press */}
      <div className="grid grid-cols-2 gap-4 pt-0.5">
        <motion.div whileTap={{ scale: 0.97 }} whileHover={{ y: -1 }} transition={SPRING_UI}>
          <Button
            type="button"
            size="lg"
            variant="outline"
            disabled={!!busy}
            className="h-12 w-full border-red-400/40 text-red-300 hover:bg-red-500/15 hover:text-red-200"
            onClick={() => respond("decline")}
          >
            {busy === "decline" ? <Loader2 className="animate-spin" /> : <X className="size-4" />} {tx("Reject", "বাতিল")}
          </Button>
        </motion.div>
        <motion.div whileTap={{ scale: 0.97 }} whileHover={{ y: -1 }} transition={SPRING_UI}>
          <Button
            type="button"
            size="lg"
            disabled={!!busy}
            className="h-12 w-full bg-emerald-500 font-semibold text-emerald-950 hover:bg-emerald-400"
            onClick={() => respond("accept")}
          >
            {busy === "accept" ? <Loader2 className="animate-spin" /> : <Check className="size-4" />}{" "}
            {busy === "accept" && retryNote ? retryNote : tx("Accept", "গ্রহণ করুন")}
          </Button>
        </motion.div>
      </div>
    </div>
  );
}

/**
 * Compact back-to-back offer banner shown above the BottomSheet while finishing a current drop-off.
 * Intentionally compact so it never covers ActiveTripCard's "Complete Trip" action on 390x844 screens.
 */
export function ChainedOfferBanner({
  offer,
  onDone,
  className,
}: {
  offer: Offer;
  onDone: () => void;
  className?: string;
}) {
  const { lang, tx } = useRiderLang();
  const { left, progressPct, busy, retryNote, respond } = useOfferResponder(
    offer,
    onDone,
    tx("Next ride queued! Complete this trip to start it.", "পরবর্তী রাইড কিউ করা হয়েছে! এটি শেষ হলে শুরু হবে।"),
    tx("Chained offer declined", "পরবর্তী অনুরোধ বাতিল করা হয়েছে"),
  );
  const t = offer.trip;
  const landmark = (offer.pickup_landmark ?? t.pickup_landmark)?.trim() || null;

  return (
    <div
      data-testid="chained-offer-banner"
      className={cn(
        "space-y-1.5 rounded-2xl border border-emerald-400/45 bg-background/95 p-2.5 shadow-xl backdrop-blur-md",
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Layers className="size-3.5 shrink-0 text-emerald-400" />
          <span className="truncate text-[11px] font-semibold uppercase tracking-wide text-emerald-300">
            {tx("Next ride near drop-off", "ড্রপ-অফের কাছে পরবর্তী রাইড")}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <span className="text-sm font-bold tabular-nums">{formatTaka(t.fare_estimate)}</span>
          <span className="inline-flex items-center gap-0.5 rounded-full bg-muted px-1.5 py-0.5 text-[11px] font-semibold tabular-nums">
            <Clock className="size-2.5" /> {Math.ceil(left)}
            {tx("s", "সে.")}
          </span>
        </div>
      </div>

      <Progress value={progressPct} className="h-1" />

      <div className="flex items-center justify-between gap-2 text-xs">
        <div className="min-w-0 flex-1 truncate">
          <span className="font-medium">{t.passenger_name}</span>
          <span className="text-muted-foreground"> · {t.pickup_address}</span>
          {landmark && <span className="text-amber-300"> ({landmark})</span>}
        </div>
        <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
          +{riderKm(offer.pickup_distance_km, lang)} · {riderKm(t.distance_km, lang)}
        </span>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!!busy}
          className="h-8 border-red-400/40 text-xs text-red-300 hover:bg-red-500/15"
          onClick={() => void respond("decline")}
        >
          {busy === "decline" ? <Loader2 className="size-3.5 animate-spin" /> : <X className="size-3.5" />}{" "}
          {tx("Decline", "বাতিল")}
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={!!busy}
          className="h-8 bg-emerald-500 text-xs font-semibold text-emerald-950 hover:bg-emerald-400"
          onClick={() => void respond("accept")}
        >
          {busy === "accept" ? <Loader2 className="size-3.5 animate-spin" /> : <Check className="size-3.5" />}{" "}
          {busy === "accept" && retryNote ? retryNote : tx("Queue Next Ride", "পরবর্তীটি গ্রহণ করুন")}
        </Button>
      </div>
    </div>
  );
}

/** Shows the already-accepted queued trip inside the sheet without interfering with the current drop-off. */
export function QueuedTripBanner({ trip, onChanged }: { trip: Trip; onChanged: () => void }) {
  const { lang, tx } = useRiderLang();
  const [busy, setBusy] = useState(false);

  async function release() {
    setBusy(true);
    const ok = await run(
      () => api(`/api/rider/trips/${trip.id}/cancel`, { json: { reason: "other" } }),
      tx("Queued ride released", "কিউ করা রাইড ছেড়ে দেওয়া হয়েছে"),
    );
    setBusy(false);
    if (ok) onChanged();
  }

  return (
    <div
      data-testid="queued-trip-banner"
      className="space-y-1.5 rounded-xl border border-emerald-400/35 bg-emerald-500/10 p-3 text-xs"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5 font-semibold text-emerald-300">
          <Layers className="size-3.5 shrink-0" />
          <span className="truncate">{tx("Queued next trip (starts after drop-off)", "পরবর্তী কিউ করা ট্রিপ (ড্রপ-অফের পর শুরু)")}</span>
        </div>
        <span className="shrink-0 font-bold tabular-nums text-foreground">{formatTaka(trip.fare_estimate)}</span>
      </div>
      <div className="text-muted-foreground">
        <span className="font-medium text-foreground">{trip.passenger_name}</span> · {trip.pickup_address}
        {trip.pickup_landmark ? ` (${trip.pickup_landmark})` : ""} · {riderKm(trip.distance_km, lang)}
      </div>
      <div className="flex items-center justify-between gap-2 pt-0.5">
        <span className="text-[11px] text-muted-foreground">
          {tx("Activates automatically when you complete this ride.", "বর্তমান ট্রিপ শেষ করলে স্বয়ংক্রিয়ভাবে চালু হবে।")}
        </span>
        <Button type="button" size="sm" variant="ghost" className="h-7 shrink-0 px-2 text-xs text-red-300 hover:text-red-200" disabled={busy} onClick={() => void release()}>
          {busy ? <Loader2 className="size-3 animate-spin" /> : tx("Release", "ছেড়ে দিন")}
        </Button>
      </div>
    </div>
  );
}

export function ActiveTripCard({
  trip,
  position,
  canAutoDrive,
  onChanged,
}: {
  trip: Trip;
  position: LatLng | null;
  canAutoDrive: boolean;
  onChanged: () => void;
}) {
  const { lang, isBn, tx } = useRiderLang();
  const [busy, setBusy] = useState(false);
  const [confirmFar, setConfirmFar] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [safetyOpen, setSafetyOpen] = useState(false);
  const [safetyKind, setSafetyKind] = useState<"rider_sos" | "traffic_stop_checkin">("rider_sos");
  const [safetyNote, setSafetyNote] = useState("");
  const [safetyBusy, setSafetyBusy] = useState(false);
  const [tollOpen, setTollOpen] = useState(false);
  const [tollFeeInput, setTollFeeInput] = useState(() => (trip.toll_fee ? String(trip.toll_fee) : ""));
  const [tollNoteInput, setTollNoteInput] = useState(() => trip.toll_note ?? "");
  const [tollBusy, setTollBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [retryNote, setRetryNote] = useState<string | null>(null);

  // Status steps:
  // 1. to_pickup (accepted && !trip.arrived_at)
  // 2. at_pickup (accepted && trip.arrived_at)
  // 3. ongoing (ongoing)
  const stage =
    trip.status === "accepted"
      ? trip.arrived_at
        ? "at_pickup"
        : "to_pickup"
      : trip.status === "ongoing"
        ? "ongoing"
        : "other";

  useEffect(() => {
    setConfirmFar(false);
    setCancelOpen(false);
    setSafetyOpen(false);
    setTollOpen(false);
    setTollFeeInput(trip.toll_fee ? String(trip.toll_fee) : "");
    setTollNoteInput(trip.toll_note ?? "");
    setActionError(null);
    setRetryNote(null);
  }, [trip.id, trip.status, stage, trip.toll_fee, trip.toll_note]);

  function parsedToll(): { valid: boolean; fee: number; note: string } {
    const raw = tollFeeInput.trim();
    if (!raw) return { valid: true, fee: 0, note: "" };
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0 || n > MAX_TOLL_BDT) return { valid: false, fee: 0, note: "" };
    return { valid: true, fee: Math.round(n * 100) / 100, note: tollNoteInput.trim() };
  }

  async function saveTollOnly() {
    const parsed = parsedToll();
    if (!parsed.valid) {
      toast.error(isBn ? `টোল ৳0 থেকে ৳${MAX_TOLL_BDT} এর মধ্যে হতে হবে` : `Toll fee must be between ৳0 and ৳${MAX_TOLL_BDT}`);
      return;
    }
    setTollBusy(true);
    const ok = await run(
      () => api(`/api/rider/trips/${trip.id}/toll`, { json: { toll_fee: parsed.fee, toll_note: parsed.note } }),
      parsed.fee > 0 ? tx("Toll saved to trip total", "ট্রিপের মোটে টোল যোগ হয়েছে") : tx("Toll cleared", "টোল মুছে ফেলা হয়েছে"),
    );
    setTollBusy(false);
    if (ok) {
      setTollOpen(false);
      onChanged();
    }
  }

  async function submitSafety() {
    setSafetyBusy(true);
    try {
      await api(`/api/rider/trips/${trip.id}/sos`, {
        json: {
          kind: safetyKind,
          note: safetyNote.trim(),
          lat: position?.lat ?? null,
          lng: position?.lng ?? null,
        },
      });
      toast.success(
        safetyKind === "rider_sos"
          ? tx("Emergency SOS sent to Support.", "সাপোর্টে জরুরি SOS পাঠানো হয়েছে।")
          : tx("Traffic-stop check-in logged with Support.", "ট্রাফিক-স্টপ চেক-ইন সাপোর্টে নথিভুক্ত হয়েছে।"),
      );
      setSafetyOpen(false);
      setSafetyNote("");
      onChanged();
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Could not send safety alert";
      toast.error(translateRiderError(msg, lang));
    } finally {
      setSafetyBusy(false);
    }
  }

  const target = stage === "ongoing" ? trip.drop : trip.pickup;
  const distanceKm = position ? haversineKm(position, target) : null;
  const far = distanceKm != null && distanceKm > FAR_KM;

  async function act(path: string, success: string, json?: unknown) {
    setBusy(true);
    setActionError(null);
    setRetryNote(null);
    try {
      const critical = path === "arrived" || path === "start" || path === "complete";
      const req = {
        ...(json === undefined ? { method: "POST" } : { json }),
        onRetry: (attempt: number, maxRetries: number) =>
          setRetryNote(
            tx(
              `Connection unstable — retrying (${attempt}/${maxRetries})…`,
              `সংযোগ অস্থির — পুনরায় চেষ্টা (${attempt}/${maxRetries})…`,
            ),
          ),
      };
      await (critical ? apiWithRetry(`/api/rider/trips/${trip.id}/${path}`, req) : api(`/api/rider/trips/${trip.id}/${path}`, req));
      toast.success(success);
      onChanged();
    } catch (e) {
      const raw = e instanceof Error ? e.message : "Something went wrong";
      const msg = translateRiderError(raw, lang);
      setActionError(msg);
      toast.error(msg);
    } finally {
      setBusy(false);
      setRetryNote(null);
      setConfirmFar(false);
    }
  }

  function handleAction() {
    if (far && !confirmFar && !trip.auto_drive && (stage === "to_pickup" || stage === "ongoing")) {
      setConfirmFar(true);
      return;
    }
    if (stage === "to_pickup") {
      void act("arrived", tx("Arrived at pickup. Passenger notified.", "পিকআপে পৌঁছেছেন। যাত্রীকে জানানো হয়েছে।"));
    } else if (stage === "at_pickup") {
      void act("start", tx("Trip started. Heading to destination.", "ট্রিপ শুরু হয়েছে। গন্তব্যের দিকে এগিয়ে যান।"));
    } else if (stage === "ongoing") {
      const parsed = parsedToll();
      if (!parsed.valid) {
        toast.error(isBn ? `টোল ৳0 থেকে ৳${MAX_TOLL_BDT} এর মধ্যে হতে হবে` : `Toll fee must be between ৳0 and ৳${MAX_TOLL_BDT}`);
        setConfirmFar(false);
        return;
      }
      const changed = parsed.fee !== (trip.toll_fee ?? 0) || (parsed.fee > 0 && parsed.note !== (trip.toll_note ?? ""));
      void act(
        "complete",
        tx("Trip completed. Collect the cash.", "ট্রিপ সম্পন্ন হয়েছে। নগদ অর্থ বুঝে নিন।"),
        changed ? { toll_fee: parsed.fee, toll_note: parsed.note } : undefined,
      );
    }
  }

  const isBikeNav = (trip.navigation_mode ?? (trip.vehicle_type === "bike" ? "two_wheeler" : "driving")) === "two_wheeler";
  const gmapsNavUrl = `https://www.google.com/maps/dir/?api=1&destination=${target.lat},${target.lng}&travelmode=${isBikeNav ? "two-wheeler" : "driving"}`;
  const osmNavUrl =
    position && Number.isFinite(position.lat) && Number.isFinite(position.lng)
      ? `https://www.openstreetmap.org/directions?engine=${isBikeNav ? "fossgis_osrm_bike" : "fossgis_osrm_car"}&route=${position.lat},${position.lng};${target.lat},${target.lng}`
      : `https://www.openstreetmap.org/?mlat=${target.lat}&mlon=${target.lng}#map=16/${target.lat}/${target.lng}`;

  const etaDisplay =
    stage === "to_pickup"
      ? (trip.live_eta_min ?? trip.pickup_eta_min)
      : (trip.live_eta_min ?? trip.predicted_eta_min);

  return (
    <div className="space-y-4 rounded-xl border p-4 shadow-sm bg-card">
      {/* 3-Step Navigation Stepper */}
      <div className="grid grid-cols-3 gap-1.5 text-center text-[11px] sm:text-xs">
        <div
          className={cn(
            "flex items-center justify-center truncate rounded-lg border px-1.5 py-1.5 transition-all",
            stage === "to_pickup"
              ? "bg-primary/10 border-primary font-semibold text-primary shadow-xs"
              : trip.arrived_at || stage === "ongoing"
                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-400 font-medium"
                : "border-border/60 text-muted-foreground"
          )}
        >
          {tx("1. To Pickup", "১. পিকআপে")}
        </div>
        <div
          className={cn(
            "flex items-center justify-center truncate rounded-lg border px-1.5 py-1.5 transition-all",
            stage === "at_pickup"
              ? "bg-emerald-500/15 border-emerald-500 font-semibold text-emerald-400 shadow-xs"
              : stage === "ongoing"
                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-400 font-medium"
                : "border-border/60 text-muted-foreground"
          )}
        >
          {tx("2. At Pickup", "২. উপস্থিত")}
        </div>
        <div
          className={cn(
            "flex items-center justify-center truncate rounded-lg border px-1.5 py-1.5 transition-all",
            stage === "ongoing"
              ? "bg-primary/10 border-primary font-semibold text-primary shadow-xs"
              : "border-border/60 text-muted-foreground"
          )}
        >
          {tx("3. On Trip", "৩. যাত্রায়")}
        </div>
      </div>

      <div className="flex items-center justify-between gap-2">
        <TripStatusBadge
          status={trip.status}
          label={
            stage === "to_pickup"
              ? tx("Heading to pickup", "পিকআপের পথে")
              : stage === "at_pickup"
                ? tx("At pickup", "পিকআপে পৌঁছেছেন")
                : stage === "ongoing"
                  ? tx("Trip in progress", "ট্রিপ চলছে")
                  : riderTripStatusLabel(trip.status, lang)
          }
        />
        <span className="text-right">
          <span className="block font-semibold tabular-nums text-base">
            {formatTaka(Math.max(0, trip.fare_estimate + (trip.fee_adjustment ?? 0) + (trip.toll_fee ?? 0)))} {tx("cash", "নগদ")}
          </span>
          {(!!trip.fee_adjustment || !!(trip.toll_fee ?? 0)) && (
            <span className="block text-xs text-muted-foreground">
              {[
                trip.fee_adjustment
                  ? trip.fee_adjustment > 0
                    ? `${tx("incl.", "সহ")} ${formatTaka(trip.fee_adjustment)} ${tx("earlier fee", "পূর্ববর্তী ফি")}`
                    : `${tx("after", "বাদে")} ${formatTaka(-trip.fee_adjustment)} ${tx("credit", "ক্রেডিট")}`
                  : null,
                (trip.toll_fee ?? 0) > 0
                  ? `${tx("incl.", "সহ")} ${formatTaka(trip.toll_fee)} ${tx("toll", "টোল")}`
                  : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          )}
        </span>
      </div>

      {/* Passenger Details & Quick Contact */}
      <div className="flex items-center justify-between gap-2 rounded-lg bg-muted/40 p-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <Avatar className="size-10 shrink-0 border">
            <AvatarImage src={trip.passenger_photo ?? undefined} alt={trip.passenger_name} />
            <AvatarFallback className="text-xs font-semibold">{initials(trip.passenger_name)}</AvatarFallback>
          </Avatar>
          <div className="min-w-0">
            <div className="truncate text-xs text-muted-foreground">{tx("Passenger", "যাত্রী")}</div>
            <div className="truncate font-medium">{trip.passenger_name}</div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            type="button"
            variant={trip.rider_sos_active ? "destructive" : "outline"}
            size="sm"
            className={cn(
              "h-9 rounded-full px-3 text-xs font-semibold",
              !trip.rider_sos_active && "border-red-500/40 text-red-300 hover:bg-red-500/10 hover:text-red-200",
            )}
            onClick={() => {
              setSafetyKind("rider_sos");
              setSafetyOpen(true);
            }}
          >
            <ShieldAlert className="size-3.5" />
            {trip.rider_sos_active
              ? tx("SOS Sent", "SOS পাঠানো হয়েছে")
              : trip.traffic_stop_active
                ? tx("Checked in", "চেক-ইন হয়েছে")
                : tx("SOS", "জরুরি")}
          </Button>
          {trip.passenger_phone && (
            <motion.div whileTap={{ scale: 0.97 }} whileHover={{ y: -1 }} transition={SPRING_UI}>
              <Button variant="outline" size="icon" className="size-9 rounded-full" asChild>
                <a href={`tel:${trip.passenger_phone}`} aria-label={tx("Call passenger", "যাত্রীকে কল করুন")}>
                  <Phone className="size-4" />
                </a>
              </Button>
            </motion.div>
          )}
        </div>
      </div>

      {/* Route & Navigation Target Card */}
      <div className="space-y-2 rounded-xl bg-muted/50 p-3.5 text-sm">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            {stage === "ongoing"
              ? tx("Destination Drop-off", "গন্তব্য (ড্রপ-অফ)")
              : stage === "at_pickup"
                ? tx("Pickup Point (Arrived)", "পিকআপ পয়েন্ট (উপস্থিত)")
                : tx("Go to Pickup", "পিকআপে যান")}
          </span>
          <span className="shrink-0 text-xs font-medium tabular-nums text-foreground">
            {distanceKm != null ? `${riderKm(distanceKm, lang)} ${tx("away", "দূরে")}` : tx("Locating…", "অবস্থান নির্ণয় হচ্ছে…")}
            {etaDisplay != null ? ` · ~${riderMinutes(etaDisplay, lang)}` : ""}
          </span>
        </div>
        <div className="space-y-1.5">
          <div className={cn("flex items-start gap-2", stage === "ongoing" ? "text-xs text-muted-foreground" : "text-sm font-medium text-foreground")}>
            <span className={cn("mt-1.5 size-2 shrink-0 rounded-full", stage === "ongoing" ? "bg-muted-foreground/50" : "bg-foreground")} />
            <span className="min-w-0 leading-snug">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground mr-1.5">
                {tx("Pickup", "পিকআপ")}
              </span>
              {trip.pickup_address}
            </span>
          </div>
          {trip.pickup_landmark && (
            <div
              data-testid="active-pickup-landmark"
              className={cn(
                "flex items-start gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs",
                stage === "ongoing"
                  ? "border-border/70 bg-background/60 text-muted-foreground"
                  : "border-amber-400/40 bg-amber-400/12 text-amber-200",
              )}
            >
              <CornerDownRight className={cn("mt-0.5 size-3.5 shrink-0", stage === "ongoing" ? "text-muted-foreground" : "text-amber-300")} />
              <div className="min-w-0">
                <span className="font-semibold">{tx("Pickup note:", "পিকআপ নির্দেশনা:")} </span>
                <span className="break-words text-foreground">{trip.pickup_landmark}</span>
              </div>
            </div>
          )}
          <div className={cn("flex items-start gap-2", stage === "ongoing" ? "text-sm font-medium text-foreground" : "text-xs text-muted-foreground")}>
            <MapPin className={cn("mt-0.5 size-3.5 shrink-0", stage === "ongoing" ? "text-primary" : "text-muted-foreground")} />
            <span className="min-w-0 leading-snug">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground mr-1.5">
                {tx("Drop-off", "গন্তব্য")}
              </span>
              {trip.drop_address}
            </span>
          </div>
        </div>

        {/* Turn-by-Turn External Navigation Links */}
        <div className="flex items-center gap-2 pt-1">
          <motion.a
            href={gmapsNavUrl}
            target="_blank"
            rel="noopener noreferrer"
            data-nav-mode={isBikeNav ? "two-wheeler" : "driving"}
            whileHover={{ y: -1 }}
            whileTap={{ scale: 0.97 }}
            transition={SPRING_UI}
            className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-background border px-3 py-2 text-xs font-semibold shadow-xs hover:bg-muted"
          >
            <Navigation2 className="size-3.5 text-primary" />{" "}
            {isBikeNav ? tx("Bike Route (Maps)", "বাইক রুট (গুগল ম্যাপ)") : tx("Drive Route (Maps)", "গাড়ির রুট (গুগল ম্যাপ)")}
          </motion.a>
          <motion.a
            href={osmNavUrl}
            target="_blank"
            rel="noopener noreferrer"
            data-nav-mode={isBikeNav ? "two-wheeler" : "driving"}
            whileHover={{ y: -1 }}
            whileTap={{ scale: 0.97 }}
            transition={SPRING_UI}
            className="inline-flex items-center justify-center gap-1 rounded-lg bg-background border px-2.5 py-2 text-xs text-muted-foreground hover:bg-muted"
            title={
              isBikeNav
                ? tx("OpenStreetMap two-wheeler directions", "ওপেনস্ট্রিটম্যাপ বাইক দিকনির্দেশ")
                : tx("OpenStreetMap driving directions", "ওপেনস্ট্রিটম্যাপ গাড়ির দিকনির্দেশ")
            }
          >
            {isBikeNav ? tx("OSM Bike", "OSM বাইক") : "OSM"} <ExternalLink className="size-3" />
          </motion.a>
        </div>

        {trip.route_warnings && trip.route_warnings.length > 0 && (
          <div className="space-y-1.5 pt-1" data-testid="bike-corridor-warning">
            {trip.route_warnings.map((w) => (
              <div
                key={w.code}
                className="flex items-start gap-2 rounded-lg border border-amber-400/40 bg-amber-500/12 px-2.5 py-2 text-xs text-amber-200"
              >
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-300" />
                <div className="min-w-0">
                  <div className="font-semibold text-foreground">{w.corridor}</div>
                  <div className="text-[11px] leading-snug">{isBn ? w.bn_message : w.message}</div>
                </div>
              </div>
            ))}
          </div>
        )}

        {stage === "at_pickup" && (
          <div className="mt-1 flex items-center gap-2 rounded-lg bg-emerald-500/10 border border-emerald-500/30 p-2 text-xs text-emerald-400">
            <Check className="size-4 shrink-0" />
            <span>{tx("You're at pickup! Passenger has been notified.", "আপনি পিকআপে পৌঁছেছেন! যাত্রীকে জানানো হয়েছে।")}</span>
          </div>
        )}
      </div>

      <TripChat basePath={`/api/rider/trips/${trip.id}`} otherName={trip.passenger_name.split(" ")[0]} canSend />

      {stage === "ongoing" && (
        <div className="space-y-2.5 rounded-xl border p-3">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs font-semibold">
                {tx("Bridge / Flyover Toll", "সেতু / ফ্লাইওভার টোল")}
                {(trip.toll_fee ?? 0) > 0 && (
                  <span className="ml-1.5 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-300 tabular-nums">
                    +{formatTaka(trip.toll_fee)}
                  </span>
                )}
              </div>
              <div className="truncate text-[11px] text-muted-foreground">
                {(trip.toll_fee ?? 0) > 0
                  ? `${trip.toll_note || tx("Added to passenger cash total", "যাত্রীর মোট বিলে যুক্ত")} (0% ${tx("cut", "ফি")})`
                  : tx("Log pass-through Dhaka toll before completing ride", "ট্রিপ শেষের আগে ফ্লাইওভার/সেতু টোল যুক্ত করুন")}
              </div>
            </div>
            <Button type="button" size="sm" variant="outline" className="h-8 shrink-0 text-xs" onClick={() => setTollOpen((v) => !v)}>
              {tollOpen ? tx("Hide", "লুকান") : (trip.toll_fee ?? 0) > 0 ? tx("Edit", "বদলান") : tx("Add Toll", "টোল যোগ")}
            </Button>
          </div>
          {tollOpen && (
            <div className="space-y-2.5 border-t pt-2.5">
              <div className="flex flex-wrap gap-1.5">
                {DHAKA_TOLL_PRESETS.filter((p) => p.feeByVehicle[trip.vehicle_type] > 0).map((preset) => {
                  const amount = preset.feeByVehicle[trip.vehicle_type];
                  return (
                    <button
                      key={preset.note}
                      type="button"
                      onClick={() => {
                        setTollFeeInput(String(amount));
                        setTollNoteInput(preset.note);
                      }}
                      className="rounded-full border bg-muted/40 px-2.5 py-1 text-[11px] font-medium hover:bg-muted"
                    >
                      {isBn ? preset.bn : preset.label} · {formatTaka(amount)}
                    </button>
                  );
                })}
                {(tollFeeInput || (trip.toll_fee ?? 0) > 0) && (
                  <button
                    type="button"
                    onClick={() => {
                      setTollFeeInput("0");
                      setTollNoteInput("");
                    }}
                    className="rounded-full border px-2.5 py-1 text-[11px] text-muted-foreground hover:text-foreground"
                  >
                    {tx("Clear (৳0)", "মুছুন (৳0)")}
                  </button>
                )}
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div className="space-y-1">
                  <Label htmlFor="active-toll-amount" className="text-[11px]">
                    {tx("Amount (৳)", "পরিমাণ (৳)")}
                  </Label>
                  <Input
                    id="active-toll-amount"
                    type="number"
                    min={0}
                    max={MAX_TOLL_BDT}
                    step="1"
                    value={tollFeeInput}
                    onChange={(e) => setTollFeeInput(e.target.value)}
                    placeholder="0"
                    className="h-9 text-sm tabular-nums"
                  />
                </div>
                <div className="col-span-2 space-y-1">
                  <Label htmlFor="active-toll-note" className="text-[11px]">
                    {tx("Bridge / flyover note", "ফ্লাইওভার / সেতুর নাম")}
                  </Label>
                  <Input
                    id="active-toll-note"
                    value={tollNoteInput}
                    onChange={(e) => setTollNoteInput(e.target.value)}
                    maxLength={120}
                    placeholder={tx("e.g. Mayor Hanif Flyover", "যেমন: মেয়র হানিফ ফ্লাইওভার")}
                    className="h-9 text-xs"
                  />
                </div>
              </div>
              <Button type="button" size="sm" className="h-9 w-full" disabled={tollBusy} onClick={() => void saveTollOnly()}>
                {tollBusy && <Loader2 className="size-3.5 animate-spin" />}
                {tx("Save Toll", "টোল সংরক্ষণ করুন")}
              </Button>
            </div>
          )}
        </div>
      )}

      {trip.has_alert && (
        <Alert variant="destructive">
          <ShieldAlert />
          <AlertTitle>{tx("Safety check raised", "নিরাপত্তা যাচাই সতর্কতা")}</AlertTitle>
          <AlertDescription>
            {tx(
              "Your route or stop duration was flagged for review. Please proceed safely along the route.",
              "আপনার রুট বা যাত্রাবিরতির সময় পর্যালোচনার জন্য চিহ্নিত হয়েছে। অনুগ্রহ করে নিরাপদ পথে এগিয়ে যান।",
            )}
          </AlertDescription>
        </Alert>
      )}

      {canAutoDrive && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-dashed p-3">
          <div>
            <Label htmlFor="auto-drive" className="text-sm font-medium">
              {tx("Auto-drive (demo simulator)", "অটো-ড্রাইভ (ডেমো সিমুলেটর)")}
            </Label>
            <p className="text-xs text-muted-foreground">
              {trip.auto_drive
                ? tx("The simulator is driving the route.", "সিমুলেটর রুট অনুযায়ী গাড়ি চালাচ্ছে।")
                : tx("Let the simulator drive this trip.", "সিমুলেটরকে এই ট্রিপটি চালাতে দিন।")}
            </p>
          </div>
          <Switch
            id="auto-drive"
            checked={trip.auto_drive}
            disabled={busy}
            onCheckedChange={(v) =>
              act("auto-drive", v ? tx("Auto-drive on", "অটো-ড্রাইভ চালু") : tx("Auto-drive off", "অটো-ড্রাইভ বন্ধ"), { enabled: v })
            }
          />
        </div>
      )}

      {retryNote && (
        <Alert className="border-amber-400/40 bg-amber-400/10 py-2 text-xs text-amber-200" data-testid="retrying-transition-alert">
          <Loader2 className="size-3.5 animate-spin" />
          <AlertDescription className="text-xs text-amber-200">{retryNote}</AlertDescription>
        </Alert>
      )}

      {actionError && (
        <Alert variant="destructive">
          <AlertDescription className="break-words">{actionError}</AlertDescription>
        </Alert>
      )}

      {confirmFar && (
        <p className="text-xs font-medium text-amber-300">
          {isBn
            ? `আপনি ${stage === "ongoing" ? "গন্তব্য" : "পিকআপ"} থেকে ${riderKm(distanceKm, lang)} দূরে আছেন। নিশ্চিত করতে আবার ট্যাপ করুন।`
            : `You are ${riderKm(distanceKm, lang)} from the ${stage === "ongoing" ? "drop-off" : "pickup"}. Tap again to confirm.`}
        </p>
      )}

      {/* Primary Status Step Action Button */}
      <div className={trip.status === "accepted" ? "grid grid-cols-3 gap-2" : "w-full"}>
        {trip.status === "accepted" && (
          <motion.div whileTap={{ scale: 0.97 }} whileHover={{ y: -1 }} transition={SPRING_UI}>
            <Button
              type="button"
              variant="destructive"
              disabled={busy}
              className="h-12 w-full font-medium"
              onClick={() => setCancelOpen(true)}
            >
              {tx("Cancel", "বাতিল")}
            </Button>
          </motion.div>
        )}

        <motion.div
          className={trip.status === "accepted" ? "col-span-2" : "w-full"}
          whileTap={{ scale: 0.97 }}
          whileHover={{ y: -1 }}
          transition={SPRING_UI}
        >
          <Button
            type="button"
            className={cn(
              "h-12 w-full font-semibold text-base shadow-sm",
              stage === "to_pickup" && "bg-emerald-500 text-emerald-950 hover:bg-emerald-400",
              stage === "at_pickup" && "bg-primary text-primary-foreground hover:bg-primary/90",
              stage === "ongoing" && "bg-emerald-600 text-white hover:bg-emerald-500"
            )}
            disabled={busy}
            onClick={handleAction}
          >
            {busy ? (
              <>
                <Loader2 className="size-5 animate-spin" />
                {retryNote && <span className="ml-1.5 text-sm">{retryNote}</span>}
              </>
            ) : stage === "to_pickup" ? (
              <>
                <MapPin className="size-5 mr-1.5" />
                {confirmFar ? tx("Confirm Arrival", "পৌঁছানো নিশ্চিত করুন") : tx("I Have Arrived", "পিকআপে পৌঁছেছি")}
              </>
            ) : stage === "at_pickup" ? (
              <>
                <Navigation className="size-5 mr-1.5" />
                {confirmFar ? tx("Confirm Start", "শুরু নিশ্চিত করুন") : tx("Start Trip", "যাত্রা শুরু করুন")}
              </>
            ) : (
              <>
                <Check className="size-5 mr-1.5" />
                {confirmFar ? tx("Confirm Complete", "সমাপ্তি নিশ্চিত করুন") : tx("Complete Trip", "ট্রিপ শেষ করুন")}
              </>
            )}
          </Button>
        </motion.div>
      </div>
      <RiderCancelDialog key={trip.id} trip={trip} open={cancelOpen} onOpenChange={setCancelOpen} onCancelled={onChanged} />

      <Dialog open={safetyOpen} onOpenChange={setSafetyOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <ShieldAlert className="size-5 text-red-400" />
              {tx("Rider Safety & Check-in", "রাইডার নিরাপত্তা ও চেক-ইন")}
            </DialogTitle>
            <DialogDescription className="text-xs">
              {tx(
                "Send an immediate alert with your live GPS coordinates to Support.",
                "আপনার লাইভ জিপিএস অবস্থানসহ সাপোর্টে তাৎক্ষণিক সতর্কতা পাঠান।",
              )}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3">
            <div className="grid grid-cols-1 gap-2">
              <button
                type="button"
                onClick={() => setSafetyKind("rider_sos")}
                className={cn(
                  "rounded-xl border p-3 text-left transition-colors",
                  safetyKind === "rider_sos"
                    ? "border-red-500 bg-red-500/15 text-foreground"
                    : "border-border bg-card hover:bg-muted/40",
                )}
              >
                <div className="text-sm font-semibold text-red-300">{tx("Emergency SOS", "জরুরি SOS")}</div>
                <div className="text-xs text-muted-foreground">
                  {tx(
                    "Critical safety alert. Escalates immediately to Support & Admins.",
                    "গুরুতর নিরাপত্তা সতর্কতা। সাথে সাথে সাপোর্ট ও অ্যাডমিনের কাছে পৌঁছাবে।",
                  )}
                </div>
              </button>
              <button
                type="button"
                onClick={() => setSafetyKind("traffic_stop_checkin")}
                className={cn(
                  "rounded-xl border p-3 text-left transition-colors",
                  safetyKind === "traffic_stop_checkin"
                    ? "border-amber-500 bg-amber-500/15 text-foreground"
                    : "border-border bg-card hover:bg-muted/40",
                )}
              >
                <div className="text-sm font-semibold text-amber-300">
                  {tx("Traffic / Police Stop Check-in", "ট্রাফিক / পুলিশ স্টপ চেক-ইন")}
                </div>
                <div className="text-xs text-muted-foreground">
                  {tx(
                    "Logs your location and stop status with Support during the trip.",
                    "ট্রিপ চলাকালীন আপনার অবস্থান ও থামার তথ্য সাপোর্টে নথিভুক্ত করে।",
                  )}
                </div>
              </button>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="rider-safety-note" className="text-xs">
                {tx("Optional note", "মন্তব্য (ঐচ্ছিক)")}
              </Label>
              <Input
                id="rider-safety-note"
                value={safetyNote}
                onChange={(e) => setSafetyNote(e.target.value)}
                maxLength={300}
                placeholder={tx("Brief details (optional)...", "সংক্ষিপ্ত বিবরণ (ঐচ্ছিক)...")}
              />
            </div>
          </div>

          <DialogFooter className="gap-2 sm:gap-0">
            <Button type="button" variant="outline" onClick={() => setSafetyOpen(false)} disabled={safetyBusy}>
              {tx("Cancel", "বাতিল")}
            </Button>
            <Button
              type="button"
              variant={safetyKind === "rider_sos" ? "destructive" : "default"}
              disabled={safetyBusy}
              onClick={() => void submitSafety()}
            >
              {safetyBusy && <Loader2 className="size-4 animate-spin" />}
              {safetyKind === "rider_sos"
                ? tx("Confirm & Send SOS", "SOS পাঠানো নিশ্চিত করুন")
                : tx("Confirm Check-in", "চেক-ইন নিশ্চিত করুন")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function CollectCard({ trip, onDone }: { trip: Trip; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [retryNote, setRetryNote] = useState<string | null>(null);
  const [editingToll, setEditingToll] = useState(false);
  const p = trip.payment!;
  const initialToll = p.toll_fee ?? trip.toll_fee ?? 0;
  const [tollAmount, setTollAmount] = useState(() => (initialToll > 0 ? String(initialToll) : ""));
  const [tollNote, setTollNote] = useState(() => trip.toll_note ?? "");
  const { isBn, tx } = useRiderLang();

  const parsedDraft = Number(tollAmount.trim() || "0");
  const draftToll = editingToll && Number.isFinite(parsedDraft) && parsedDraft >= 0 && parsedDraft <= MAX_TOLL_BDT ? Math.round(parsedDraft * 100) / 100 : initialToll;
  const totalCash = Math.max(0, p.amount - initialToll + draftToll);
  const totalEarning = Math.max(0, (p.rider_earning ?? 0) - initialToll + draftToll);
  const baseFare = Math.max(0, p.amount - initialToll - (trip.fee_adjustment ?? 0));

  return (
    <div className="space-y-3 rounded-xl border border-emerald-400/40 bg-emerald-400/5 p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2 font-medium">
          <Banknote className="size-5 shrink-0 text-emerald-300" />
          <span className="truncate">
            {isBn ? `${trip.passenger_name}-এর কাছ থেকে নগদ বুঝে নিন` : `Collect cash from ${trip.passenger_name}`}
          </span>
        </div>
        <Button type="button" size="sm" variant="ghost" className="h-7 shrink-0 px-2 text-xs" onClick={() => setEditingToll((v) => !v)}>
          {editingToll ? tx("Done", "ঠিক আছে") : initialToll > 0 ? tx("Edit toll", "টোল বদলান") : tx("+ Toll", "+ টোল")}
        </Button>
      </div>
      <div className="text-3xl font-semibold tabular-nums">{formatTaka(totalCash)}</div>
      <div className="space-y-1 rounded-lg bg-background/50 px-3 py-2 text-xs">
        <div className="flex justify-between gap-2">
          <span className="text-muted-foreground">{tx("Trip fare", "ট্রিপ ভাড়া")}</span>
          <span className="tabular-nums">{formatTaka(baseFare)}</span>
        </div>
        {draftToll > 0 && (
          <div className="flex justify-between gap-2">
            <span className="min-w-0 truncate text-muted-foreground">
              {tx("Toll", "টোল")}
              {(editingToll ? tollNote.trim() : trip.toll_note) ? ` (${editingToll ? tollNote.trim() : trip.toll_note})` : ""}
            </span>
            <span className="shrink-0 font-medium tabular-nums">+{formatTaka(draftToll)}</span>
          </div>
        )}
        {!!trip.fee_adjustment && (
          <div className="flex justify-between gap-2">
            <span className="text-muted-foreground">
              {trip.fee_adjustment > 0 ? tx("Earlier cancel fee", "পূর্ববর্তী বাতিল ফি") : tx("Passenger credit", "যাত্রীর ক্রেডিট")}
            </span>
            <span className="tabular-nums">
              {trip.fee_adjustment > 0 ? "+" : "−"}
              {formatTaka(Math.abs(trip.fee_adjustment))}
            </span>
          </div>
        )}
      </div>

      {editingToll && (
        <div className="space-y-2 rounded-lg border bg-background/70 p-2.5">
          <div className="grid grid-cols-3 gap-2">
            <div className="space-y-1">
              <Label htmlFor="collect-toll-amount" className="text-[11px]">
                {tx("Toll (৳)", "টোল (৳)")}
              </Label>
              <Input
                id="collect-toll-amount"
                type="number"
                min={0}
                max={MAX_TOLL_BDT}
                step="1"
                value={tollAmount}
                onChange={(e) => setTollAmount(e.target.value)}
                placeholder="0"
                className="h-8 text-xs tabular-nums"
              />
            </div>
            <div className="col-span-2 space-y-1">
              <Label htmlFor="collect-toll-note" className="text-[11px]">
                {tx("Bridge / flyover note", "সেতু / ফ্লাইওভার")}
              </Label>
              <Input
                id="collect-toll-note"
                value={tollNote}
                onChange={(e) => setTollNote(e.target.value)}
                maxLength={120}
                placeholder={tx("e.g. Elevated Expressway", "যেমন: এলিভেটেড এক্সপ্রেসওয়ে")}
                className="h-8 text-xs"
              />
            </div>
          </div>
        </div>
      )}

      <p className="text-xs text-muted-foreground">
        {isBn
          ? `আপনার আয় ${formatTaka(totalEarning)} · প্ল্যাটফর্ম কমিশন ${formatTaka(p.commission)} (পরে সমন্বয় হবে)`
          : `Your earning ${formatTaka(totalEarning)} · platform commission ${formatTaka(p.commission)} (settled later)`}
      </p>
      <motion.div whileTap={{ scale: 0.97 }} whileHover={{ y: -1 }} transition={SPRING_UI}>
        <Button
          type="button"
          className="h-12 w-full font-semibold text-base bg-emerald-500 text-emerald-950 hover:bg-emerald-400"
          disabled={busy}
          onClick={async () => {
            if (editingToll && (!Number.isFinite(parsedDraft) || parsedDraft < 0 || parsedDraft > MAX_TOLL_BDT)) {
              toast.error(isBn ? `টোল ৳0 থেকে ৳${MAX_TOLL_BDT} এর মধ্যে হতে হবে` : `Toll fee must be between ৳0 and ৳${MAX_TOLL_BDT}`);
              return;
            }
            setBusy(true);
            setRetryNote(null);
            const hasChangedToll = editingToll && (draftToll !== initialToll || tollNote.trim() !== (trip.toll_note ?? ""));
            const ok = await run(
              () =>
                apiWithRetry(`/api/rider/trips/${trip.id}/collect`, {
                  ...(hasChangedToll ? { json: { toll_fee: draftToll, toll_note: tollNote.trim() } } : { method: "POST" }),
                  onRetry: (attempt, maxRetries) =>
                    setRetryNote(tx(`Retrying (${attempt}/${maxRetries})…`, `পুনরায় চেষ্টা (${attempt}/${maxRetries})…`)),
                }),
              tx("Cash confirmed", "নগদ গ্রহণ নিশ্চিত হয়েছে"),
            );
            setBusy(false);
            setRetryNote(null);
            if (ok) onDone();
          }}
        >
          {busy ? <Loader2 className="animate-spin" /> : <Check className="mr-1.5 size-5" />}{" "}
          {busy && retryNote ? retryNote : tx("Cash received", "নগদ বুঝে পেয়েছি")}
        </Button>
      </motion.div>
    </div>
  );
}
