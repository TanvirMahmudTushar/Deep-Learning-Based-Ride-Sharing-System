"use client";

import { Suspense, lazy, useState } from "react";
import useSWR, { useSWRConfig } from "swr";
import { motion } from "framer-motion";
import { ArrowRight, Camera, Eye, Loader2 } from "lucide-react";
import { ComplianceSummaryAlert, DocExpiryBadge, ExpiryDateRow, HINT, STATUS, UploadButton, openDocument } from "@/components/rider/documents-panel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SPRING_UI } from "@/components/ui/motion";
import { Switch } from "@/components/ui/switch";
import { fetcher } from "@/lib/api";
import { riderDateTime, riderDocHint, riderDocLabel, riderDocStatusLabel, useRiderLang } from "@/lib/rider-i18n";
import { cn } from "@/lib/utils";
import type { DocumentOverviewSlot, DocumentType, DocumentsOverview } from "@/lib/types";

const SelfieCaptureDialog = lazy(() =>
  import("@/components/rider/selfie-capture-dialog").then((m) => ({ default: m.SelfieCaptureDialog })),
);

export function DocumentsStep({ onNext }: { onNext: () => void }) {
  const { data, mutate } = useSWR<DocumentsOverview>("/api/rider/documents", fetcher);
  const { mutate: globalMutate } = useSWRConfig();
  const [selfieOpen, setSelfieOpen] = useState(false);
  const [useAsProfile, setUseAsProfile] = useState(true);
  const [expiryDates, setExpiryDates] = useState<Partial<Record<DocumentType, string>>>({});
  const { lang, tx } = useRiderLang();

  if (!data) {
    return (
      <div className="flex justify-center py-10">
        <Loader2 className="size-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  const uploadedCount = data.required.filter((r) => r.document !== null).length;

  function refreshAll() {
    void mutate();
    void globalMutate("/api/rider/me");
  }

  function renderSlotCards(slots: DocumentOverviewSlot[], startIdx = 0) {
    return slots.map((slot, idx) => {
      const { doc_type, label, supports_expiry, applicable = true, applicable_note, document: doc } = slot;
      const st = doc ? STATUS[doc.status] : null;
      const isPhoto = doc_type === "photo";
      const displayLabel = riderDocLabel(doc_type, label, lang);
      const expiryValue = expiryDates[doc_type] ?? (doc?.expires_at ? doc.expires_at.slice(0, 10) : "");
      return (
        <motion.div
          key={doc_type}
          layout
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ ...SPRING_UI, delay: (startIdx + idx) * 0.04 }}
          className={cn(
            "space-y-2.5 rounded-2xl border p-3.5 transition-colors",
            doc?.status === "rejected" && "border-red-400/40 bg-red-500/5",
            doc?.status === "approved" && "border-emerald-400/30 bg-emerald-500/5",
            isPhoto && !doc && "border-primary/40 bg-primary/5",
            !applicable && "opacity-80",
          )}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5 text-sm font-semibold">
                <span>{displayLabel}</span>
                {isPhoto && (
                  <Badge variant="outline" className="border-primary/40 bg-primary/10 px-1.5 py-0 text-[10px] text-primary">
                    {tx("Becomes your profile photo", "প্রোফাইল ছবি হিসেবে ব্যবহৃত হবে")}
                  </Badge>
                )}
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

          {isPhoto && doc?.status !== "approved" && (
            <div className="flex items-center justify-between gap-2 rounded-xl border bg-background/60 px-3 py-2">
              <span className="text-xs text-muted-foreground">
                {tx("Use selfie/photo as my profile photo", "সেলফি/ছবিটি প্রোফাইল ছবি হিসেবে ব্যবহার করুন")}
              </span>
              <Switch checked={useAsProfile} onCheckedChange={setUseAsProfile} aria-label={tx("Use as profile photo", "প্রোফাইল ছবি হিসেবে ব্যবহার করুন")} />
            </div>
          )}

          {supports_expiry && doc?.status !== "approved" && (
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

          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            <span className="min-w-0 truncate text-xs text-muted-foreground">
              {doc ? `${doc.original_name} · ${riderDateTime(doc.uploaded_at, lang)}` : "JPG, PNG, WebP / PDF"}
            </span>
            <div className="flex shrink-0 gap-1.5">
              {doc && (
                <Button size="sm" variant="ghost" onClick={() => void openDocument(doc)} aria-label={`${tx("View", "দেখুন")} ${displayLabel}`}>
                  <Eye />
                </Button>
              )}
              {isPhoto && doc?.status !== "approved" && (
                <Button size="sm" variant="default" onClick={() => setSelfieOpen(true)}>
                  <Camera /> {tx("Take Selfie", "সেলফি তুলুন")}
                </Button>
              )}
              {doc?.status !== "approved" && (
                <UploadButton
                  docType={doc_type}
                  replacing={!!doc || isPhoto}
                  useAsProfilePhoto={isPhoto && useAsProfile}
                  expiresAt={supports_expiry ? expiryValue : undefined}
                  onUploaded={refreshAll}
                />
              )}
            </div>
          </div>
        </motion.div>
      );
    });
  }

  return (
    <motion.div
      initial={{ opacity: 0, x: 16 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: -16 }}
      transition={SPRING_UI}
      className="space-y-4"
    >
      <ComplianceSummaryAlert overview={data} />
      <div className="flex items-center justify-between gap-2 rounded-xl border bg-muted/30 px-3.5 py-2.5 text-xs">
        <span className="min-w-0 text-muted-foreground">
          {tx(
            "Optional for demo: licence, insurance, registration & face selfie",
            "ডেমোর জন্য ঐচ্ছিক: লাইসেন্স, বীমা, রেজিস্ট্রেশন ও মুখের সেলফি",
          )}
        </span>
        <span className="shrink-0 font-semibold">
          {uploadedCount}/{data.required.length} {tx("uploaded", "আপলোড হয়েছে")}
        </span>
      </div>

      <div className="space-y-3">{renderSlotCards(data.required)}</div>

      {data.compliance && data.compliance.length > 0 && (
        <div className="space-y-3 pt-2">
          <div className="flex items-center justify-between gap-2 border-t pt-3">
            <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              {tx("Bangladesh & BRTA Compliance (Optional)", "বাংলাদেশ ও BRTA কমপ্লায়েন্স (ঐচ্ছিক)")}
            </span>
            <span className="text-xs text-muted-foreground">
              {data.compliance.filter((c) => c.document !== null).length}/{data.compliance.length} {tx("uploaded", "আপলোড")}
            </span>
          </div>
          <div className="space-y-3">{renderSlotCards(data.compliance, data.required.length)}</div>
        </div>
      )}

      <Button type="button" size="lg" className="h-11 w-full" onClick={onNext}>
        {tx("Check Verification Status", "যাচাইয়ের অবস্থা দেখুন")}
        <ArrowRight />
      </Button>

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
    </motion.div>
  );
}
