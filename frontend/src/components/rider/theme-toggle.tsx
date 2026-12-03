"use client";

import { Moon, Sun } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useRiderLang } from "@/lib/rider-i18n";
import { useRiderTheme, type RiderTheme } from "@/lib/rider-theme";
import { cn } from "@/lib/utils";

const THEME_OPTIONS: { value: RiderTheme; en: string; bn: string }[] = [
  { value: "dark", en: "Dark", bn: "ডার্ক" },
  { value: "daylight", en: "Daylight", bn: "ডে-লাইট" },
];

export function RiderThemeToggle({
  variant = "compact",
  className,
}: {
  variant?: "compact" | "pill";
  className?: string;
}) {
  const { theme, isDaylight, setTheme, toggleTheme } = useRiderTheme();
  const { isBn, tx } = useRiderLang();

  if (variant === "pill") {
    return (
      <div
        role="group"
        aria-label={tx("Outdoor sunlight contrast mode", "রোদে উচ্চ-কনট্রাস্ট মোড")}
        className={cn(
          "inline-flex shrink-0 items-center rounded-full border bg-muted/60 p-0.5 text-[11px] font-semibold",
          className,
        )}
      >
        {THEME_OPTIONS.map((opt) => {
          const active = theme === opt.value;
          const Icon = opt.value === "daylight" ? Sun : Moon;
          return (
            <button
              key={opt.value}
              type="button"
              aria-pressed={active}
              onClick={() => setTheme(opt.value)}
              className={cn(
                "inline-flex items-center gap-1 rounded-full px-2.5 py-1 leading-none transition-colors",
                active ? "bg-primary text-primary-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Icon className="size-3" />
              {isBn ? opt.bn : opt.en}
            </button>
          );
        })}
      </div>
    );
  }

  const label = isDaylight
    ? tx("Switch to Dark mode", "ডার্ক মোডে যান")
    : tx("Switch to Daylight High-Contrast mode", "রোদে উচ্চ-কনট্রাস্ট ডে-লাইট মোড চালু করুন");

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant={isDaylight ? "outline" : "ghost"}
          size="icon"
          aria-pressed={isDaylight}
          aria-label={label}
          data-testid="rider-daylight-toggle"
          onClick={toggleTheme}
          className={cn(
            "size-7 shrink-0 rounded-full sm:size-8",
            isDaylight
              ? "border-amber-500/70 bg-amber-400/20 text-amber-800 hover:bg-amber-400/30"
              : "text-amber-300 hover:bg-muted",
            className,
          )}
        >
          {isDaylight ? <Sun className="size-4" /> : <Moon className="size-4" />}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
