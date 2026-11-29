"use client";

import { useState } from "react";
import { Loader2, Star, X } from "lucide-react";
import { toast } from "sonner";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { Trip } from "@/lib/types";

const QUICK_TAGS = ["Polite", "On time", "Clear pickup", "Respectful"];

function initials(name: string) {
  return name
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? "")
    .join("");
}

export function RatePassengerCard({ trip, onDone }: { trip: Trip; onDone: () => void }) {
  const [stars, setStars] = useState(5);
  const [tags, setTags] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  function toggleTag(tag: string) {
    setTags((prev) => (prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]));
  }

  async function submit() {
    setBusy(true);
    try {
      await api(`/api/rider/trips/${trip.id}/rate`, {
        json: { stars, tags },
      });
      toast.success("Passenger rating submitted");
      onDone();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not submit rating");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3 rounded-xl border border-primary/30 bg-card p-3.5 shadow-sm">
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <Avatar className="size-9 shrink-0 border">
            <AvatarImage src={trip.passenger_photo ?? undefined} alt={trip.passenger_name} />
            <AvatarFallback className="text-xs font-semibold">{initials(trip.passenger_name)}</AvatarFallback>
          </Avatar>
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold">Rate {trip.passenger_name}</div>
            <div className="truncate text-xs text-muted-foreground">Optional feedback after trip completion</div>
          </div>
        </div>
        <Button type="button" variant="ghost" size="icon-sm" onClick={onDone} aria-label="Skip passenger rating">
          <X className="size-4" />
        </Button>
      </div>

      <div className="flex items-center justify-center gap-1.5 py-0.5" role="radiogroup" aria-label="Passenger star rating">
        {[1, 2, 3, 4, 5].map((value) => {
          const selected = value <= stars;
          return (
            <button
              key={value}
              type="button"
              onClick={() => setStars(value)}
              aria-label={`${value} star${value === 1 ? "" : "s"}`}
              aria-pressed={stars === value}
              className="rounded-lg p-1.5 transition-transform active:scale-95"
            >
              <Star
                className={cn(
                  "size-7 transition-colors",
                  selected ? "fill-amber-400 text-amber-400" : "text-muted-foreground/40",
                )}
              />
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap gap-1.5">
        {QUICK_TAGS.map((tag) => {
          const active = tags.includes(tag);
          return (
            <button
              key={tag}
              type="button"
              onClick={() => toggleTag(tag)}
              className={cn(
                "rounded-full border px-2.5 py-1 text-xs font-medium transition-colors",
                active
                  ? "border-primary bg-primary/15 text-primary"
                  : "border-border bg-muted/40 text-muted-foreground hover:text-foreground",
              )}
            >
              {tag}
            </button>
          );
        })}
      </div>

      <div className="grid grid-cols-2 gap-2">
        <Button type="button" variant="outline" size="sm" onClick={onDone} disabled={busy}>
          Skip
        </Button>
        <Button type="button" size="sm" onClick={() => void submit()} disabled={busy}>
          {busy && <Loader2 className="size-4 animate-spin" />}
          Submit Rating
        </Button>
      </div>
    </div>
  );
}
