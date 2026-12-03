"use client";

import { useState } from "react";
import useSWR from "swr";
import { motion } from "framer-motion";
import { CheckCircle2, Clock, RefreshCw, ShieldAlert, ShieldCheck, Unlock } from "lucide-react";
import { toast } from "sonner";
import { ComplianceSummaryAlert } from "@/components/rider/documents-panel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SPRING_BOUNCY, SPRING_UI } from "@/components/ui/motion";
import { fetcher } from "@/lib/api";
import { riderVehicleLabel, translateRiderError, useRiderLang } from "@/lib/rider-i18n";
import { cn } from "@/lib/utils";
import type { DocumentsOverview, RiderMe } from "@/lib/types";

export function VerificationStatusCard({
  me,
  onRefresh,
  onEnterApp,
  onEditStep,
}: {
  me: RiderMe;
  onRefresh: () => Promise<RiderMe | undefined | void>;
  onEnterApp: () => void;
  onEditStep: (step: "vehicle" | "documents") => void;
}) {
  const { data: docs, mutate: refreshDocs } = useSWR<DocumentsOverview>("/api/rider/documents", fetcher);
  const [checking, setChecking] = useState(false);
  const { lang, tx } = useRiderLang();

  const hasPhone = Boolean(me.phone?.trim());
  const hasVehicle = !!me.vehicle && !!me.license_no;
  const uploadedCount = docs ? docs.required.filter((d) => d.document !== null).length : 0;
  const totalDocs = docs ? docs.required.length : 4;
  const allUploaded = docs ? uploadedCount === totalDocs : false;
  const verified = me.status === "verified";
  const suspended = me.status === "suspended";

  const steps = [
    {
      label: tx("Account & Phone OTP", "অ্যাকাউন্ট ও ফোন OTP"),
      done: hasPhone,
      detail: hasPhone ? `${me.phone} · ${tx("Verified", "যাচাইকৃত")}` : tx("Phone required", "ফোন নম্বর প্রয়োজন"),
    },
    {
      label: tx("Vehicle Details", "গাড়ির তথ্য"),
      done: hasVehicle,
      detail: me.vehicle ? `${riderVehicleLabel(me.vehicle.vehicle_type, lang)} · ${me.vehicle.plate_no}` : tx("Pending", "অপেক্ষমাণ"),
    },
    {
      label: tx("Documents (Optional)", "ডকুমেন্টস (ঐচ্ছিক)"),
      done: allUploaded,
      detail: docs ? `${uploadedCount}/${totalDocs} ${tx("uploaded", "আপলোড")}` : tx("Checking…", "যাচাই হচ্ছে…"),
    },
    {
      label: tx("Admin Verification", "অ্যাডমিন যাচাই"),
      done: verified,
      detail: verified ? tx("Verified", "যাচাইকৃত") : suspended ? tx("Suspended", "স্থগিত") : tx("In review", "পর্যালোচনাধীন"),
    },
  ];

  async function handleRefresh() {
    setChecking(true);
    try {
      const [freshMe] = await Promise.all([onRefresh(), refreshDocs()]);
      const nextStatus = freshMe?.status ?? me.status;
      if (nextStatus === "verified") {
        toast.success(tx("Your account is verified!", "আপনার অ্যাকাউন্ট যাচাই হয়েছে!"));
      } else if (nextStatus === "suspended") {
        toast.error(tx("Your account is currently suspended.", "আপনার অ্যাকাউন্ট বর্তমানে স্থগিত রয়েছে।"));
      } else {
        toast.success(tx("Status refreshed", "অবস্থা হালনাগাদ হয়েছে"));
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to refresh verification status";
      toast.error(translateRiderError(msg, lang));
    } finally {
      setChecking(false);
    }
  }

  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.97 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={SPRING_UI}
      className="space-y-5"
    >
      <div
        className={cn(
          "flex items-start gap-3.5 rounded-2xl border p-4",
          verified
            ? "border-emerald-400/35 bg-emerald-500/10"
            : suspended
              ? "border-red-400/40 bg-red-500/10"
              : "border-amber-400/35 bg-amber-500/10",
        )}
      >
        <motion.span
          initial={{ scale: 0.7 }}
          animate={{ scale: 1 }}
          transition={SPRING_BOUNCY}
          className={cn(
            "grid size-11 shrink-0 place-items-center rounded-full",
            verified ? "bg-emerald-500/20 text-emerald-300" : suspended ? "bg-red-500/20 text-red-300" : "bg-amber-500/20 text-amber-300",
          )}
        >
          {verified ? <ShieldCheck className="size-6" /> : suspended ? <ShieldAlert className="size-6" /> : <Clock className="size-6" />}
        </motion.span>
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-base font-semibold">
              {verified
                ? tx("Background verification complete", "ব্যাকগ্রাউন্ড যাচাই সম্পন্ন")
                : suspended
                  ? tx("Account suspended", "অ্যাকাউন্ট স্থগিত")
                  : tx("Verification in progress", "যাচাই প্রক্রিয়াধীন")}
            </h3>
            <Badge variant="outline" className="capitalize">
              {verified ? tx("verified", "যাচাইকৃত") : suspended ? tx("suspended", "স্থগিত") : tx("pending", "অপেক্ষমাণ")}
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            {verified
              ? tx(
                  "Your account is verified. You can now unlock the rider app and start accepting trips.",
                  "আপনার অ্যাকাউন্ট যাচাই হয়েছে। এখন রাইডার অ্যাপ ব্যবহার করে ট্রিপ নিতে পারবেন।",
                )
              : suspended
                ? tx("Your account has been suspended. Please contact support.", "আপনার অ্যাকাউন্ট স্থগিত করা হয়েছে। সাপোর্টে যোগাযোগ করুন।")
                : tx(
                    "Until an admin verifies your account, the rider app remains locked.",
                    "অ্যাডমিন আপনার অ্যাকাউন্ট যাচাই না করা পর্যন্ত রাইডার অ্যাপ লক থাকবে।",
                  )}
          </p>
        </div>
      </div>

      {docs && <ComplianceSummaryAlert overview={docs} />}

      <div className="space-y-2.5">
        {steps.map((s, idx) => (
          <motion.div
            key={idx}
            layout
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ ...SPRING_UI, delay: idx * 0.05 }}
            className="flex items-center justify-between gap-3 rounded-xl border bg-card/60 px-3.5 py-2.5"
          >
            <div className="flex min-w-0 items-center gap-2.5">
              {s.done ? (
                <CheckCircle2 className="size-4 shrink-0 text-emerald-400" />
              ) : (
                <Clock className="size-4 shrink-0 text-amber-400" />
              )}
              <span className="truncate text-sm font-medium">{s.label}</span>
            </div>
            <span className="max-w-[48%] shrink-0 truncate text-right text-xs text-muted-foreground">{s.detail}</span>
          </motion.div>
        ))}
      </div>

      {!verified && (
        <div className="grid grid-cols-2 gap-2.5">
          <Button type="button" variant="outline" onClick={() => onEditStep("vehicle")}>
            {tx("Edit Vehicle", "গাড়ি পরিবর্তন")}
          </Button>
          <Button type="button" variant="outline" onClick={() => onEditStep("documents")}>
            {tx("Manage Docs", "ডকুমেন্টস")}
          </Button>
        </div>
      )}

      {verified ? (
        <Button type="button" size="lg" className="h-11 w-full bg-emerald-500 text-emerald-950 hover:bg-emerald-400" onClick={onEnterApp}>
          <Unlock /> {tx("Open Rider App", "রাইডার অ্যাপ খুলুন")}
        </Button>
      ) : (
        <Button type="button" size="lg" className="h-11 w-full" disabled={checking} onClick={() => void handleRefresh()}>
          <RefreshCw className={cn(checking && "animate-spin")} />
          {checking ? tx("Checking…", "যাচাই হচ্ছে…") : tx("Refresh Verification Status", "যাচাইয়ের অবস্থা দেখুন")}
        </Button>
      )}
    </motion.div>
  );
}

