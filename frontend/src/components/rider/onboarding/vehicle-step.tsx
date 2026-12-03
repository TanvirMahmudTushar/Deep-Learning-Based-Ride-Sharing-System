"use client";

import { useState, type FormEvent } from "react";
import { motion } from "framer-motion";
import { ArrowRight, CheckCircle2, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { VehicleIcon } from "@/components/ride-bits";
import { PlateNumberInput } from "@/components/rider/plate-number-input";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SPRING_UI } from "@/components/ui/motion";
import { api } from "@/lib/api";
import { isValidDrivingLicense, normalizeDrivingLicense } from "@/lib/brta";
import { VEHICLE_COLOR } from "@/lib/format";
import { riderVehicleLabel, translateRiderError, useRiderLang } from "@/lib/rider-i18n";
import { cn } from "@/lib/utils";
import type { RiderMe, VehicleType } from "@/lib/types";

const VEHICLES: { type: VehicleType; hint: string; bnHint: string }[] = [
  { type: "bike", hint: "Fast solo rides", bnHint: "দ্রুত একক রাইড" },
  { type: "cng", hint: "3-wheeler city", bnHint: "তিন চাকার গাড়ি" },
  { type: "car", hint: "AC / 4-seater", bnHint: "এসি / ৪ আসন" },
];

export function VehicleStep({ me, onSaved }: { me: RiderMe; onSaved: (updated: RiderMe) => void }) {
  const { lang, isBn, tx } = useRiderLang();
  const [vehicleType, setVehicleType] = useState<VehicleType>(me.vehicle?.vehicle_type ?? "bike");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(ev: FormEvent<HTMLFormElement>) {
    ev.preventDefault();
    const form = new FormData(ev.currentTarget);
    const field = (k: string) => String(form.get(k) ?? "").trim();
    const rawLicense = field("license_no");
    if (!isValidDrivingLicense(rawLicense)) {
      setError(
        tx(
          "Enter a valid BRTA Driving Licence number (e.g. DK-0451278C00012 or DK-0451278).",
          "সঠিক BRTA ড্রাইভিং লাইসেন্স নম্বর দিন (যেমন DK-0451278C00012 বা DK-0451278)।",
        ),
      );
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const updated = await api<RiderMe>("/api/rider/onboarding/vehicle", {
        json: {
          vehicle_type: vehicleType,
          model: field("model"),
          plate_no: field("plate_no"),
          color: field("color"),
          registration_no: field("registration_no"),
          license_no: normalizeDrivingLicense(rawLicense),
        },
      });
      toast.success(tx("Vehicle details saved", "গাড়ির তথ্য সংরক্ষণ করা হয়েছে"));
      onSaved(updated);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not save vehicle details";
      setError(translateRiderError(msg, lang));
    } finally {
      setBusy(false);
    }
  }

  return (
    <motion.form
      initial={{ opacity: 0, x: -16 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: 16 }}
      transition={SPRING_UI}
      onSubmit={onSubmit}
      className="space-y-5"
    >
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <div className="space-y-2.5">
        <Label>{tx("Select vehicle type", "গাড়ির ধরন নির্বাচন করুন")}</Label>
        <div className="grid grid-cols-3 gap-2.5">
          {VEHICLES.map(({ type, hint, bnHint }) => {
            const active = vehicleType === type;
            return (
              <motion.button
                key={type}
                type="button"
                whileHover={{ y: -2 }}
                whileTap={{ scale: 0.97 }}
                transition={SPRING_UI}
                onClick={() => setVehicleType(type)}
                className={cn(
                  "relative flex flex-col items-center gap-1.5 rounded-2xl border p-3.5 text-center transition-colors",
                  active ? "border-primary bg-primary/10 text-foreground shadow-sm" : "border-border bg-card/60 text-muted-foreground hover:text-foreground",
                )}
              >
                {active && (
                  <motion.span
                    layoutId="onboarding-vehicle-active"
                    transition={SPRING_UI}
                    className="absolute inset-0 rounded-2xl border-2 border-primary/80"
                  />
                )}
                <span className="relative z-10 grid size-10 place-items-center rounded-full bg-muted">
                  <VehicleIcon type={type} className="size-5" style={{ color: VEHICLE_COLOR[type] }} />
                </span>
                <span className="relative z-10 text-sm font-semibold">{riderVehicleLabel(type, lang)}</span>
                <span className="relative z-10 text-[11px] text-muted-foreground">{isBn ? bnHint : hint}</span>
                {active && <CheckCircle2 className="absolute top-2 right-2 z-10 size-3.5 text-primary" />}
              </motion.button>
            );
          })}
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="model">{tx("Vehicle model", "গাড়ির মডেল")}</Label>
          <Input id="model" name="model" required minLength={2} defaultValue={me.vehicle?.model ?? ""} placeholder="Yamaha FZ-S" />
        </div>
        <div className="space-y-2">
          <Label htmlFor="color">{tx("Vehicle color", "গাড়ির রঙ")}</Label>
          <Input id="color" name="color" required minLength={2} defaultValue={me.vehicle?.color ?? ""} placeholder={tx("Matte Black", "ম্যাট ব্ল্যাক")} />
        </div>
      </div>

      <div className="space-y-2">
        <Label>{tx("License Plate Number", "লাইসেন্স প্লেট নম্বর")}</Label>
        <PlateNumberInput
          value={me.vehicle?.plate_no ?? ""}
          vehicleType={vehicleType}
          name="plate_no"
        />
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="registration_no">{tx("Registration number", "রেজিস্ট্রেশন নম্বর")}</Label>
          <Input
            id="registration_no"
            name="registration_no"
            required
            minLength={3}
            defaultValue={me.vehicle?.registration_no ?? ""}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="license_no">{tx("Driving licence number", "ড্রাইভিং লাইসেন্স নম্বর")}</Label>
          <Input
            id="license_no"
            name="license_no"
            required
            minLength={7}
            defaultValue={me.license_no ?? ""}
            placeholder="DK-0451278C00012"
          />
          <p className="text-[11px] text-muted-foreground">
            {tx("BRTA Smart Card format: e.g. DK-0451278C00012 or DK-0451278", "BRTA স্মার্ট কার্ড ফরম্যাট: যেমন DK-0451278C00012 বা DK-0451278")}
          </p>
        </div>
      </div>

      <Button type="submit" size="lg" className="h-11 w-full" disabled={busy}>
        {busy ? <Loader2 className="animate-spin" /> : null}
        {tx("Save & Continue to Documents", "সংরক্ষণ করুন ও ডকুমেন্টে যান")}
        <ArrowRight />
      </Button>
    </motion.form>
  );
}

