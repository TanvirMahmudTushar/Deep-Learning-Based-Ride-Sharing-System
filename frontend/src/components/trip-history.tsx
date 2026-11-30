"use client";

import { ShieldAlert } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { RatingText, TripStatusBadge, VehicleTag } from "@/components/ride-bits";
import { formatDateTime, formatKm, formatTaka } from "@/lib/format";
import { riderDateTime, riderKm, riderTripStatusLabel, riderVehicleLabel, useRiderLang } from "@/lib/rider-i18n";
import { cn } from "@/lib/utils";
import type { Trip } from "@/lib/types";

export function TripHistory({
  trips,
  empty,
  onSelect,
  showPeople = false,
  riderLocale = false,
}: {
  trips: Trip[] | undefined;
  empty: string;
  onSelect?: (trip: Trip) => void;
  /** Show the passenger and rider names, for staff. */
  showPeople?: boolean;
  riderLocale?: boolean;
}) {
  const { isBn } = useRiderLang();
  const bn = riderLocale && isBn;
  if (!trips) {
    return (
      <div className="space-y-2">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-20" />
        ))}
      </div>
    );
  }
  if (trips.length === 0) return <p className="py-8 text-center text-sm text-muted-foreground">{empty}</p>;

  return (
    <ul className="space-y-2">
      {trips.map((t) => (
        <li
          key={t.id}
          className={cn("space-y-2 rounded-lg border p-3 text-sm", onSelect && "cursor-pointer transition-colors hover:bg-accent/30")}
          onClick={onSelect ? () => onSelect(t) : undefined}
          onKeyDown={onSelect ? (e) => (e.key === "Enter" || e.key === " ") && onSelect(t) : undefined}
          tabIndex={onSelect ? 0 : undefined}
          role={onSelect ? "button" : undefined}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground">{bn ? riderDateTime(t.requested_at, "bn") : formatDateTime(t.requested_at)}</span>
            <TripStatusBadge status={t.status} label={bn ? riderTripStatusLabel(t.status, "bn") : undefined} />
          </div>
          <div className="truncate">
            {t.pickup_address} <span className="text-muted-foreground">→</span> {t.drop_address}
          </div>
          {showPeople && (
            <div className="truncate text-xs text-muted-foreground">
              Passenger: {t.passenger_name}
              {t.rider ? ` · Rider: ${t.rider.full_name}${t.rider.vehicle ? ` (${t.rider.vehicle.plate_no})` : ""}` : ""}
            </div>
          )}
          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span className="flex items-center gap-3">
              <VehicleTag type={t.vehicle_type} label={bn ? riderVehicleLabel(t.vehicle_type, "bn") : undefined} className="text-xs" />
              {bn ? riderKm(t.distance_km, "bn") : formatKm(t.distance_km)}
              {t.rating != null && <RatingText rating={t.rating} newLabel={bn ? "নতুন" : "New"} />}
              {t.has_alert && (
                <span className="inline-flex items-center gap-1 text-amber-300">
                  <ShieldAlert className="size-3.5" /> {bn ? "সতর্কতা" : "Alert"}
                </span>
              )}
            </span>
            <span className="font-medium text-foreground tabular-nums">{formatTaka(t.fare_final ?? t.fare_estimate)}</span>
          </div>
        </li>
      ))}
    </ul>
  );
}
