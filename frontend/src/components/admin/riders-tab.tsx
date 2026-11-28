"use client";

import { useDeferredValue, useMemo, useState } from "react";
import useSWR from "swr";
import { toast } from "sonner";
import {
  AlertTriangle,
  Ban,
  Bot,
  CarFront,
  CheckCircle2,
  Clock,
  FileSearch,
  Loader2,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  UsersRound,
  X,
} from "lucide-react";
import { DocumentReviewDialog } from "@/components/admin/document-review";
import { RatingText } from "@/components/ride-bits";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { api, fetcher } from "@/lib/api";
import { formatDateTime, formatPercent, formatTaka, VEHICLE_LABEL, plural } from "@/lib/format";
import type { AdminAccount, AdminAccountPage, AdminAccountTripPage, AdminRider, RiderBlock } from "@/lib/types";
import { useLiveInterval } from "@/lib/realtime";

const PAGE_SIZE = 50;
const TRIP_PAGE_SIZE = 20;

type QueueView = "all" | "pending" | "vehicle-change" | "blocked" | "suspended";

const STATUS_STYLE: Record<AdminAccount["status"], string> = {
  active: "border-emerald-400/30 bg-emerald-400/10 text-emerald-200",
  pending: "border-amber-400/30 bg-amber-400/10 text-amber-200",
  verified: "border-emerald-400/30 bg-emerald-400/10 text-emerald-200",
  suspended: "border-red-400/30 bg-red-400/10 text-red-200",
};

const STATUS_DOT: Record<AdminAccount["status"], string> = {
  active: "bg-emerald-400",
  pending: "bg-amber-400",
  verified: "bg-emerald-400",
  suspended: "bg-red-400",
};

const QUEUE_META: Record<
  QueueView,
  {
    label: string;
    title: string;
    description: string;
    emptyTitle: string;
    emptyDescription: string;
  }
> = {
  all: {
    label: "All accounts",
    title: "All accounts",
    description: "Complete directory of passengers and riders across the platform.",
    emptyTitle: "No accounts found",
    emptyDescription: "Try adjusting your search or filters.",
  },
  pending: {
    label: "Pending verification",
    title: "Verification queue",
    description: "Sorted with document-ready riders first so you can verify eligible applicants quickly.",
    emptyTitle: "No pending verifications",
    emptyDescription: "All rider applications have been reviewed.",
  },
  "vehicle-change": {
    label: "Vehicle change pending",
    title: "Vehicle change requests",
    description: "Riders awaiting approval for updated vehicle details and supporting documents.",
    emptyTitle: "No pending vehicle changes",
    emptyDescription: "There are no open vehicle update requests.",
  },
  blocked: {
    label: "Blocked riders",
    title: "Passenger block queue",
    description: "Sorted by highest passenger block count. Click a block badge to inspect passenger reasons.",
    emptyTitle: "No blocked riders",
    emptyDescription: "No riders currently have passenger blocks.",
  },
  suspended: {
    label: "Suspended",
    title: "Suspended accounts",
    description: "Accounts with platform access restricted. Inspect trip history or reactivate access.",
    emptyTitle: "No suspended accounts",
    emptyDescription: "All accounts are currently active.",
  },
};

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function statusLabel(status: AdminAccount["status"]): string {
  return status === "pending" ? "Pending verification" : status === "verified" ? "Verified" : status;
}

function accountAsRider(account: AdminAccount): AdminRider | null {
  if (account.role !== "rider" || !account.rider_id || !account.license_no) return null;
  return {
    id: account.rider_id,
    full_name: account.full_name,
    email: account.email,
    phone: account.phone,
    license_no: account.license_no,
    status: account.status === "suspended" ? "suspended" : account.rider_verification_status ?? "pending",
    is_online: account.is_online,
    is_simulated: account.is_simulated,
    busy: account.busy,
    lat: account.lat,
    lng: account.lng,
    rating: account.rating,
    rating_count: account.rating_count,
    vehicle: account.vehicle,
    joined_at: account.joined_at,
    documents_ready: account.documents_ready,
    vehicle_change_pending: account.vehicle_change_pending,
    blocked_by: account.blocked_by,
  };
}

