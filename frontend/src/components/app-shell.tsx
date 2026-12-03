"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import useSWR from "swr";
import { LottieSvg } from "lottie-react";
import { Bell, BellOff, BellRing, KeyRound, LogOut } from "lucide-react";
import { RiderLanguageToggle } from "@/components/rider/language-toggle";
import { OPEN_PROFILE_EVENT, RiderProfile } from "@/components/rider/rider-profile";
import { RiderThemeToggle } from "@/components/rider/theme-toggle";
import { ChangePasswordForm } from "@/components/change-password-form";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import logoAnimation from "@/assets/cholo-logo.json";
import { fetcher } from "@/lib/api";
import { useNotificationPermission } from "@/lib/notifications";
import { useRiderFontScope, useRiderLang } from "@/lib/rider-i18n";
import { useRiderThemeScope } from "@/lib/rider-theme";
import { useAuthFileUrl } from "@/lib/server";
import type { RiderMe } from "@/lib/types";
import { useRealtime } from "@/lib/realtime";
import { clearSession, homeFor, useSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import type { Profile, Role } from "@/lib/types";

const PORTAL_NAME: Record<Role, string> = { user: "Passenger", rider: "Rider", admin: "Admin", support: "Support agent" };

function RiderPortalBadge({ role, active }: { role: Role; active: boolean }) {
  const { isBn } = useRiderLang();
  const bn = active && isBn;
  return (
    <Badge variant="secondary" className="hidden sm:inline-flex">
      {bn ? "রাইডার পোর্টাল" : `${PORTAL_NAME[role]} portal`}
    </Badge>
  );
}

export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn("block shrink-0 overflow-hidden", className)}>
      <LottieSvg src={logoAnimation} autoplay loop aria-hidden style={{ width: "100%", height: "100%" }} />
    </span>
  );
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <span role="img" aria-label="Cholo" className={cn("wordmark", className)}>
      <span aria-hidden className="wordmark-part" data-text="Chol">
        Chol
      </span>
      <span aria-hidden className="wordmark-part wordmark-pin" data-text="o">
        o
      </span>
    </span>
  );
}

export function Brand({ compactOnMobile = false }: { compactOnMobile?: boolean }) {
  return (
    <Link href="/" className="flex shrink-0 items-center gap-1 sm:gap-2">
      <Logo className={compactOnMobile ? "h-6 w-10 sm:h-9 sm:w-16" : "h-9 w-16"} />
      <Wordmark className={compactOnMobile ? "text-lg sm:text-2xl" : "text-2xl"} />
    </Link>
  );
}

function initials(name: string) {
  return name
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase())
    .join("");
}

function UserMenu({ profile }: { profile: Profile }) {
  const router = useRouter();
  const [changingPassword, setChangingPassword] = useState(false);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" className="h-9 gap-2 px-2">
            <Avatar className="size-7">
              <AvatarFallback className="text-xs">{initials(profile.full_name)}</AvatarFallback>
            </Avatar>
            <span className="hidden text-sm sm:inline">{profile.full_name}</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuLabel className="flex flex-col gap-0.5">
            <span>{profile.full_name}</span>
            <span className="text-xs font-normal text-muted-foreground">{profile.email}</span>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setChangingPassword(true)}>
            <KeyRound /> Change password
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => {
              clearSession();
              router.replace("/login");
            }}
          >
            <LogOut /> Log out
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog open={changingPassword} onOpenChange={setChangingPassword}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Change password</DialogTitle>
            <DialogDescription>Changing it logs you out on your other devices.</DialogDescription>
          </DialogHeader>
          <ChangePasswordForm onDone={() => setChangingPassword(false)} />
        </DialogContent>
      </Dialog>
    </>
  );
}

/** Rider: the avatar opens the full profile page instead of a menu. */
function RiderProfileButton({ profile }: { profile: Profile }) {
  const [open, setOpen] = useState(false);
  const [section, setSection] = useState<string | undefined>();
  const { tx } = useRiderLang();
  useRiderFontScope(true);
  useRiderThemeScope(true);
  const { data: riderMe } = useSWR<RiderMe>("/api/rider/me", fetcher);
  const avatarUrl = useAuthFileUrl(riderMe?.avatar_url ?? profile.avatar_url);
  useEffect(() => {
    const onOpen = (e: Event) => {
      setSection((e as CustomEvent<string | undefined>).detail);
      setOpen(true);
    };
    window.addEventListener(OPEN_PROFILE_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_PROFILE_EVENT, onOpen);
  }, []);
  return (
    <>
      <RiderThemeToggle />
      <RiderLanguageToggle />
      <Button
        variant="ghost"
        className="h-8 gap-2 px-0.5 sm:h-9 sm:px-2"
        aria-label={tx("Open profile", "প্রোফাইল খুলুন")}
        onClick={() => {
          setSection(undefined);
          setOpen(true);
        }}
      >
        <Avatar className="size-7 sm:size-8">
          {avatarUrl && <AvatarImage src={avatarUrl} alt={profile.full_name} />}
          <AvatarFallback className="text-xs">{initials(profile.full_name)}</AvatarFallback>
        </Avatar>
        <span className="hidden text-sm sm:inline">{profile.full_name}</span>
      </Button>
      {open && <RiderProfile initialSection={section} onClose={() => setOpen(false)} />}
    </>
  );
}

