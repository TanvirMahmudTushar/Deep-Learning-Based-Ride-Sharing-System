"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import useSWR from "swr";
import { toast } from "sonner";
import { Loader2, Trash2 } from "lucide-react";
import { RideMap, type MapMarker } from "@/components/map/ride-map";
import { placeIcon, QUICK_PLACE_LABELS } from "@/components/passenger/place-icon";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { api, fetcher } from "@/lib/api";
import { plural } from "@/lib/format";
import { setPrefill } from "@/lib/prefill";
import type { SavedPlace, Zone } from "@/lib/types";

const MAX_LABEL_LENGTH = 40;

/** Pin coordinates to four decimals (~11 m), enough to tell two pins apart. */
function formatPoint(p: { lat: number; lng: number }) {
  return `${p.lat.toFixed(4)}, ${p.lng.toFixed(4)}`;
}

/** Saved places: add by map pin or area, then book from or to them. */
export function PlacesTab() {
  const router = useRouter();
  const { data: places, mutate } = useSWR<SavedPlace[]>("/api/passenger/places", fetcher);
  const { data: zones = [] } = useSWR<Zone[]>("/api/zones", fetcher);
  const [label, setLabel] = useState("");
  const [point, setPoint] = useState<{ lat: number; lng: number } | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);

  async function add(e: FormEvent) {
    e.preventDefault();
    if (!point) return;
    setSaving(true);
    try {
      const name = label.trim();
      await api("/api/passenger/places", { json: { label: name, ...point } });
      toast.success(`Saved "${name}"`);
      setLabel("");
      setPoint(null);
      await mutate();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save place");
    } finally {
      setSaving(false);
    }
  }

  async function remove(p: SavedPlace) {
    setDeleting(p.id);
    try {
      await api(`/api/passenger/places/${p.id}`, { method: "DELETE" });
      await mutate();
      toast.success(`Deleted "${p.label}"`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not delete place");
    } finally {
      setDeleting(null);
    }
  }

  function book(p: SavedPlace, as: "pickup" | "drop") {
    setPrefill({ [as]: { lat: p.lat, lng: p.lng, label: p.label } });
    router.push("/user");
  }

  const markers: MapMarker[] = [
    ...(places ?? []).map((p) => ({ id: p.id, kind: "place" as const, position: [p.lat, p.lng] as [number, number], label: p.label })),
    ...(point ? [{ id: "new", kind: "place" as const, position: [point.lat, point.lng] as [number, number], label: label || "+" }] : []),
  ];

  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_1.2fr]">
      <div className="space-y-4">
        <Card>
          <CardHeader>
            <CardTitle>Add a place</CardTitle>
            <CardDescription>Click the map to drop a pin, or pick an area.</CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={add} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="place-label">Name</Label>
                <Input id="place-label" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={MAX_LABEL_LENGTH} required placeholder="Home, Work, Mum's house…" />
                <div className="flex flex-wrap gap-2">
                  {QUICK_PLACE_LABELS.map((q) => (
                    <Button key={q.label} type="button" size="xs" variant="outline" aria-pressed={label === q.label} onClick={() => setLabel(q.label)}>
                      <q.icon /> {q.label}
                    </Button>
                  ))}
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="place-location">Location</Label>
                <Select
                  value=""
                  onValueChange={(id) => {
                    const z = zones.find((zz) => zz.id.toString() === id);
                    if (z) setPoint({ lat: z.lat, lng: z.lng });
                  }}
                >
                  <SelectTrigger id="place-location" className="w-full">
                    <SelectValue placeholder={point ? `Pinned ${formatPoint(point)}` : "Choose an area or click the map"} />
                  </SelectTrigger>
                  <SelectContent>
                    {zones.map((z) => (
                      <SelectItem key={z.id} value={z.id.toString()}>
                        {z.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {point && (
                  <Button type="button" size="xs" variant="ghost" onClick={() => setPoint(null)}>
                    Clear pin
                  </Button>
                )}
              </div>
              <Button type="submit" className="w-full" disabled={!point || !label.trim() || saving}>
                {saving && <Loader2 className="animate-spin" />} Save place
              </Button>
            </form>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Saved places</CardTitle>
            <CardDescription>{places?.length ? `${plural(places.length, "place")} · shown as shortcuts when you book.` : "They appear as shortcuts when you book."}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {!places && <Skeleton className="h-14" />}
            {places?.length === 0 && <p className="text-sm text-muted-foreground">No saved places yet.</p>}
            {places?.map((p) => {
              const Icon = placeIcon(p.label);
              return (
                <div key={p.id} className="flex items-center gap-3 rounded-lg border p-3 text-sm">
                  <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium" title={p.label}>{p.label}</div>
                    <div className="truncate text-xs text-muted-foreground" title={p.address}>{p.address}</div>
                  </div>
                  <Button size="xs" variant="secondary" aria-label={`Book a ride from ${p.label}`} onClick={() => book(p, "pickup")}>
                    From here
                  </Button>
                  <Button size="xs" variant="secondary" aria-label={`Book a ride to ${p.label}`} onClick={() => book(p, "drop")}>
                    Go here
                  </Button>
                  <Button size="icon-xs" variant="ghost" aria-label={`Delete ${p.label}`} disabled={deleting === p.id} onClick={() => void remove(p)}>
                    <Trash2 />
                  </Button>
                </div>
              );
            })}
          </CardContent>
        </Card>
      </div>

      <Card className="min-h-96 overflow-hidden py-0">
        <RideMap
          markers={markers}
          onMapClick={setPoint}
          fitTo={places && places.length ? places.map((p) => [p.lat, p.lng] as [number, number]) : undefined}
          fitKey={places?.map((p) => p.id).join(",")}
        />
      </Card>
    </div>
  );
}