function AccountDetailsDialog({ account, onOpenChange }: { account: AdminAccount | null; onOpenChange: (open: boolean) => void }) {
  const [offset, setOffset] = useState(0);
  const historyKey = account ? `/api/admin/accounts/${account.id}/trips?limit=${TRIP_PAGE_SIZE}&offset=${offset}` : null;
  const { data: history, error, mutate } = useSWR<AdminAccountTripPage>(historyKey, fetcher);

  return (
    <Dialog open={!!account} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>{account?.full_name ?? "Account details"}</DialogTitle>
          <DialogDescription>
            {account && `${account.role === "user" ? "Passenger" : "Rider"} · ${account.email} · ${statusLabel(account.status)}`}
          </DialogDescription>
        </DialogHeader>
        {account && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <StatCard label="Total trips" value={account.stats.trips_total} />
              <StatCard label="Completed" value={account.stats.trips_completed} />
              <StatCard label="Cancelled trips" value={account.stats.trips_cancelled} />
              <StatCard
                label="Cancelled by account"
                value={`${account.stats.account_cancellations} · ${formatPercent(account.stats.cancellation_rate)}`}
              />
            </div>
            <Card className="gap-0 py-0">
              <CardHeader className="px-4 pt-4">
                <CardTitle className="text-base">Trip history</CardTitle>
                <CardDescription>
                  Cancellation rate is account-initiated cancellations divided by trips associated with this account.
                  {history ? ` · ${plural(history.total, "trip")}` : ""}
                </CardDescription>
              </CardHeader>
              {error && <p role="alert" className="px-4 pb-3 text-sm text-destructive">Could not load trip history: {error.message}</p>}
              {!history && !error ? (
                <Skeleton className="m-4 h-40 w-auto" />
              ) : !history ? (
                <div className="px-4 pb-4">
                  <Button variant="outline" onClick={() => void mutate()}>Retry</Button>
                </div>
              ) : (
                <>
                  <div className="overflow-x-auto">
                    <Table className="min-w-[850px]">
                      <TableHeader>
                        <TableRow>
                          <TableHead>Requested</TableHead>
                          <TableHead>Trip</TableHead>
                          <TableHead>Status</TableHead>
                          <TableHead className="text-right">Distance</TableHead>
                          <TableHead className="text-right">Fare</TableHead>
                          <TableHead>Cancellation</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {history.items.length === 0 ? (
                          <TableRow>
                            <TableCell colSpan={6} className="py-8 text-center text-muted-foreground">
                              No trips found for this account.
                            </TableCell>
                          </TableRow>
                        ) : history.items.map((trip) => (
                          <TableRow key={trip.id}>
                            <TableCell className="whitespace-nowrap">{formatDateTime(trip.requested_at)}</TableCell>
                            <TableCell>
                              <div className="max-w-72 truncate text-sm" title={`${trip.pickup_address} → ${trip.drop_address}`}>
                                {trip.pickup_address} → {trip.drop_address}
                              </div>
                              <div className="text-xs text-muted-foreground">
                                {VEHICLE_LABEL[trip.vehicle_type]} · {trip.id.slice(0, 8)}
                              </div>
                            </TableCell>
                            <TableCell className="capitalize">{trip.status}</TableCell>
                            <TableCell className="text-right tabular-nums">{trip.distance_km.toFixed(1)} km</TableCell>
                            <TableCell className="text-right tabular-nums">{formatTaka(trip.fare_final ?? trip.fare_estimate)}</TableCell>
                            <TableCell className="max-w-56">
                              {trip.status === "cancelled" ? (
                                <>
                                  <div className="text-sm capitalize">{trip.cancelled_by ?? "Unknown"}</div>
                                  {trip.cancel_reason && <div className="truncate text-xs text-muted-foreground" title={trip.cancel_reason}>{trip.cancel_reason}</div>}
                                </>
                              ) : (
                                <span className="text-muted-foreground">—</span>
                              )}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                  {history.items.length > 0 && (
                    <div className="flex items-center justify-between border-t px-4 py-3 text-xs text-muted-foreground">
                      <span>
                        Showing {offset + 1}–{offset + history.items.length} of {history.total}
                      </span>
                      <div className="flex gap-2">
                        <Button size="sm" variant="outline" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - TRIP_PAGE_SIZE))}>
                          Previous
                        </Button>
                        <Button size="sm" variant="outline" disabled={!history.has_more} onClick={() => setOffset(offset + TRIP_PAGE_SIZE)}>
                          Next
                        </Button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </Card>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function StatCard({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-lg border bg-muted/20 p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 text-lg font-semibold tabular-nums">{value}</p>
    </div>
  );
}

export function RidersTab() {
  const [activeView, setActiveView] = useState<QueueView>("all");
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search.trim());
  const [roleFilter, setRoleFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [blockedOnly, setBlockedOnly] = useState(false);
  const [vehicleChangeOnly, setVehicleChangeOnly] = useState(false);
  const [sortBy, setSortBy] = useState<"default" | "most-blocked">("default");
  const [offset, setOffset] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState<AdminRider | null>(null);
  const [inspecting, setInspecting] = useState<AdminAccount | null>(null);
  const [blockDetailsRider, setBlockDetailsRider] = useState<AdminRider | null>(null);

  const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(offset) });
  if (deferredSearch) params.set("search", deferredSearch);
  if (roleFilter !== "all") params.set("role_filter", roleFilter);
  if (statusFilter !== "all") params.set("status_filter", statusFilter);
  if (blockedOnly) params.set("blocked_only", "true");
  if (vehicleChangeOnly) params.set("vehicle_change_only", "true");
  if (sortBy !== "default") params.set("sort_by", sortBy);
  const key = `/api/admin/accounts?${params.toString()}`;
  const { data, error, mutate } = useSWR<AdminAccountPage>(key, fetcher, { refreshInterval: useLiveInterval(5000, 30000) });

  const sortedItems = useMemo(() => {
    const items = data?.items ?? [];
    if (activeView === "pending") {
      return [...items].sort((a, b) => Number(b.documents_ready) - Number(a.documents_ready));
    }
    if (activeView === "blocked" && sortBy === "most-blocked") {
      return [...items].sort((a, b) => b.blocked_by - a.blocked_by);
    }
    return items;
  }, [data?.items, activeView, sortBy]);

  async function changeAccountStatus(account: AdminAccount) {
    const action = account.account_status === "suspended" ? "reactivate" : "suspend";
    setBusy(account.id);
    try {
      await api(`/api/admin/accounts/${account.id}/${action}`, { method: "POST" });
      toast.success(`${account.full_name} ${action === "suspend" ? "suspended" : "reactivated"}`);
      const refreshed = await mutate();
      const updated = refreshed?.items.find((item) => item.id === account.id);
      if (inspecting?.id === account.id) {
        setInspecting(
          updated ??
            ({
              ...account,
              account_status: action === "suspend" ? "suspended" : "active",
              status:
                action === "suspend"
                  ? "suspended"
                  : account.role === "rider"
                    ? account.rider_verification_status ?? "verified"
                    : "active",
            } satisfies AdminAccount),
        );
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not update account");
    } finally {
      setBusy(null);
    }
  }

  function openDocuments(account: AdminAccount) {
    const rider = accountAsRider(account);
    if (rider) setReviewing(rider);
  }

  function openBlocks(account: AdminAccount) {
    const rider = accountAsRider(account);
    if (rider) setBlockDetailsRider(rider);
  }

  function selectView(view: QueueView) {
    setActiveView(view);
    setOffset(0);
    if (view === "all") {
      setRoleFilter("all");
      setStatusFilter("all");
      setBlockedOnly(false);
      setVehicleChangeOnly(false);
      setSortBy("default");
    } else if (view === "pending") {
      setRoleFilter("rider");
      setStatusFilter("pending");
      setBlockedOnly(false);
      setVehicleChangeOnly(false);
      setSortBy("default");
    } else if (view === "vehicle-change") {
      setRoleFilter("rider");
      setStatusFilter("all");
      setBlockedOnly(false);
      setVehicleChangeOnly(true);
      setSortBy("default");
    } else if (view === "blocked") {
      setRoleFilter("rider");
      setStatusFilter("all");
      setBlockedOnly(true);
      setVehicleChangeOnly(false);
      setSortBy("most-blocked");
    } else if (view === "suspended") {
      setRoleFilter("all");
      setStatusFilter("suspended");
      setBlockedOnly(false);
      setVehicleChangeOnly(false);
      setSortBy("default");
    }
  }

  const queueMeta = QUEUE_META[activeView];
  const hasFilters =
    search.trim().length > 0 ||
    (activeView === "all" && (roleFilter !== "all" || statusFilter !== "all" || sortBy !== "default")) ||
    (activeView === "suspended" && roleFilter !== "all");

  return (
    <div className="space-y-5">
      <section className="relative overflow-hidden rounded-xl border bg-card px-5 py-5 sm:px-6 sm:py-6">
        <div className="pointer-events-none absolute -right-8 -top-10 text-primary/[0.04]" aria-hidden>
          <ShieldCheck className="size-44" strokeWidth={1} />
        </div>
        <div className="relative flex flex-wrap items-center justify-between gap-4">
          <div className="max-w-2xl">
            <div className="mb-2 inline-flex items-center gap-1.5 rounded-full border bg-muted/50 px-2.5 py-1 text-xs font-medium text-muted-foreground">
              <ShieldCheck className="size-3.5 text-emerald-500" />
              Account &amp; rider directory
            </div>
            <h2 className="text-xl font-semibold tracking-tight sm:text-2xl">Users and riders</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Search accounts, review rider documents and vehicle changes, inspect passenger blocks, and suspend or reactivate access in one place.
            </p>
          </div>
          <div className="flex items-center gap-2 rounded-lg border bg-background/80 px-3 py-2 text-sm text-muted-foreground">
            <UsersRound className="size-4" />
            <span className="font-medium tabular-nums text-foreground">{data?.total ?? "—"}</span>
            <span>{activeView === "all" ? "matching accounts" : "in this view"}</span>
          </div>
        </div>
      </section>

      <Card className="gap-0 overflow-hidden py-0">
        <div className="flex flex-col gap-3 border-b bg-muted/20 p-4 sm:px-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Tabs value={activeView} onValueChange={(value) => selectView(value as QueueView)} className="w-full sm:w-auto">
              <TabsList className="w-full flex-wrap justify-start gap-1 bg-muted/70 p-1 group-data-[orientation=horizontal]/tabs:h-auto sm:w-auto">
                <TabsTrigger value="all" className="h-7 flex-none px-2.5 text-xs">
                  <UsersRound className="size-3.5" />
                  All accounts
                </TabsTrigger>
                <TabsTrigger value="pending" className="h-7 flex-none px-2.5 text-xs">
                  <Clock className="size-3.5 text-amber-400" />
                  Pending verification
                </TabsTrigger>
                <TabsTrigger value="vehicle-change" className="h-7 flex-none px-2.5 text-xs">
                  <CarFront className="size-3.5 text-amber-400" />
                  Vehicle change pending
                </TabsTrigger>
                <TabsTrigger value="blocked" className="h-7 flex-none px-2.5 text-xs">
                  <ShieldAlert className="size-3.5 text-amber-400" />
                  Blocked riders
                </TabsTrigger>
                <TabsTrigger value="suspended" className="h-7 flex-none px-2.5 text-xs">
                  <Ban className="size-3.5 text-red-400" />
                  Suspended
                </TabsTrigger>
              </TabsList>
            </Tabs>

            {hasFilters && (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                className="text-muted-foreground"
                onClick={() => {
                  setSearch("");
                  selectView("all");
                }}
              >
                <X className="size-3.5" />
                Reset filters
              </Button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[220px] flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value);
                  setOffset(0);
                }}
                placeholder="Search name, email, licence number, or ID…"
                aria-label="Search accounts by name, email, licence number, or ID"
                className="bg-background/80 pl-9"
              />
            </div>

            {(activeView === "all" || activeView === "suspended") && (
              <Select value={roleFilter} onValueChange={(value) => { setRoleFilter(value); setOffset(0); }}>
                <SelectTrigger aria-label="Filter by role" className="w-[140px] bg-background/80"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All roles</SelectItem>
                  <SelectItem value="user">Passengers</SelectItem>
                  <SelectItem value="rider">Riders</SelectItem>
                </SelectContent>
              </Select>
            )}

            {activeView === "all" && (
              <Select value={statusFilter} onValueChange={(value) => { setStatusFilter(value); setOffset(0); }}>
                <SelectTrigger aria-label="Filter by status" className="w-[175px] bg-background/80"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All statuses</SelectItem>
                  <SelectItem value="active">Active</SelectItem>
                  <SelectItem value="pending">Pending verification</SelectItem>
                  <SelectItem value="verified">Verified riders</SelectItem>
                  <SelectItem value="suspended">Suspended</SelectItem>
                </SelectContent>
              </Select>
            )}

            {activeView !== "pending" && (
              <Select
                value={sortBy}
                onValueChange={(value) => {
                  if (value === "default" || value === "most-blocked") {
                    setSortBy(value);
                    setOffset(0);
                  }
                }}
              >
                <SelectTrigger aria-label="Sort accounts" className="w-[155px] bg-background/80"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="default">Newest first</SelectItem>
                  <SelectItem value="most-blocked">Most blocked</SelectItem>
                </SelectContent>
              </Select>
            )}
          </div>

          {activeView !== "all" && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-background/60 px-3.5 py-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-foreground">{queueMeta.title}</span>
                <span className="text-muted-foreground">· {queueMeta.description}</span>
              </div>
              {data && (
                <Badge variant="outline" className="tabular-nums">
                  {plural(data.total, activeView === "blocked" || activeView === "pending" || activeView === "vehicle-change" ? "rider" : "account")}
                </Badge>
              )}
            </div>
          )}
        </div>

        {error && <p role="alert" className="p-4 text-sm text-destructive">Could not load accounts: {error.message}</p>}
        {!data && !error ? (
          <div className="space-y-3 p-4">
            {Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-14 w-full" />)}
          </div>
        ) : !data ? (
          <div className="flex items-center justify-between gap-3 p-5 text-sm text-muted-foreground">
            <span>Account list is unavailable.</span>
            <Button variant="outline" onClick={() => void mutate()}>Retry</Button>
          </div>
        ) : sortedItems.length === 0 ? (
          <div className="flex flex-col items-center px-4 py-12 text-center">
            <span className="mb-3 grid size-11 place-items-center rounded-full bg-muted text-muted-foreground">
              <UsersRound className="size-5" />
            </span>
            <p className="font-medium">{search.trim() ? "No matching accounts" : queueMeta.emptyTitle}</p>
            <p className="mt-1 text-sm text-muted-foreground">
              {search.trim() ? "Try a different search term or clear your search." : queueMeta.emptyDescription}
            </p>
            {search.trim() && (
              <Button type="button" size="sm" variant="outline" className="mt-3" onClick={() => { setSearch(""); setOffset(0); }}>
                Clear search
              </Button>
            )}
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <Table className="min-w-[1020px]">
                <TableHeader>
                  <TableRow className="bg-muted/10 hover:bg-muted/10">
                    <TableHead className="w-[260px]">Account</TableHead>
                    <TableHead className="w-[190px]">Status</TableHead>
                    <TableHead>{activeView === "blocked" ? "Rider & block standing" : "Rider / vehicle details"}</TableHead>
                    <TableHead>Trip activity</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {sortedItems.map((account) => {
                    const highCancelRate = account.stats.account_cancellations > 0 && account.stats.cancellation_rate >= 0.25;
                    return (
                      <TableRow key={account.id} className="align-top">
                        <TableCell>
                          <div className="flex items-start gap-2.5">
                            <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-full border bg-muted/50 text-xs font-semibold text-foreground/80">
                              {initials(account.full_name)}
                            </span>
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="truncate font-medium">{account.full_name}</span>
                                <Badge variant="outline" className="h-4 px-1.5 text-[10px] font-normal text-muted-foreground">
                                  {account.role === "user" ? "Passenger" : "Rider"}
                                </Badge>
                                {account.is_simulated && (
                                  <Badge variant="outline" className="h-4 gap-0.5 px-1.5 text-[10px] font-normal text-muted-foreground">
                                    <Bot className="size-2.5" /> Sim
                                  </Badge>
                                )}
                              </div>
                              <div className="truncate text-xs text-muted-foreground">{account.email}</div>
                              <div className="text-xs text-muted-foreground">{account.phone}</div>
                              <div className="mt-0.5 text-[11px] text-muted-foreground/80">Joined {formatDateTime(account.joined_at)}</div>
                            </div>
                          </div>
                        </TableCell>

                        <TableCell>
                          <div className="flex flex-col items-start gap-1.5">
                            <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium capitalize ${STATUS_STYLE[account.status]}`}>
                              <span className={`size-1.5 rounded-full ${STATUS_DOT[account.status]}`} />
                              {statusLabel(account.status)}
                            </span>

                            {account.role === "rider" && account.status === "pending" && (
                              <span
                                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                                  account.documents_ready
                                    ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-200"
                                    : "border-border bg-muted/50 text-muted-foreground"
                                }`}
                              >
                                {account.documents_ready ? (
                                  <>
                                    <CheckCircle2 className="size-3" /> Docs ready to verify
                                  </>
                                ) : (
                                  <>
                                    <Clock className="size-3" /> Docs incomplete
                                  </>
                                )}
                              </span>
                            )}

                            {account.vehicle_change_pending && (
                              <button
                                type="button"
                                onClick={() => openDocuments(account)}
                                className="inline-flex cursor-pointer"
                              >
                                <Badge variant="outline" className="border-amber-400/30 bg-amber-400/10 text-amber-200 hover:bg-amber-400/20">
                                  <CarFront className="size-3" />
                                  Vehicle change pending
                                </Badge>
                              </button>
                            )}

                            {account.status === "verified" && account.account_status !== "suspended" && account.is_online && (
                              <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-300">
                                <span className="size-1.5 rounded-full bg-emerald-400" />
                                {account.busy ? "On a trip" : "Online now"}
                              </span>
                            )}
                          </div>
                        </TableCell>

                        <TableCell>
                          {account.role === "rider" ? (
                            <div className="space-y-1">
                              <div className="text-sm font-medium">
                                {account.vehicle ? (
                                  <>
                                    {VEHICLE_LABEL[account.vehicle.vehicle_type]}
                                    <span className="font-normal text-muted-foreground"> · {account.vehicle.model} · {account.vehicle.plate_no}</span>
                                  </>
                                ) : (
                                  <span className="text-muted-foreground">No vehicle assigned</span>
                                )}
                              </div>
                              <div className="font-mono text-xs text-muted-foreground">Licence {account.license_no}</div>
                              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                                <RatingText rating={account.rating} count={account.rating_count} />
                                <BlockedBy n={account.blocked_by} onClick={() => openBlocks(account)} />
                              </div>
                            </div>
                          ) : (
                            <span className="text-xs text-muted-foreground">Passenger account</span>
                          )}
                        </TableCell>

                        <TableCell className="text-sm">
                          <div className="font-medium tabular-nums">
                            {account.stats.trips_completed} completed{" "}
                            <span className="font-normal text-muted-foreground">/ {account.stats.trips_total} total</span>
                          </div>
                          <div className="mt-0.5 text-xs text-muted-foreground tabular-nums">
                            {account.stats.trips_cancelled} cancelled ·{" "}
                            <span className={highCancelRate ? "font-medium text-amber-300" : undefined}>
                              {account.stats.account_cancellations} by account ({formatPercent(account.stats.cancellation_rate)})
                            </span>
                          </div>
                        </TableCell>

                        <TableCell className="text-right">
                          <div className="flex justify-end gap-1.5">
                            <Button size="sm" variant="outline" onClick={() => setInspecting(account)}>
                              Inspect
                            </Button>
                            {account.role === "rider" && !account.is_simulated && (
                              <Button
                                size="sm"
                                variant={account.status === "pending" || account.vehicle_change_pending ? "default" : "ghost"}
                                onClick={() => openDocuments(account)}
                              >
                                <FileSearch />
                                {account.vehicle_change_pending
                                  ? "Review vehicle"
                                  : account.status === "pending"
                                    ? account.documents_ready
                                      ? "Verify"
                                      : "Review"
                                    : "Documents"}
                              </Button>
                            )}
                            {!account.is_simulated && (
                              <Button
                                size="sm"
                                variant={account.account_status === "suspended" ? "outline" : "ghost"}
                                className={
                                  account.account_status === "suspended"
                                    ? "border-emerald-400/30 text-emerald-300 hover:bg-emerald-400/10 hover:text-emerald-200"
                                    : "text-muted-foreground hover:text-destructive"
                                }
                                disabled={busy === account.id}
                                onClick={() => void changeAccountStatus(account)}
                              >
                                {busy === account.id ? (
                                  <Loader2 className="animate-spin" />
                                ) : account.account_status === "suspended" ? (
                                  <RotateCcw />
                                ) : (
                                  <Ban />
                                )}
                                {account.account_status === "suspended" ? "Reactivate" : "Suspend"}
                              </Button>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
            <div className="flex items-center justify-between border-t px-4 py-3 text-xs text-muted-foreground">
              <span>
                Showing {offset + 1}–{Math.min(offset + sortedItems.length, data.total)} of {data.total}
              </span>
              <div className="flex gap-2">
                <Button size="sm" variant="outline" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>
                  Previous
                </Button>
                <Button size="sm" variant="outline" disabled={offset + sortedItems.length >= data.total} onClick={() => setOffset(offset + PAGE_SIZE)}>
                  Next
                </Button>
              </div>
            </div>
          </>
        )}
      </Card>

      <AccountDetailsDialog key={inspecting?.id ?? "closed"} account={inspecting} onOpenChange={(open) => !open && setInspecting(null)} />
      <DocumentReviewDialog rider={reviewing} onOpenChange={(open) => !open && setReviewing(null)} onChanged={() => void mutate()} />
      <RiderBlocksDialog rider={blockDetailsRider} onOpenChange={(open) => !open && setBlockDetailsRider(null)} />
    </div>
  );
}

function RiderBlocksDialog({ rider, onOpenChange }: { rider: AdminRider | null; onOpenChange: (open: boolean) => void }) {
  const { data: blocks, error, isLoading } = useSWR<RiderBlock[]>(
    rider ? `/api/admin/riders/${rider.id}/blocks` : null,
    fetcher,
  );

  return (
    <Dialog open={!!rider} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Passenger blocks · {rider?.full_name ?? "Rider"}</DialogTitle>
          <DialogDescription>Reasons are shown newest first and are only visible to admins.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {isLoading && Array.from({ length: 3 }, (_, index) => <Skeleton key={index} className="h-20" />)}
          {error && <p role="alert" className="text-sm text-destructive">Could not load block details: {error.message}</p>}
          {blocks?.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">No passenger blocks found.</p>}
          {blocks?.map((block, index) => (
            <article key={`${block.date}-${index}`} className="space-y-2 rounded-lg border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium">{block.passenger_first_name}</span>
                <time dateTime={block.date} className="text-xs text-muted-foreground">{formatDateTime(block.date)}</time>
              </div>
              <p className="text-sm text-muted-foreground">{block.reason?.trim() || "No reason provided"}</p>
            </article>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function BlockedBy({ n, onClick }: { n?: number; onClick: () => void }) {
  if (!n) return null;
  return (
    <button
      type="button"
      className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-amber-400/30 bg-amber-400/10 px-2 py-0.5 text-[11px] font-medium text-amber-200 transition-colors hover:bg-amber-400/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      title="Show passenger block reasons"
      aria-label={`Show ${n} passenger block${n === 1 ? "" : "s"}`}
      onClick={onClick}
    >
      <AlertTriangle className="size-3" />
      Blocked by {n}
    </button>
  );
}
