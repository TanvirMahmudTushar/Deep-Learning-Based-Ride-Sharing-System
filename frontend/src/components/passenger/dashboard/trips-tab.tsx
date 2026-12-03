"use client";

import { useState } from "react";
import useSWRInfinite from "swr/infinite";
import { toast } from "sonner";
import { Download, Loader2, ShieldAlert } from "lucide-react";
import { RatingText, TripStatusBadge, VehicleTag } from "@/components/ride-bits";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { api, fetcher } from "@/lib/api";
import { formatDateTime, formatKm, formatTaka, plural } from "@/lib/format";
import type { Trip } from "@/lib/types";

const PAGE = 25;
const COLUMN_COUNT = 7;

type TripFilter = "all" | "completed" | "cancelled";

/** Paginated trip history with a status filter and CSV export. */
export function TripsTab({ onOpenTrip }: { onOpenTrip: (id: string) => void }) {
  const [filter, setFilter] = useState<TripFilter>("all");
  const statusParam = filter === "all" ? "" : `&status_filter=${filter}`;
  const { data, error, size, setSize, isValidating, mutate } = useSWRInfinite<Trip[]>(
    (index, previous: Trip[] | null) => (previous && previous.length < PAGE ? null : `/api/trips?limit=${PAGE}&offset=${index * PAGE}${statusParam}`),
    fetcher,
  );
  const trips = data?.flat() ?? [];
  // A short page means the server has nothing more to send.
  const done = !!data && data[data.length - 1].length < PAGE;
  const [exporting, setExporting] = useState(false);

  async function exportCsv() {
    setExporting(true);
    try {
      const blob = await api<Blob>("/api/passenger/trips/export", { raw: true });
      const url = URL.createObjectURL(blob);
      const a = Object.assign(document.createElement("a"), { href: url, download: `cholo-trips-${new Date().toISOString().slice(0, 10)}.csv` });
      a.click();
      // Revoking synchronously can cancel the download in some browsers.
      setTimeout(() => URL.revokeObjectURL(url), 0);
      toast.success("Your trips are downloading");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not download your trips");
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Tabs value={filter} onValueChange={(value) => setFilter(value as TripFilter)}>
          <TabsList>
            <TabsTrigger value="all">All</TabsTrigger>
            <TabsTrigger value="completed">Completed</TabsTrigger>
            <TabsTrigger value="cancelled">Cancelled</TabsTrigger>
          </TabsList>
        </Tabs>
        <Button variant="outline" size="sm" onClick={() => void exportCsv()} disabled={exporting} aria-busy={exporting}>
          {exporting ? <Loader2 className="animate-spin" /> : <Download />} Download CSV
        </Button>
      </div>

      <Card className="py-0">
        <Table>
          <caption className="sr-only">Your trips. Select a row to see its details.</caption>
          <TableHeader>
            <TableRow>
              <TableHead>Date</TableHead>
              <TableHead>Route</TableHead>
              <TableHead>Vehicle</TableHead>
              <TableHead className="text-right">Distance</TableHead>
              <TableHead className="text-right">Fare</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Your rating</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {!data && !error && (
              <TableRow>
                <TableCell colSpan={COLUMN_COUNT} className="py-8 text-center text-muted-foreground">
                  Loading trips…
                </TableCell>
              </TableRow>
            )}
            {data && trips.length === 0 && (
              <TableRow>
                <TableCell colSpan={COLUMN_COUNT} className="py-8 text-center text-muted-foreground">
                  {filter === "all" ? "No trips yet." : `No ${filter} trips.`}
                </TableCell>
              </TableRow>
            )}
            {trips.map((t) => (
              <TableRow
                key={t.id}
                className="cursor-pointer focus-visible:bg-muted/50 focus-visible:outline-none"
                onClick={() => onOpenTrip(t.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onOpenTrip(t.id);
                  }
                }}
                tabIndex={0}
              >
                <TableCell className="whitespace-nowrap text-muted-foreground">{formatDateTime(t.requested_at)}</TableCell>
                <TableCell className="max-w-72">
                  <div className="truncate" title={`${t.pickup_address} → ${t.drop_address}`}>
                    {t.pickup_address} → {t.drop_address}
                  </div>
                </TableCell>
                <TableCell>
                  <VehicleTag type={t.vehicle_type} />
                </TableCell>
                <TableCell className="text-right tabular-nums">{formatKm(t.distance_km)}</TableCell>
                <TableCell className="text-right font-medium tabular-nums">
                  {formatTaka(t.fare_final ?? t.fare_estimate)}
                  {t.fare_final == null && t.status !== "cancelled" && <span className="ml-1 text-xs font-normal text-muted-foreground">est.</span>}
                </TableCell>
                <TableCell>
                  <span className="inline-flex items-center gap-1.5">
                    <TripStatusBadge status={t.status} />
                    {t.has_alert && <ShieldAlert className="size-3.5 text-amber-300" aria-label="Safety review" />}
                  </span>
                </TableCell>
                <TableCell className="text-sm">
                  {t.rating != null ? <RatingText rating={t.rating} /> : t.status === "completed" ? <span className="text-muted-foreground">Not rated</span> : "—"}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>

      {error && (
        <p className="text-center text-sm text-destructive">
          Could not load your trips.{" "}
          <Button variant="link" size="sm" className="h-auto p-0" onClick={() => void mutate()}>
            Try again
          </Button>
        </p>
      )}

      {trips.length > 0 && <p className="text-center text-xs text-muted-foreground">Showing {plural(trips.length, "trip")}</p>}

      {!done && !error && (
        <div className="flex justify-center">
          <Button variant="outline" onClick={() => setSize(size + 1)} disabled={isValidating}>
            {isValidating && <Loader2 className="animate-spin" />} {data ? "Load more" : "Loading…"}
          </Button>
        </div>
      )}
    </div>
  );
}
