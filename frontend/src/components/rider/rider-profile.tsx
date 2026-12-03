"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import useSWR from "swr";
import {
  Bell,
  BellOff,
  BellRing,
  Bike,
  ChevronLeft,
  ChevronRight,
  Clock,
  CreditCard,
  Edit2,
  FileCheck2,
  Globe,
  History,
  IdCard,
  KeyRound,
  Layers,
  LogOut,
  Mail,
  Phone,
  RefreshCw,
  ShieldCheck,
  Sun,
} from "lucide-react";
import { ChangePasswordForm } from "@/components/change-password-form";
import { RatingText, Stat, VehicleIcon, VehicleTag } from "@/components/ride-bits";
import { ChangeVehicleScreen } from "@/components/rider/change-vehicle-screen";
import { DocumentsScreen } from "@/components/rider/documents-screen";
import { EarningsScreen } from "@/components/rider/earnings-screen";
import { EditPersonalDetailsScreen } from "@/components/rider/edit-personal-details-screen";
import { RiderLanguageToggle } from "@/components/rider/language-toggle";
import { RiderThemeToggle } from "@/components/rider/theme-toggle";
import { TripHistory } from "@/components/trip-history";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { toast } from "sonner";
import { api, fetcher } from "@/lib/api";
import { formatPercent, formatTaka, VEHICLE_COLOR } from "@/lib/format";
import { useNotificationPermission } from "@/lib/notifications";
import { riderCount, riderVehicleLabel, useRiderLang } from "@/lib/rider-i18n";
import { useAuthFileUrl } from "@/lib/server";
import { clearSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import type { RiderEarnings, RiderMe, Trip, VehicleChange } from "@/lib/types";

export const OPEN_PROFILE_EVENT = "rider:open-profile";

const STATUS_BADGE: Record<RiderMe["status"], { label: string; bn: string; className: string }> = {
  verified: { label: "Active", bn: "সক্রিয়", className: "border-emerald-400/30 bg-emerald-400/10 text-emerald-200" },
  pending: { label: "Pending verification", bn: "যাচাই অপেক্ষমাণ", className: "border-amber-400/30 bg-amber-400/10 text-amber-200" },
  suspended: { label: "Suspended", bn: "স্থগিত", className: "border-red-400/30 bg-red-400/10 text-red-200" },
};

function initials(name: string) {
  return name
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase())
    .join("");
}

