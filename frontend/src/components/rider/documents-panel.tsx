"use client";

import { Suspense, lazy, useRef, useState } from "react";
import useSWR, { useSWRConfig } from "swr";
import { toast } from "sonner";
import { AlertTriangle, Calendar, Camera, CheckCircle2, Clock, Eye, FileUp, Loader2, RefreshCw, XCircle } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { api, fetcher } from "@/lib/api";
import { riderDateTime, riderDocExpiryLabel, riderDocHint, riderDocLabel, riderDocStatusLabel, translateRiderError, useRiderLang } from "@/lib/rider-i18n";
import { fetchFileUrl, useServerHealth } from "@/lib/server";
import { cn } from "@/lib/utils";
import type { DocumentExpiryStatus, DocumentOverviewSlot, DocumentType, DocumentsOverview, RiderDocument } from "@/lib/types";

const SelfieCaptureDialog = lazy(() =>
  import("@/components/rider/selfie-capture-dialog").then((m) => ({ default: m.SelfieCaptureDialog })),
);

export const STATUS: Record<RiderDocument["status"], { label: string; icon: typeof Clock; className: string }> = {
  pending: { label: "In review", icon: Clock, className: "border-amber-400/30 bg-amber-400/10 text-amber-200" },
  approved: { label: "Approved", icon: CheckCircle2, className: "border-emerald-400/30 bg-emerald-400/10 text-emerald-200" },
  rejected: { label: "Rejected", icon: XCircle, className: "border-red-400/30 bg-red-400/10 text-red-200" },
};

export const EXPIRY_STYLE: Record<DocumentExpiryStatus, string> = {
  expired: "border-red-400/40 bg-red-500/15 text-red-200",
  expiring_soon: "border-amber-400/40 bg-amber-500/15 text-amber-200",
  valid: "border-emerald-400/30 bg-emerald-500/10 text-emerald-200",
};

export const HINT: Record<DocumentType, string> = {
  license: "Both sides readable, not expired",
  insurance: "Valid vehicle insurance policy certificate",
  registration: "Vehicle registration certificate (blue book / smart card)",
  photo: "A clear photo or selfie of your face, no sunglasses",
  vehicle_photo: "The whole vehicle with the number plate readable",
  nid: "Clear photo or PDF of both sides of your National ID card",
  tax_token: "Current BRTA annual tax token showing validity date",
  fitness_certificate: "Valid BRTA fitness certificate (cars and CNGs)",
  enlistment_certificate: "BRTA ridesharing enlistment certificate",
};

export function DocExpiryBadge({ doc }: { doc: RiderDocument }) {
  const { lang } = useRiderLang();
  if (!doc.expiry_status) return null;
  const text = riderDocExpiryLabel(doc.expiry_status, doc.days_until_expiry, lang);
  if (!text) return null;
  return (
    <Badge variant="outline" className={cn("shrink-0 whitespace-nowrap text-[11px]", EXPIRY_STYLE[doc.expiry_status])}>
      <Calendar className="size-3" /> {text}
    </Badge>
  );
}

export function ComplianceSummaryAlert({ overview }: { overview: DocumentsOverview }) {
  const { tx } = useRiderLang();
  const expired = overview.expired_count ?? 0;
  const expiringSoon = overview.expiring_soon_count ?? 0;
  if (expired === 0 && expiringSoon === 0) return null;
  return (
    <Alert
      className={cn(
        "border px-3 py-2.5 text-xs",
        expired > 0 ? "border-red-400/40 bg-red-500/10 text-red-200" : "border-amber-400/40 bg-amber-500/10 text-amber-200",
      )}
    >
      <AlertTriangle className="size-4" />
      <AlertDescription className="text-xs leading-snug">
        {expired > 0
          ? tx(
              `${expired} BRTA document${expired === 1 ? "" : "s"} expired. Upload renewed copy with the new expiry date.`,
              `${expired}টি BRTA ডকুমেন্টের মেয়াদ শেষ হয়েছে। নতুন মেয়াদের তারিখসহ হালনাগাদ কপি আপলোড করুন।`,
            )
          : tx(
              `${expiringSoon} BRTA document${expiringSoon === 1 ? "" : "s"} expiring within 30 days.`,
              `${expiringSoon}টি BRTA ডকুমেন্টের মেয়াদ ৩০ দিনের মধ্যে শেষ হবে।`,
            )}
      </AlertDescription>
    </Alert>
  );
}

