"use client";

import useSWR from "swr";
import { Star } from "lucide-react";
import { VehicleTag } from "@/components/ride-bits";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { fetcher } from "@/lib/api";
import { formatDateTime, plural } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { PassengerReview } from "@/lib/types";

const STAR_SCALE = [1, 2, 3, 4, 5];

/** Read-only 1–5 star row. */
function Stars({ n }: { n: number }) {
  return (
    <span className="inline-flex" role="img" aria-label={`${n} out of 5 stars`}>
      {STAR_SCALE.map((i) => (
        <Star key={i} aria-hidden className={cn("size-4", i <= n ? "fill-amber-300 text-amber-300" : "text-muted-foreground/40")} />
      ))}
    </span>
  );
}

/** Every rating the passenger has given, newest first. */
export function ReviewsTab({ onOpenTrip }: { onOpenTrip: (id: string) => void }) {
  const { data: reviews } = useSWR<PassengerReview[]>("/api/passenger/reviews", fetcher);

  if (!reviews) {
    return (
      <div className="space-y-2" aria-busy="true">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-24" />
        ))}
      </div>
    );
  }
  if (reviews.length === 0) {
    return <p className="rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground">You haven&apos;t rated any rides yet. You can rate a ride from its trip details once it&apos;s finished.</p>;
  }

  const average = reviews.reduce((sum, r) => sum + r.stars, 0) / reviews.length;

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        {plural(reviews.length, "rating")} given · {average.toFixed(1)} average
      </p>
      <div className="grid gap-3 md:grid-cols-2">
      {reviews.map((r) => (
        <Card
          key={r.trip_id}
          role="button"
          tabIndex={0}
          onClick={() => onOpenTrip(r.trip_id)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              onOpenTrip(r.trip_id);
            }
          }}
          className="cursor-pointer gap-2 p-4 transition-colors outline-none hover:bg-accent/30 focus-visible:ring-2 focus-visible:ring-ring"
        >
          <div className="flex items-center justify-between gap-2">
            <Stars n={r.stars} />
            <span className="text-xs text-muted-foreground" title={`Rated ${formatDateTime(r.rated_at)}`}>
              {formatDateTime(r.requested_at)}
            </span>
          </div>
          {r.comment ? <p className="text-sm text-pretty">“{r.comment}”</p> : <p className="text-sm text-muted-foreground">No comment</p>}
          <div className="truncate text-xs text-muted-foreground" title={`${r.pickup_address} → ${r.drop_address}`}>
            {r.pickup_address} → {r.drop_address}
          </div>
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <VehicleTag type={r.vehicle_type} className="text-xs" />
            {r.rider_name && <span className="truncate">Rider: {r.rider_name}</span>}
          </div>
        </Card>
      ))}
      </div>
    </div>
  );
}
