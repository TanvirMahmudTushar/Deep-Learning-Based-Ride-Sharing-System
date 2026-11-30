"use client";

import { Suspense, lazy, useState } from "react";
import useSWR, { useSWRConfig } from "swr";
import { motion } from "framer-motion";
import { ArrowRight, Camera, Eye, Loader2 } from "lucide-react";
import { HINT, STATUS, UploadButton, openDocument } from "@/components/rider/documents-panel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SPRING_UI } from "@/components/ui/motion";
import { Switch } from "@/components/ui/switch";
import { fetcher } from "@/lib/api";
import { riderDateTime, riderDocHint, riderDocLabel, riderDocStatusLabel, useRiderLang } from "@/lib/rider-i18n";
import { cn } from "@/lib/utils";
import type { DocumentsOverview } from "@/lib/types";

const SelfieCaptureDialog = lazy(() =>
  import("@/components/rider/selfie-capture-dialog").then((m) => ({ default: m.SelfieCaptureDialog })),
);

export function DocumentsStep({ onNext }: { onNext: () => void }) {
  const { data, mutate } = useSWR<DocumentsOverview>("/api/rider/documents", fetcher);
  const { mutate: globalMutate } = useSWRConfig();
  const [selfieOpen, setSelfieOpen] = useState(false);
  const [useAsProfile, setUseAsProfile] = useState(true);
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

  return (
    <motion.div
      initial={{ opacity: 0, x: 16 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: -16 }}
      transition={SPRING_UI}
      className="space-y-4"
    >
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

      <div className="space-y-3">
        {data.required.map(({ doc_type, label, document: doc }, idx) => {
          const st = doc ? STATUS[doc.status] : null;
          const isPhoto = doc_type === "photo";
          const displayLabel = riderDocLabel(doc_type, label, lang);
          return (
            <motion.div
              key={doc_type}
              layout
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ ...SPRING_UI, delay: idx * 0.04 }}
              className={cn(
                "space-y-2.5 rounded-2xl border p-3.5 transition-colors",
                doc?.status === "rejected" && "border-red-400/40 bg-red-500/5",
                doc?.status === "approved" && "border-emerald-400/30 bg-emerald-500/5",
                isPhoto && !doc && "border-primary/40 bg-primary/5",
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
                  </div>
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

              {isPhoto && doc?.status !== "approved" && (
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
                      onUploaded={refreshAll}
                    />
                  )}
                </div>
              </div>
            </motion.div>
          );
        })}
      </div>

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
