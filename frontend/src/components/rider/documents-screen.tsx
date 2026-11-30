"use client";

import { useState } from "react";
import { ChevronLeft, FileCheck2 } from "lucide-react";
import { DocumentsPanel } from "@/components/rider/documents-panel";
import { Button } from "@/components/ui/button";
import { useRiderLang } from "@/lib/rider-i18n";
import { cn } from "@/lib/utils";

export function DocumentsScreen({ onBack }: { onBack: () => void }) {
  const [closing, setClosing] = useState(false);
  const { tx } = useRiderLang();

  function close() {
    setClosing(true);
    setTimeout(onBack, 220);
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={tx("Documents and verification", "ডকুমেন্টস ও যাচাই")}
      className={cn(
        "fixed inset-0 z-[3010] flex flex-col overflow-hidden bg-background",
        closing ? "subpage-wipe-out" : "subpage-wipe-in",
      )}
    >
      <header className="flex h-14 shrink-0 items-center gap-2 border-b px-2">
        <Button variant="ghost" size="icon" onClick={close} aria-label={tx("Back", "পেছনে")}>
          <ChevronLeft />
        </Button>
        <h1 className="text-base font-semibold">{tx("Documents", "ডকুমেন্টস")}</h1>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden p-4">
        <div className="mx-auto w-full max-w-lg space-y-4">
          <div className="space-y-1">
            <h2 className="flex items-center gap-2 text-sm font-semibold">
              <FileCheck2 className="size-4 text-muted-foreground" /> {tx("Documents (optional)", "ডকুমেন্টস (ঐচ্ছিক)")}
            </h2>
            <p className="text-xs text-muted-foreground">
              {tx(
                "Documents are optional. If you add your licence, insurance, registration or a photo, an admin may review them.",
                "ডকুমেন্ট আপলোড ঐচ্ছিক। লাইসেন্স, বীমা, রেজিস্ট্রেশন বা ছবি যোগ করলে অ্যাডমিন তা পর্যালোচনা করতে পারবেন।",
              )}
            </p>
          </div>
          <DocumentsPanel />
        </div>
      </div>
    </div>
  );
}

