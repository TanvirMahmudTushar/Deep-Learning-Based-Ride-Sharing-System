"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api } from "@/lib/api";
import { translateRiderError, useRiderLang } from "@/lib/rider-i18n";
import { cn } from "@/lib/utils";
import type { RiderCancelReason, Trip } from "@/lib/types";

const NO_SHOW_WAIT_MS = 300_000;

const RIDER_REASONS: { value: RiderCancelReason; label: string; bn: string }[] = [
  { value: "passenger_no_show", label: "Passenger didn't show up", bn: "যাত্রী উপস্থিত হননি" },
  { value: "unreachable_pickup", label: "Pickup location unreachable", bn: "পিকআপ লোকেশনে যাওয়া সম্ভব নয়" },
  { value: "vehicle_issue", label: "Vehicle issue", bn: "গাড়ির সমস্যা" },
  { value: "safety_concern", label: "Safety concern", bn: "নিরাপত্তাজনিত কারণ" },
  { value: "too_many_passengers", label: "Too many passengers / luggage", bn: "অতিরিক্ত যাত্রী / মালামাল" },
  { value: "other", label: "Other reason", bn: "অন্যান্য কারণ" },
];

function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

function mmss(ms: number) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function RiderCancelDialog({
  trip,
  open,
  onOpenChange,
  onCancelled,
}: {
  trip: Trip;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCancelled: () => void;
}) {
  const [reason, setReason] = useState<RiderCancelReason>(trip.arrived_at ? "passenger_no_show" : "unreachable_pickup");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const { lang, isBn, tx } = useRiderLang();

  const arrivedAtMs = trip.arrived_at ? Date.parse(trip.arrived_at) : null;
  const now = useNow(open && arrivedAtMs != null);
  const remainingMs = arrivedAtMs != null ? Math.max(0, arrivedAtMs + NO_SHOW_WAIT_MS - now) : NO_SHOW_WAIT_MS;
  const noShowPenaltyFree = arrivedAtMs != null && remainingMs === 0;

  async function submitCancel() {
    setBusy(true);
    try {
      await api(`/api/rider/trips/${trip.id}/cancel`, { json: { reason, note } });
      toast.success(tx("Trip cancelled", "ট্রিপ বাতিল করা হয়েছে"));
      onOpenChange(false);
      onCancelled();
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Could not cancel trip";
      toast.error(translateRiderError(msg, lang));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[calc(100vw-2rem)] sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{tx("Cancel this trip?", "ট্রিপটি বাতিল করবেন?")}</DialogTitle>
          <DialogDescription>
            {tx("Select a reason so we can keep matching fair.", "ম্যাচিং সঠিক রাখতে একটি কারণ নির্বাচন করুন।")}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3.5">
          {arrivedAtMs == null ? (
            <p className="text-xs text-muted-foreground">
              {tx(
                "Arrive at pickup and wait 5:00 for a penalty-free passenger no-show cancellation.",
                "জরিমানা ছাড়া বাতিল করতে পিকআপে পৌঁছে ৫:০০ মিনিট অপেক্ষা করুন।",
              )}
            </p>
          ) : remainingMs > 0 ? (
            <Alert>
              <AlertDescription className="text-xs">
                {isBn ? (
                  <>
                    জরিমানা ছাড়া বাতিল করতে পিকআপে আরও{" "}
                    <span className="font-semibold text-foreground tabular-nums">{mmss(remainingMs)}</span> অপেক্ষা করুন।
                  </>
                ) : (
                  <>
                    Wait <span className="font-semibold text-foreground tabular-nums">{mmss(remainingMs)}</span> more at pickup for a penalty-free no-show cancellation.
                  </>
                )}
              </AlertDescription>
            </Alert>
          ) : (
            <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-400">
              {tx(
                "5:00 wait complete — passenger no-show will not affect your cancel rate.",
                "৫:০০ মিনিট পূর্ণ হয়েছে — যাত্রী না আসায় আপনার ক্যান্সেল রেটে প্রভাব পড়বে না।",
              )}
            </div>
          )}

          <div className="space-y-1.5">
            <Label>{tx("Reason", "কারণ")}</Label>
            <div className="grid gap-1.5">
              {RIDER_REASONS.map((r) => {
                const selected = reason === r.value;
                return (
                  <button
                    key={r.value}
                    type="button"
                    onClick={() => setReason(r.value)}
                    className={cn(
                      "flex w-full items-center justify-between rounded-lg border px-3 py-2 text-left text-xs font-medium transition-colors",
                      selected ? "border-primary bg-primary/10 text-foreground" : "border-border/70 text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <span>{isBn ? r.bn : r.label}</span>
                    {r.value === "passenger_no_show" && noShowPenaltyFree && (
                      <span className="shrink-0 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-400">
                        {tx("Penalty-free", "জরিমানামুক্ত")}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="rider-cancel-note">{tx("Note (optional)", "মন্তব্য (ঐচ্ছিক)")}</Label>
            <Input
              id="rider-cancel-note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={120}
              placeholder={tx("Optional details…", "বিস্তারিত লিখুন (ঐচ্ছিক)…")}
            />
          </div>
        </div>

        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>
            {tx("Keep trip", "ট্রিপ চালু রাখুন")}
          </Button>
          <Button variant="destructive" onClick={() => void submitCancel()} disabled={busy}>
            {busy && <Loader2 className="animate-spin" />} {tx("Confirm cancel", "বাতিল নিশ্চিত করুন")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
