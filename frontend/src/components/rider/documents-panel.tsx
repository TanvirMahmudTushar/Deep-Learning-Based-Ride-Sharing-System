"use client";

import { Suspense, lazy, useRef, useState } from "react";
import useSWR, { useSWRConfig } from "swr";
import { toast } from "sonner";
import { Camera, CheckCircle2, Clock, Eye, FileUp, Loader2, RefreshCw, XCircle } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { api, fetcher } from "@/lib/api";
import { riderDateTime, riderDocHint, riderDocLabel, riderDocStatusLabel, translateRiderError, useRiderLang } from "@/lib/rider-i18n";
import { fetchFileUrl, useServerHealth } from "@/lib/server";
import { cn } from "@/lib/utils";
import type { DocumentType, DocumentsOverview, RiderDocument } from "@/lib/types";

const SelfieCaptureDialog = lazy(() =>
  import("@/components/rider/selfie-capture-dialog").then((m) => ({ default: m.SelfieCaptureDialog })),
);

export const STATUS: Record<RiderDocument["status"], { label: string; icon: typeof Clock; className: string }> = {
  pending: { label: "In review", icon: Clock, className: "border-amber-400/30 bg-amber-400/10 text-amber-200" },
  approved: { label: "Approved", icon: CheckCircle2, className: "border-emerald-400/30 bg-emerald-400/10 text-emerald-200" },
  rejected: { label: "Rejected", icon: XCircle, className: "border-red-400/30 bg-red-400/10 text-red-200" },
};

export const HINT: Record<DocumentType, string> = {
  license: "Both sides readable, not expired",
  insurance: "Valid vehicle insurance policy certificate",
  registration: "Vehicle registration certificate (blue book / smart card)",
  photo: "A clear photo or selfie of your face, no sunglasses",
  vehicle_photo: "The whole vehicle with the number plate readable",
};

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
}: {
  docType: DocumentType;
  replacing: boolean;
  label?: string;
  onUploaded: () => void;
  endpoint?: string;
  useAsProfilePhoto?: boolean;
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
      <p className="text-xs text-muted-foreground">
        {tx(
          "Optional for demo: licence, insurance, registration & face selfie (JPG, PNG, WebP or PDF, up to the size limit shown when you upload).",
          "ডেমোর জন্য ঐচ্ছিক: লাইসেন্স, বীমা, রেজিস্ট্রেশন ও মুখের সেলফি (JPG, PNG, WebP বা PDF)।",
        )}
      </p>
      {data.required.map(({ doc_type, label, document: doc }) => {
        const st = doc ? STATUS[doc.status] : null;
        const isPhoto = doc_type === "photo";
        const displayLabel = riderDocLabel(doc_type, label, lang);
        return (
          <div key={doc_type} className={cn("space-y-2 rounded-xl border p-3", doc?.status === "rejected" && "border-red-400/40")}>
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="text-sm font-medium">{displayLabel}</div>
                <div className="text-xs text-muted-foreground">{riderDocHint(doc_type, lang, HINT[doc_type])}</div>
              </div>
              {st ? (
                <Badge variant="outline" className={cn("shrink-0 whitespace-nowrap", st.className)}>
                  <st.icon className="size-3" /> {riderDocStatusLabel(doc!.status, lang)}
                </Badge>
              ) : (
                <Badge variant="outline" className="shrink-0 whitespace-nowrap text-muted-foreground">
                  {tx("Not added", "যোগ করা হয়নি")}
                </Badge>
              )}
            </div>
            {isPhoto && (
              <div className="flex items-center justify-between gap-2 rounded-xl border bg-background/60 px-3 py-2">
                <span className="text-xs text-muted-foreground">
                  {tx("Use selfie/photo as my profile photo", "সেলফি/ছবিটি প্রোফাইল ছবি হিসেবে ব্যবহার করুন")}
                </span>
                <Switch checked={useAsProfile} onCheckedChange={setUseAsProfile} aria-label={tx("Use as profile photo", "প্রোফাইল ছবি হিসেবে ব্যবহার করুন")} />
              </div>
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
                  onUploaded={refreshAll}
                />
              </div>
            </div>
          </div>
        );
      })}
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