function Section({
  id,
  icon,
  title,
  action,
  children,
}: {
  id: string;
  icon: ReactNode;
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section id={id} className="min-w-0 scroll-mt-16 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold [&_svg]:size-4 [&_svg]:text-muted-foreground">
          {icon} {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function InfoRow({ icon, label, value }: { icon: ReactNode; label: string; value: ReactNode }) {
  return (
    <div className="flex min-w-0 items-center gap-3 px-4 py-3 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground">
      {icon}
      <div className="min-w-0 flex-1">
        <div className="text-xs text-muted-foreground">{label}</div>
        <div className="truncate text-sm font-medium">{value || "—"}</div>
      </div>
    </div>
  );
}

function NotificationRow() {
  const { permission, request } = useNotificationPermission();
  const { tx } = useRiderLang();
  if (permission === "unsupported") return null;
  const Icon = permission === "granted" ? BellRing : permission === "denied" ? BellOff : Bell;
  const text =
    permission === "granted"
      ? tx("On", "চালু")
      : permission === "denied"
        ? tx("Blocked in browser settings", "ব্রাউজার সেটিংসে বন্ধ")
        : tx("Off", "বন্ধ");
  return (
    <div className="flex items-center gap-3 px-4 py-3">
      <Icon className="size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium">{tx("Trip notifications", "ট্রিপ নোটিফিকেশন")}</div>
        <div className="text-xs text-muted-foreground">{text}</div>
      </div>
      {permission === "default" && (
        <Button size="sm" variant="outline" onClick={request}>
          {tx("Turn on", "চালু করুন")}
        </Button>
      )}
    </div>
  );
}

/** Full-screen rider profile. Slides in from the right (right-to-left wipe) over the home screen; vertical scrolling only. */
export function RiderProfile({ onClose, initialSection }: { onClose: () => void; initialSection?: string }) {
  const router = useRouter();
  const { lang, isBn, tx } = useRiderLang();
  const [closing, setClosing] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [chainingBusy, setChainingBusy] = useState(false);
  const [changingPassword, setChangingPassword] = useState(false);
  const [activeSubscreen, setActiveSubscreen] = useState<"edit-personal" | "change-vehicle" | "documents" | "earnings" | null>(
    initialSection === "documents" ? "documents" : initialSection === "earnings" ? "earnings" : null,
  );
  const scroller = useRef<HTMLDivElement>(null);

  const { data: me, mutate: refreshMe } = useSWR<RiderMe>("/api/rider/me", fetcher);
  const isVerified = me?.status === "verified";
  const avatarUrl = useAuthFileUrl(me?.avatar_url);
  const { data: earnings } = useSWR<RiderEarnings>(isVerified ? "/api/rider/earnings" : null, fetcher);
  const { data: vehicleChange } = useSWR<VehicleChange | null>(isVerified ? "/api/rider/vehicle-change" : null, fetcher);
  const { data: history } = useSWR<Trip[]>(isVerified ? "/api/rider/trips" : null, fetcher);

  function close() {
    setClosing(true);
    setTimeout(onClose, 260);
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (activeSubscreen) {
          setActiveSubscreen(null);
        } else {
          close();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSubscreen]);

  useEffect(() => {
    if (!initialSection || initialSection === "documents" || initialSection === "earnings") return;
    const t = setTimeout(() => document.getElementById(initialSection)?.scrollIntoView({ behavior: "smooth" }), 350);
    return () => clearTimeout(t);
  }, [initialSection]);

  const status = me ? STATUS_BADGE[me.status] : null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Rider profile"
      className={cn(
        "fixed inset-0 z-[3000] flex flex-col overflow-hidden bg-background",
        closing ? "profile-wipe-out" : "profile-wipe-in",
      )}
    >
      <header className="flex h-14 shrink-0 items-center gap-2 border-b px-2">
        <Button variant="ghost" size="icon" onClick={close} aria-label={tx("Back", "পেছনে")}>
          <ChevronLeft />
        </Button>
        <h1 className="text-base font-semibold">{tx("Profile", "প্রোফাইল")}</h1>
      </header>

      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-x-none">
        <div className="mx-auto w-full min-w-0 max-w-xl space-y-8 break-words px-4 py-6 pb-[max(2rem,env(safe-area-inset-bottom))]">
          {!me ? (
            <div className="space-y-4">
              <Skeleton className="h-32" />
              <Skeleton className="h-48" />
              <Skeleton className="h-48" />
            </div>
          ) : (
            <>
              {/* Identity & Overall stats */}
              <div className="flex flex-col items-center gap-3 text-center">
                <Avatar className="size-24">
                  {avatarUrl && <AvatarImage src={avatarUrl} alt={me.full_name} />}
                  <AvatarFallback className="text-3xl">{initials(me.full_name)}</AvatarFallback>
                </Avatar>
                <div className="min-w-0 max-w-full">
                  <div className="text-xl font-semibold">{me.full_name}</div>
                  {isVerified && (
                    <div className="mt-1 flex flex-wrap items-center justify-center gap-2 text-sm text-muted-foreground">
                      <RatingText rating={me.rating} count={me.rating_count} newLabel={tx("New", "নতুন")} />
                    </div>
                  )}
                </div>
                {isVerified && status && (
                  <Badge variant="outline" className={status.className}>
                    <ShieldCheck className="size-3" /> {isBn ? status.bn : status.label}
                  </Badge>
                )}
              </div>

              {/* Lifetime Performance Overview (verified riders only) */}
              {isVerified && (
                <div className="grid grid-cols-2 gap-2">
                  <Stat
                    label={tx("Total completed", "মোট সম্পন্ন")}
                    value={riderCount(me.trips_completed, "trip", "trips", "টি ট্রিপ", lang)}
                  />
                  <Stat
                    label={tx("Cancel rate", "বাতিলের হার")}
                    value={formatPercent(me.cancel_rate)}
                    hint={tx("Lower rates rank you higher", "কম হার আপনাকে এগিয়ে রাখে")}
                  />
                </div>
              )}

              {/* Section 1: Personal Details with Edit button */}
              <Section
                id="personal"
                icon={<IdCard />}
                title={tx("Personal Details", "ব্যক্তিগত তথ্য")}
                action={
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-8 gap-1.5 text-xs text-primary"
                    onClick={() => setActiveSubscreen("edit-personal")}
                  >
                    <Edit2 className="size-3.5" /> {tx("Edit", "সম্পাদনা")}
                  </Button>
                }
              >
                <div className="divide-y rounded-xl border">
                  <InfoRow icon={<Mail />} label={tx("Email Address", "ইমেইল ঠিকানা")} value={me.email} />
                  <InfoRow icon={<Phone />} label={tx("Phone Number", "ফোন নম্বর")} value={me.phone} />
                  {isVerified && me.license_no && (
                    <InfoRow
                      icon={<IdCard />}
                      label={tx("Driving Licence Number (Fixed)", "ড্রাইভিং লাইসেন্স নম্বর (অপরিবর্তনীয়)")}
                      value={
                        <span className="flex items-center gap-1.5">
                          {me.license_no}
                        </span>
                      }
                    />
                  )}
                </div>
              </Section>

              {/* Verified-only sections: vehicle, earnings, documents, trip history */}
              {isVerified && (
                <>
                  {/* Section 2: Vehicle Details with Change Vehicle Details button */}
                  <Section
                    id="vehicle"
                    icon={me.vehicle ? <VehicleIcon type={me.vehicle.vehicle_type} /> : <Bike />}
                    title={tx("Vehicle Details", "গাড়ির তথ্য")}
                    action={
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-8 gap-1.5 text-xs"
                        onClick={() => setActiveSubscreen("change-vehicle")}
                      >
                        <RefreshCw className="size-3.5" /> {tx("Change Vehicle", "গাড়ি পরিবর্তন")}
                      </Button>
                    }
                  >
                    {me.vehicle ? (
                      <div className="space-y-3">
                        <div className="flex min-w-0 items-center gap-3 rounded-xl border p-4">
                          <span className="grid size-11 shrink-0 place-items-center rounded-full bg-muted">
                            <VehicleIcon
                              type={me.vehicle.vehicle_type}
                              className="size-5"
                              style={{ color: VEHICLE_COLOR[me.vehicle.vehicle_type] }}
                            />
                          </span>
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="truncate text-sm font-semibold">{me.vehicle.model}</div>
                            <div className="truncate text-xs text-muted-foreground">
                              {tx("Plate:", "প্লেট:")} {me.vehicle.plate_no}
                            </div>
                            {(me.vehicle.color || me.vehicle.registration_no) && (
                              <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                                {me.vehicle.color && (
                                  <span>
                                    {tx("Color:", "রঙ:")} {me.vehicle.color}
                                  </span>
                                )}
                                {me.vehicle.registration_no && (
                                  <span>
                                    {tx("Reg:", "রেজি:")} {me.vehicle.registration_no}
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                          <div className="flex shrink-0 flex-col items-end gap-1">
                            <VehicleTag
                              type={me.vehicle.vehicle_type}
                              label={riderVehicleLabel(me.vehicle.vehicle_type, lang)}
                              className="text-xs"
                            />
                            <span className={cn("text-xs", me.vehicle.verified ? "text-emerald-300" : "text-amber-300")}>
                              {me.vehicle.verified ? tx("Verified", "যাচাইকৃত") : tx("Pending", "অপেক্ষমাণ")}
                            </span>
                          </div>
                        </div>

                        {/* Pending vehicle change alert banner if exists */}
                        {vehicleChange && vehicleChange.status === "pending" && (
                          <button
                            type="button"
                            onClick={() => setActiveSubscreen("change-vehicle")}
                            className="flex w-full items-center justify-between gap-3 rounded-xl border border-amber-400/40 bg-amber-400/10 p-3 text-left text-xs transition-colors hover:bg-amber-400/15"
                          >
                            <div className="flex items-center gap-2">
                              <Clock className="size-4 shrink-0 text-amber-300" />
                              <div>
                                <span className="font-semibold text-amber-200">
                                  {tx("Vehicle Change Pending Review", "গাড়ি পরিবর্তনের অনুরোধ পর্যালোচনাধীন")}
                                </span>
                                <div className="text-muted-foreground">
                                  {tx("Requested", "অনুরোধ:")} {vehicleChange.model} ({vehicleChange.plate_no})
                                </div>
                              </div>
                            </div>
                            <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                          </button>
                        )}
                      </div>
                    ) : (
                      <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed p-6 text-center">
                        <p className="text-sm text-muted-foreground">{tx("No vehicle registered yet.", "এখনো কোনো গাড়ি নিবন্ধিত হয়নি।")}</p>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setActiveSubscreen("change-vehicle")}
                        >
                          {tx("Register a vehicle", "গাড়ি নিবন্ধন করুন")}
                        </Button>
                      </div>
                    )}
                  </Section>

                  {/* Section 3: Overview Earnings Data (week, month, commission) */}
                  <Section
                    id="earnings"
                    icon={<CreditCard />}
                    title={tx("Earnings Overview", "আয়ের সংক্ষিপ্ত বিবরণ")}
                    action={
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-8 gap-1 text-xs text-primary"
                        onClick={() => setActiveSubscreen("earnings")}
                      >
                        {tx("Full Summary", "বিস্তারিত")} <ChevronRight className="size-3.5" />
                      </Button>
                    }
                  >
                    <div className="grid grid-cols-2 gap-2">
                      <Stat
                        label={tx("Last 7 days", "গত ৭ দিন")}
                        value={earnings ? formatTaka(earnings.week.earnings) : "—"}
                        hint={earnings ? riderCount(earnings.week.trips, "trip", "trips", "টি ট্রিপ", lang) : undefined}
                      />
                      <Stat
                        label={tx("This month", "এই মাস")}
                        value={earnings ? formatTaka(earnings.month.earnings) : "—"}
                        hint={earnings ? riderCount(earnings.month.trips, "trip", "trips", "টি ট্রিপ", lang) : undefined}
                      />
                    </div>

                    {earnings && (
                      <div className="space-y-2 rounded-xl border p-4">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-medium">{tx("Platform commission balance", "প্ল্যাটফর্ম কমিশন বকেয়া")}</span>
                          <span className="text-base font-semibold tabular-nums">
                            {formatTaka(Math.max(0, earnings.balance.commission_due))}
                          </span>
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {isBn
                            ? `প্ল্যাটফর্মের অংশ: মোট ${formatTaka(earnings.balance.commission_total)} · এ পর্যন্ত পরিশোধিত ${formatTaka(earnings.balance.settled)}।`
                            : `Platform share: ${formatTaka(earnings.balance.commission_total)} total · ${formatTaka(earnings.balance.settled)} settled to date.`}
                        </p>
                      </div>
                    )}
                  </Section>

                  {/* Section 4: Documents (Now a menu item navigating to DocumentsScreen) */}
                  <Section id="documents" icon={<FileCheck2 />} title={tx("Documents", "ডকুমেন্টস")}>
                    <button
                      type="button"
                      onClick={() => setActiveSubscreen("documents")}
                      className="flex w-full items-center justify-between gap-3 rounded-xl border p-4 text-left transition-colors hover:bg-muted/50"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <span className="grid size-10 shrink-0 place-items-center rounded-full bg-muted">
                          <FileCheck2 className="size-5 text-muted-foreground" />
                        </span>
                        <div className="min-w-0">
                          <div className="truncate text-sm font-medium">
                            {tx("Licence & Identity Documents", "লাইসেন্স ও পরিচয়পত্র")}
                          </div>
                          <div className="truncate text-xs text-muted-foreground">
                            {tx("Optional. Add them any time.", "ঐচ্ছিক। যেকোনো সময় যোগ করতে পারেন।")}
                          </div>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <Badge variant="outline">{tx("Optional", "ঐচ্ছিক")}</Badge>
                        <ChevronRight className="size-4 text-muted-foreground" />
                      </div>
                    </button>
                  </Section>

                  {/* Section 5: Trip history */}
                  <Section id="history" icon={<History />} title={tx("Trip History", "ট্রিপের ইতিহাস")}>
                    <TripHistory trips={history} empty={tx("No trips yet.", "এখনো কোনো ট্রিপ নেই।")} riderLocale />
                  </Section>
                </>
              )}

              {/* Section 6: Account & settings */}
              <Section id="account" icon={<KeyRound />} title={tx("Account & Security", "অ্যাকাউন্ট ও নিরাপত্তা")}>
                <div className="divide-y rounded-xl border">
                  <div className="flex items-center justify-between gap-3 px-4 py-3">
                    <div className="flex min-w-0 items-center gap-3">
                      <Globe className="size-4 shrink-0 text-muted-foreground" />
                      <div className="min-w-0">
                        <div className="text-sm font-medium">{tx("Language / ভাষা", "ভাষা / Language")}</div>
                        <div className="text-xs text-muted-foreground">
                          {tx("Rider portal display language", "রাইডার পোর্টালের ভাষা")}
                        </div>
                      </div>
                    </div>
                    <RiderLanguageToggle />
                  </div>
                  <div className="flex items-center justify-between gap-3 px-4 py-3">
                    <div className="flex min-w-0 items-center gap-3">
                      <Sun className="size-4 shrink-0 text-muted-foreground" />
                      <div className="min-w-0">
                        <div className="text-sm font-medium">{tx("Sunlight High-Contrast", "রোদে স্পষ্ট ডে-লাইট মোড")}</div>
                        <div className="text-xs text-muted-foreground">
                          {tx("Bright outdoor screen & street map", "বাইরের রোদে স্পষ্ট স্ক্রিন ও ম্যাপ")}
                        </div>
                      </div>
                    </div>
                    <RiderThemeToggle variant="pill" />
                  </div>
                  <div className="flex items-center justify-between gap-3 px-4 py-3">
                    <div className="flex min-w-0 items-center gap-3">
                      <Layers className="size-4 shrink-0 text-muted-foreground" />
                      <div className="min-w-0">
                        <div className="text-sm font-medium">{tx("Back-to-back offers", "ধারাবাহিক ট্রিপ অফার")}</div>
                        <div className="text-xs text-muted-foreground">
                          {tx("Receive next ride requests near drop-off", "ড্রপ-অফের কাছে পরবর্তী রাইড অফার পান")}
                        </div>
                      </div>
                    </div>
                    <Switch
                      checked={me.accepts_chained_offers ?? true}
                      disabled={chainingBusy}
                      aria-label={tx("Back-to-back offers", "ধারাবাহিক ট্রিপ অফার")}
                      onCheckedChange={async (enabled) => {
                        setChainingBusy(true);
                        try {
                          const updated = await api<RiderMe>("/api/rider/chaining", { json: { enabled } });
                          await refreshMe(updated, { revalidate: false });
                          toast.success(
                            enabled
                              ? tx("Back-to-back offers turned on", "ধারাবাহিক ট্রিপ অফার চালু হয়েছে")
                              : tx("Back-to-back offers turned off", "ধারাবাহিক ট্রিপ অফার বন্ধ করা হয়েছে"),
                          );
                        } catch {
                          toast.error(tx("Could not update chaining preference", "পছন্দ হালনাগাদ করা যায়নি"));
                        } finally {
                          setChainingBusy(false);
                        }
                      }}
                    />
                  </div>
                  <NotificationRow />
                  <button
                    type="button"
                    onClick={() => setChangingPassword((v) => !v)}
                    className="flex w-full items-center gap-3 px-4 py-3 text-left text-sm font-medium hover:bg-muted/50"
                  >
                    <KeyRound className="size-4 text-muted-foreground" /> {tx("Change password", "পাসওয়ার্ড পরিবর্তন")}
                  </button>
                  {changingPassword && (
                    <div className="space-y-2 p-4">
                      <p className="text-xs text-muted-foreground">
                        {tx("Changing it logs you out on your other devices.", "পাসওয়ার্ড পরিবর্তন করলে অন্যান্য ডিভাইস থেকে লগ আউট হবে।")}
                      </p>
                      <ChangePasswordForm onDone={() => setChangingPassword(false)} />
                    </div>
                  )}
                </div>
                <Button
                  variant="outline"
                  disabled={loggingOut}
                  className="w-full text-red-300 hover:text-red-200"
                  onClick={async () => {
                    setLoggingOut(true);
                    if (me?.is_online) {
                      await api("/api/rider/online", { json: { is_online: false } }).catch(() => undefined);
                    }
                    clearSession();
                    router.replace("/login");
                  }}
                >
                  <LogOut className="size-4" /> {tx("Log out", "লগ আউট")}
                </Button>
              </Section>
            </>
          )}
        </div>
      </div>

      {/* Slide-in Subpages */}
      {activeSubscreen === "edit-personal" && me && (
        <EditPersonalDetailsScreen
          me={me}
          onBack={() => setActiveSubscreen(null)}
          onSaved={async () => {
            await refreshMe();
          }}
        />
      )}

      {activeSubscreen === "change-vehicle" && me && (
        <ChangeVehicleScreen
          me={me}
          onBack={() => setActiveSubscreen(null)}
          onSuccess={async () => {
            await refreshMe();
          }}
        />
      )}

      {activeSubscreen === "documents" && (
        <DocumentsScreen onBack={() => setActiveSubscreen(null)} />
      )}

      {activeSubscreen === "earnings" && (
        <EarningsScreen onBack={() => setActiveSubscreen(null)} />
      )}
    </div>,
    document.body,
  );
}
