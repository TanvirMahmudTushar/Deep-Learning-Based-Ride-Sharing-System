"use client";

import { useRiderLang, type RiderLang } from "@/lib/rider-i18n";
import { cn } from "@/lib/utils";

const OPTIONS: { value: RiderLang; label: string }[] = [
  { value: "en", label: "EN" },
  { value: "bn", label: "বাংলা" },
];

export function RiderLanguageToggle({ className }: { className?: string }) {
  const { lang, setLang, tx } = useRiderLang();

  return (
    <div
      role="group"
      aria-label={tx("Language", "ভাষা")}
      className={cn(
        "inline-flex shrink-0 items-center rounded-full border bg-muted/60 p-0.5 text-[10px] font-semibold sm:text-[11px]",
        className,
      )}
    >
      {OPTIONS.map((opt) => {
        const active = lang === opt.value;
        return (
          <button
            key={opt.value}
            type="button"
            aria-pressed={active}
            onClick={() => setLang(opt.value)}
            className={cn(
              "rounded-full px-1.5 py-0.5 leading-none transition-colors sm:px-2 sm:py-1",
              opt.value === "bn" && "font-solaiman-lipi",
              active ? "bg-primary text-primary-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}
