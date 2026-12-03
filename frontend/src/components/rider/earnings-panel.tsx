"use client";

import useSWR from "swr";
import { RefreshCw } from "lucide-react";
import { Stat, VehicleTag } from "@/components/ride-bits";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { fetcher } from "@/lib/api";
import { formatTaka } from "@/lib/format";
import { riderCount, riderDateTime, riderVehicleLabel, translateRiderError, useRiderLang } from "@/lib/rider-i18n";
import type { PaymentRow, RiderEarnings } from "@/lib/types";

const PAYMENT_BADGE: Record<PaymentRow["status"], string> = {
  pending: "border-amber-400/30 bg-amber-400/10 text-amber-200",
  collected: "border-border bg-muted text-muted-foreground",
  disputed: "border-red-400/30 bg-red-400/10 text-red-200",
  waived: "border-border bg-muted/60 text-muted-foreground",
};

export function EarningsPanel() {
  const { data, error, isValidating, mutate } = useSWR<RiderEarnings>("/api/rider/earnings", fetcher);
  const { lang, isBn, tx } = useRiderLang();

  if (error && !data) {
    const raw = error instanceof Error ? error.message : "Could not load earnings";
    return (
      <Alert variant="destructive" className="flex items-center justify-between gap-3">
        <AlertDescription className="min-w-0 break-words">
          {translateRiderError(raw, lang)}
        </AlertDescription>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-9 shrink-0"
          disabled={isValidating}
          onClick={() => void mutate()}
        >
          <RefreshCw className={isValidating ? "animate-spin" : undefined} />
          {tx("Retry", "আবার চেষ্টা")}
        </Button>
      </Alert>
    );
  }

  if (!data) {
    return (
      <div className="space-y-4" aria-busy="true" aria-label={tx("Loading earnings", "আয়ের তথ্য লোড হচ্ছে")}>
        <div className="grid grid-cols-3 gap-2">
          <Skeleton className="h-24 rounded-xl" />
          <Skeleton className="h-24 rounded-xl" />
          <Skeleton className="h-24 rounded-xl" />
        </div>
        <Skeleton className="h-40 rounded-xl" />
        <Skeleton className="h-24 rounded-xl" />
      </div>
    );
  }
  const b = data.balance;
  const daily = data.daily ?? [];
  const maxDay = Math.max(...daily.map((d) => d.earnings), 1);

  return (
    <div className="space-y-5">
      {error && (
        <Alert variant="destructive" className="flex items-center justify-between gap-3">
          <AlertDescription className="min-w-0 break-words">
            {translateRiderError(error instanceof Error ? error.message : "Could not refresh earnings", lang)}
          </AlertDescription>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-9 shrink-0"
            disabled={isValidating}
            onClick={() => void mutate()}
          >
            <RefreshCw className={isValidating ? "animate-spin" : undefined} />
            {tx("Retry", "আবার চেষ্টা")}
          </Button>
        </Alert>
      )}
      <div className="grid grid-cols-3 gap-2">
        <Stat label={tx("Today", "আজ")} value={formatTaka(data.today.earnings)} hint={riderCount(data.today.trips, "trip", "trips", "টি ট্রিপ", lang)} />
        <Stat label={tx("7 days", "৭ দিন")} value={formatTaka(data.week.earnings)} hint={riderCount(data.week.trips, "trip", "trips", "টি ট্রিপ", lang)} />
        <Stat label={tx("This month", "এই মাস")} value={formatTaka(data.month.earnings)} hint={riderCount(data.month.trips, "trip", "trips", "টি ট্রিপ", lang)} />
      </div>

      {daily.length > 0 && (
        <div className="space-y-3 rounded-xl border p-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-medium">{tx("Daily breakdown (last 7 days)", "দৈনিক হিসাব (গত ৭ দিন)")}</h3>
            <span className="text-xs text-muted-foreground tabular-nums">
              {tx("Gross", "মোট")} {formatTaka(data.week.gross)}
            </span>
          </div>
          <ul className="space-y-2.5">
            {daily.map((d) => {
              const pct = d.earnings > 0 ? Math.max(6, Math.round((d.earnings / maxDay) * 100)) : 0;
              return (
                <li key={d.date} className="space-y-1 text-sm">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0 truncate">
                      <span className="font-medium">
                        {d.label === "Today" ? tx("Today", "আজ") : d.label === "Yesterday" ? tx("Yesterday", "গতকাল") : d.label}
                      </span>
                      <span className="ml-2 text-xs text-muted-foreground">
                        {riderCount(d.trips, "trip", "trips", "টি ট্রিপ", lang)}
                      </span>
                    </div>
                    <span className="shrink-0 font-medium tabular-nums">{formatTaka(d.earnings)}</span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                    {pct > 0 && <div className="h-full rounded-full bg-emerald-400/80" style={{ width: `${pct}%` }} />}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <div className="space-y-2 rounded-xl border p-4">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-medium">{tx("Commission owed to the platform", "প্ল্যাটফর্মের প্রাপ্য কমিশন")}</span>
          <span className="text-lg font-semibold tabular-nums">{formatTaka(Math.max(0, b.commission_due))}</span>
        </div>
        <p className="text-xs text-muted-foreground">
          {isBn
            ? `প্রতি ট্রিপের নগদ টাকা আপনি রাখবেন। প্ল্যাটফর্মের অংশ (এ পর্যন্ত ${formatTaka(b.commission_total)}) অ্যাডমিনের সাথে সমন্বয় হবে; পরিশোধিত ${formatTaka(b.settled)}।`
            : `You keep the cash from each trip. The platform's share (${formatTaka(b.commission_total)} so far) is settled with an admin; ${formatTaka(b.settled)} paid to date.`}
        </p>
        {b.pending_confirmations > 0 && (
          <p className="text-xs text-amber-200">
            {isBn
              ? `${b.pending_confirmations}টি ট্রিপের নগদ গ্রহণ নিশ্চিত করার অপেক্ষায় রয়েছে।`
              : `${b.pending_confirmations} trip${b.pending_confirmations > 1 ? "s" : ""} waiting for you to confirm the cash.`}
          </p>
        )}
      </div>

      <div className="space-y-2">
        <h3 className="text-xs font-medium text-muted-foreground">{tx("Recent trips", "সাম্প্রতিক ট্রিপ")}</h3>
        {data.payments.length === 0 && <p className="text-sm text-muted-foreground">{tx("No paid trips yet.", "এখনো কোনো পরিশোধিত ট্রিপ নেই।")}</p>}
        <ul className="space-y-2">
          {data.payments.map((p) => (
            <li key={p.id} className="space-y-1.5 rounded-lg border p-3 text-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-muted-foreground">{riderDateTime(p.created_at, lang)}</span>
                <Badge variant="outline" className={PAYMENT_BADGE[p.status]}>
                  {p.status === "collected"
                    ? tx("Cash collected", "নগদ সংগৃহীত")
                    : p.status === "pending"
                      ? tx("Pending", "অপেক্ষমাণ")
                      : tx("Disputed", "বিরোধ")}
                </Badge>
              </div>
              <div className="truncate">
                {p.pickup_address} <span className="text-muted-foreground">→</span> {p.drop_address}
              </div>
              <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                <VehicleTag type={p.vehicle_type} label={riderVehicleLabel(p.vehicle_type, lang)} className="text-xs" />
                <span className="tabular-nums text-right">
                  {tx("Fare", "ভাড়া")} {formatTaka(p.amount - (p.toll_fee ?? 0))}
                  {(p.toll_fee ?? 0) > 0 ? ` + ${tx("Toll", "টোল")} ${formatTaka(p.toll_fee)}` : ""} − {p.commission_pct}% ={" "}
                  <span className="font-medium text-foreground">{formatTaka(p.rider_earning)}</span>
                </span>
              </div>
            </li>
          ))}
        </ul>
      </div>

      {data.settlements.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-xs font-medium text-muted-foreground">{tx("Settlements", "কমিশন সমন্বয়")}</h3>
          <ul className="space-y-1.5 text-sm">
            {data.settlements.map((s) => (
              <li key={s.id} className="flex justify-between gap-2 rounded-lg bg-muted/50 px-3 py-2">
                <span className="min-w-0 truncate text-muted-foreground">
                  {riderDateTime(s.created_at, lang)}
                  {s.note && ` · ${s.note}`}
                </span>
                <span className="shrink-0 tabular-nums">{formatTaka(s.amount)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