export function ExpiryDateRow({
  docType,
  value,
  onChange,
}: {
  docType: DocumentType;
  value: string;
  onChange: (next: string) => void;
}) {
  const { tx } = useRiderLang();
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-background/50 px-2.5 py-1.5">
      <label htmlFor={`exp-${docType}`} className="text-xs text-muted-foreground">
        {tx("Expiry date (optional)", "মেয়াদ শেষের তারিখ (ঐচ্ছিক)")}
      </label>
      <Input
        id={`exp-${docType}`}
        type="date"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-8 w-auto min-w-[140px] text-xs"
      />
    </div>
  );
}

export async function openDocument(doc: RiderDocument) {
  try {
    const url = await fetchFileUrl(`/api/documents/${doc.id}/file`);
    window.open(url, "_blank", "noopener,noreferrer");
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : "Could not open the file");
  }
}

export function UploadButton({
  docType,
  replacing,
  label,
  onUploaded,
  endpoint = "/api/rider/documents",
  useAsProfilePhoto = false,
  expiresAt,
}: {
  docType: DocumentType;
  replacing: boolean;
  label?: string;
  onUploaded: () => void;
  endpoint?: string;
  useAsProfilePhoto?: boolean;
  expiresAt?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const { data: health } = useServerHealth();
  const { lang, isBn, tx } = useRiderLang();

  async function upload(file: File) {
    const limit = (health?.max_upload_mb ?? 5) * 1024 * 1024;
    if (file.size > limit) {
      toast.error(
        isBn ? `ফাইলের আকার ${health?.max_upload_mb ?? 5} MB এর কম হতে হবে` : `Files must be under ${health?.max_upload_mb ?? 5} MB`,
      );
      return;
    }
    const form = new FormData();
    form.append("doc_type", docType);
    if (docType === "photo" && useAsProfilePhoto) {
      form.append("use_as_profile_photo", "true");
    }
    if (expiresAt?.trim()) {
      form.append("expires_at", expiresAt.trim());
    }
    form.append("file", file);
    setBusy(true);
    try {
      await api(endpoint, { method: "POST", body: form });
      toast.success(tx("Uploaded. An admin will review it shortly.", "আপলোড হয়েছে। শীঘ্রই অ্যাডমিন পর্যালোচনা করবেন।"));
      onUploaded();
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Upload failed";
      toast.error(translateRiderError(msg, lang));
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  return (
    <>
      <input
        ref={input}
        type="file"
        accept="image/jpeg,image/png,image/webp,application/pdf"
        className="hidden"
        onChange={(e) => e.target.files?.[0] && void upload(e.target.files[0])}
      />
      <Button size="sm" variant={replacing ? "outline" : "default"} disabled={busy} onClick={() => input.current?.click()}>
        {busy ? <Loader2 className="animate-spin" /> : <FileUp />} {label ?? (replacing ? tx("Replace", "বদলান") : tx("Upload", "আপলোড"))}
      </Button>
    </>
  );
}

export function DocumentsPanel() {
  const { data, error, isValidating, mutate } = useSWR<DocumentsOverview>("/api/rider/documents", fetcher);
  const { mutate: globalMutate } = useSWRConfig();
  const [selfieOpen, setSelfieOpen] = useState(false);
  const [useAsProfile, setUseAsProfile] = useState(true);
  const [expiryDates, setExpiryDates] = useState<Partial<Record<DocumentType, string>>>({});
  const { lang, tx } = useRiderLang();

  if (error && !data) {
    const raw = error instanceof Error ? error.message : "Could not load documents";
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
      <div className="space-y-3" aria-busy="true" aria-label={tx("Loading documents", "ডকুমেন্ট লোড হচ্ছে")}>
        <Skeleton className="h-4 w-3/4" />
        <Skeleton className="h-24 rounded-xl" />
        <Skeleton className="h-24 rounded-xl" />
        <Skeleton className="h-24 rounded-xl" />
        <Skeleton className="h-24 rounded-xl" />
      </div>
    );
  }

  const refreshAll = () => {
    void mutate();
    void globalMutate("/api/rider/me");
  };

  function renderSlots(slots: DocumentOverviewSlot[]) {
    return slots.map((slot) => {
      const { doc_type, label, supports_expiry, applicable = true, applicable_note, document: doc } = slot;
      const st = doc ? STATUS[doc.status] : null;
      const isPhoto = doc_type === "photo";
      const displayLabel = riderDocLabel(doc_type, label, lang);
      const expiryValue = expiryDates[doc_type] ?? (doc?.expires_at ? doc.expires_at.slice(0, 10) : "");
      return (
        <div key={doc_type} className={cn("space-y-2 rounded-xl border p-3", doc?.status === "rejected" && "border-red-400/40", !applicable && "opacity-80")}>
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
                <span>{displayLabel}</span>
                {!applicable && applicable_note && (
                  <Badge variant="outline" className="border-border bg-muted/60 px-1.5 py-0 text-[10px] text-muted-foreground">
                    {applicable_note === "Not required for motorcycles"
                      ? tx("Not required for motorcycles", "মোটরসাইকেলের জন্য প্রযোজ্য নয়")
                      : applicable_note}
                  </Badge>
                )}
              </div>
              <div className="text-xs text-muted-foreground">{riderDocHint(doc_type, lang, HINT[doc_type])}</div>
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1">
              {st ? (
                <Badge variant="outline" className={cn("shrink-0 whitespace-nowrap", st.className)}>
                  <st.icon className="size-3" /> {riderDocStatusLabel(doc!.status, lang)}
                </Badge>
              ) : (
                <Badge variant="outline" className="shrink-0 whitespace-nowrap text-muted-foreground">
                  {applicable ? tx("Not added", "যোগ করা হয়নি") : tx("Optional", "ঐচ্ছিক")}
                </Badge>
              )}
              {doc && <DocExpiryBadge doc={doc} />}
            </div>
          </div>
          {isPhoto && (
            <div className="flex items-center justify-between gap-2 rounded-xl border bg-background/60 px-3 py-2">
              <span className="text-xs text-muted-foreground">
                {tx("Use selfie/photo as my profile photo", "সেলফি/ছবিটি প্রোফাইল ছবি হিসেবে ব্যবহার করুন")}
              </span>
              <Switch checked={useAsProfile} onCheckedChange={setUseAsProfile} aria-label={tx("Use as profile photo", "প্রোফাইল ছবি হিসেবে ব্যবহার করুন")} />
            </div>
          )}
          {supports_expiry && (
            <ExpiryDateRow
              docType={doc_type}
              value={expiryValue}
              onChange={(next) => setExpiryDates((prev) => ({ ...prev, [doc_type]: next }))}
            />
          )}
          {doc?.status === "rejected" && doc.review_note && (
            <p className="text-xs text-red-200">
              {tx("Reason:", "কারণ:")} {doc.review_note}
            </p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="min-w-0 truncate text-xs text-muted-foreground">
              {doc ? `${doc.original_name} · ${riderDateTime(doc.uploaded_at, lang)}` : tx("Not uploaded", "আপলোড হয়নি")}
            </span>
            <div className="flex shrink-0 gap-1.5">
              {doc && (
                <Button size="sm" variant="ghost" onClick={() => void openDocument(doc)} aria-label={`${tx("View", "দেখুন")} ${displayLabel}`}>
                  <Eye />
                </Button>
              )}
              {isPhoto && (
                <Button size="sm" variant="default" onClick={() => setSelfieOpen(true)}>
                  <Camera /> {tx("Take Selfie", "সেলফি তুলুন")}
                </Button>
              )}
              <UploadButton
                docType={doc_type}
                replacing={!!doc || isPhoto}
                label={doc?.status === "approved" ? tx("Renew", "নবায়ন") : undefined}
                useAsProfilePhoto={isPhoto && useAsProfile}
                expiresAt={supports_expiry ? expiryValue : undefined}
                onUploaded={refreshAll}
              />
            </div>
          </div>
        </div>
      );
    });
  }

  return (
    <div className="space-y-3">
      {error && (
        <Alert variant="destructive" className="flex items-center justify-between gap-3">
          <AlertDescription className="min-w-0 break-words">
            {translateRiderError(error instanceof Error ? error.message : "Could not refresh documents", lang)}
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
      <ComplianceSummaryAlert overview={data} />
      <p className="text-xs text-muted-foreground">
        {tx(
          "Required & BRTA compliance documents (JPG, PNG, WebP or PDF, up to the size limit shown when you upload).",
          "প্রয়োজনীয় ও BRTA ডকুমেন্ট (JPG, PNG, WebP বা PDF)।",
        )}
      </p>
      {renderSlots(data.required)}

      {data.compliance && data.compliance.length > 0 && (
        <div className="space-y-2.5 pt-2">
          <div className="flex items-center justify-between gap-2 border-t pt-3">
            <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              {tx("Bangladesh & BRTA Compliance", "বাংলাদেশ ও BRTA কমপ্লায়েন্স")}
            </span>
            <span className="text-[11px] text-muted-foreground">
              {data.compliance.filter((c) => c.document !== null).length}/{data.compliance.length} {tx("uploaded", "আপলোড")}
            </span>
          </div>
          {renderSlots(data.compliance)}
        </div>
      )}
      <Suspense fallback={null}>
        {selfieOpen && (
          <SelfieCaptureDialog
            open={selfieOpen}
            onOpenChange={setSelfieOpen}
            onUploaded={refreshAll}
            useAsProfile={useAsProfile}
            onUseAsProfileChange={setUseAsProfile}
          />
        )}
      </Suspense>
    </div>
  );
}