function LiveIndicator({ isRider }: { isRider?: boolean }) {
  const { status } = useRealtime();
  const { isBn } = useRiderLang();
  const bn = !!isRider && isBn;

  const text =
    status === "live"
      ? bn
        ? "লাইভ"
        : "Live"
      : status === "offline"
        ? bn
          ? "অফলাইন"
          : "Offline"
        : bn
          ? "পুনঃসংযোগ"
          : "Reconnecting";

  const tooltipText =
    status === "live"
      ? bn
        ? "রিয়েল-টাইম আপডেট চালু আছে"
        : "Real-time updates are on"
      : status === "offline"
        ? bn
          ? "ইন্টারনেট সংযোগ বিচ্ছিন্ন; পুনরায় যুক্ত হলেই সিঙ্ক হবে"
          : "No internet connection; will sync automatically once back online"
        : bn
          ? "লাইভ সংযোগ পুনঃস্থাপন হচ্ছে; প্রতি কয়েক সেকেন্ডে রিফ্রেশ হচ্ছে"
          : "Reconnecting live socket; refreshing every few seconds";

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          data-testid="live-connection-indicator"
          data-status={status}
          className={cn(
            isRider
              ? "inline-flex shrink-0 items-center gap-1 rounded-full border border-border/70 bg-muted/40 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground sm:gap-1.5 sm:px-2 sm:text-xs"
              : "hidden items-center gap-1.5 text-xs text-muted-foreground sm:inline-flex",
          )}
          role="status"
        >
          <span
            className={cn(
              "size-1.5 shrink-0 rounded-full sm:size-2",
              status === "live" ? "bg-emerald-400" : status === "offline" ? "bg-red-500" : "animate-pulse bg-amber-400",
            )}
          />
          <span className="max-w-[78px] truncate sm:max-w-none">{text}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent>{tooltipText}</TooltipContent>
    </Tooltip>
  );
}

function NotificationButton({ isRider }: { isRider?: boolean }) {
  const { permission, request } = useNotificationPermission();
  const { isBn } = useRiderLang();
  const bn = !!isRider && isBn;
  if (permission === "unsupported") return null;
  const label =
    permission === "granted"
      ? bn
        ? "নোটিফিকেশন চালু আছে"
        : "Notifications are on"
      : permission === "denied"
        ? bn
          ? "ব্রাউজার সেটিংসে নোটিফিকেশন বন্ধ রয়েছে"
          : "Notifications are blocked in your browser settings"
        : bn
          ? "নোটিফিকেশন চালু করুন"
          : "Turn on notifications";
  const Icon = permission === "granted" ? BellRing : permission === "denied" ? BellOff : Bell;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon" className="size-7 sm:size-9" aria-label={label} onClick={permission === "default" ? request : undefined}>
          <Icon className={cn("size-4", permission === "default" && "text-amber-300")} />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

export interface NavItem {
  href: string;
  label: string;
}

function PortalNav({ items }: { items: NavItem[] }) {
  const pathname = usePathname();
  return (
    <nav className="flex items-center gap-1" aria-label="Portal">
      {items.map((item) => (
        <Link
          key={item.href}
          href={item.href}
          aria-current={pathname === item.href ? "page" : undefined}
          className={cn(
            "rounded-md px-2.5 py-1.5 text-sm transition-colors",
            pathname === item.href ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {item.label}
        </Link>
      ))}
    </nav>
  );
}

/** Page frame for a role's portal: redirects anonymous visitors to login. */
export function PortalShell({
  role,
  children,
  actions,
  nav,
}: {
  role: Role;
  children: (profile: Profile) => ReactNode;
  actions?: ReactNode;
  nav?: NavItem[];
}) {
  const session = useSession();
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    if (session.status === "anonymous") router.replace(`/login?next=${encodeURIComponent(pathname)}`);
  }, [session.status, router, pathname]);

  if (session.status !== "authenticated") {
    return (
      <div className="flex flex-1 flex-col">
        <header className="flex h-14 items-center border-b px-4">
          <Brand />
        </header>
        <div className="grid flex-1 gap-4 p-6 md:grid-cols-[380px_1fr]">
          <Skeleton className="h-96" />
          <Skeleton className="h-96" />
        </div>
      </div>
    );
  }

  const { profile } = session;
  const isRiderPortal = role === "rider" && profile.role === "rider";
  return (
    <div className="flex h-dvh flex-col">
      <header className="flex h-14 shrink-0 items-center gap-1.5 border-b bg-background/80 px-2.5 sm:gap-3 sm:px-4 backdrop-blur print:hidden">
        <Brand compactOnMobile={isRiderPortal} />
        <RiderPortalBadge role={role} active={isRiderPortal} />
        {nav && <PortalNav items={nav} />}
        <div className="ml-auto flex items-center gap-1 sm:gap-2">
          {actions}
          {(role !== "support" || profile.approval_status === "approved") && (
            <>
              <LiveIndicator isRider={isRiderPortal} />
              <NotificationButton isRider={isRiderPortal} />
            </>
          )}
          {isRiderPortal ? <RiderProfileButton profile={profile} /> : <UserMenu profile={profile} />}
        </div>
      </header>
      {profile.role === role ? (
        children(profile)
      ) : (
        <div className="grid flex-1 place-items-center p-6 text-center">
          <div className="space-y-3">
            <p className="text-muted-foreground">
              You are signed in as {profile.role === "admin" ? "an" : "a"} {PORTAL_NAME[profile.role].toLowerCase()}. This page is the {PORTAL_NAME[role].toLowerCase()} portal.
            </p>
            <Button asChild>
              <Link href={homeFor(profile.role)}>Go to the {PORTAL_NAME[profile.role].toLowerCase()} portal</Link>
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
