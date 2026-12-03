"use client";

import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { ChevronLeft, IdCard, KeyRound, Loader2, Mail, Phone, Save } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api } from "@/lib/api";
import { isValidBdPhone, normalizeBdPhone } from "@/lib/brta";
import { translateRiderError, useRiderLang } from "@/lib/rider-i18n";
import { updateSessionProfile, useSession } from "@/lib/session";
import { cn } from "@/lib/utils";
import type { RiderMe } from "@/lib/types";

export function EditPersonalDetailsScreen({
  me,
  onBack,
  onSaved,
}: {
  me: RiderMe;
  onBack: () => void;
  onSaved: () => Promise<void> | void;
}) {
  const session = useSession();
  const { lang, tx } = useRiderLang();
  const [closing, setClosing] = useState(false);
  const [email, setEmail] = useState(me.email);
  const [phone, setPhone] = useState(me.phone);
  const [currentPassword, setCurrentPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const emailChanged = email.trim().toLowerCase() !== me.email.toLowerCase();

  function close() {
    setClosing(true);
    setTimeout(onBack, 220);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!isValidBdPhone(phone)) {
      const msg = tx(
        "Enter a valid Bangladesh mobile number (+88013–019, e.g. +8801712345678)",
        "সঠিক বাংলাদেশি মোবাইল নম্বর দিন (+88013–019, যেমন +8801712345678)",
      );
      setError(msg);
      toast.error(msg);
      return;
    }
    if (emailChanged && !currentPassword) {
      const msg = tx("Current password is required to change your email", "ইমেইল পরিবর্তনের জন্য বর্তমান পাসওয়ার্ড প্রয়োজন");
      setError(msg);
      toast.error(msg);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const updated = await api<RiderMe>("/api/rider/contact", {
        method: "PATCH",
        json: {
          email: email.trim().toLowerCase(),
          phone: normalizeBdPhone(phone),
          ...(emailChanged ? { current_password: currentPassword } : {}),
        },
      });
      if (session.status === "authenticated") {
        updateSessionProfile({
          ...session.profile,
          full_name: updated.full_name,
          email: updated.email,
          phone: updated.phone,
          avatar_url: updated.avatar_url ?? session.profile.avatar_url,
        });
      }
      toast.success(tx("Personal details updated", "ব্যক্তিগত তথ্য হালনাগাদ হয়েছে"));
      await onSaved();
      close();
    } catch (err) {
      const raw = err instanceof Error ? err.message : "Failed to update personal details";
      const msg = translateRiderError(raw, lang);
      setError(msg);
      toast.error(msg);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={tx("Edit personal details", "ব্যক্তিগত তথ্য সম্পাদনা")}
      className={cn(
        "fixed inset-0 z-[3010] flex flex-col overflow-hidden bg-background",
        closing ? "subpage-wipe-out" : "subpage-wipe-in",
      )}
    >
      <header className="flex h-14 shrink-0 items-center gap-2 border-b px-2">
        <Button variant="ghost" size="icon" onClick={close} aria-label={tx("Back", "পেছনে")}>
          <ChevronLeft />
        </Button>
        <h1 className="text-base font-semibold">{tx("Edit Personal Details", "ব্যক্তিগত তথ্য সম্পাদনা")}</h1>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden p-4 pb-8">
        <form onSubmit={handleSubmit} className="mx-auto w-full max-w-lg space-y-6">
          {error && (
            <Alert variant="destructive">
              <AlertDescription className="break-words">{error}</AlertDescription>
            </Alert>
          )}
          <div className="space-y-4 rounded-xl border p-4">
            {/* Non-editable License */}
            <div className="space-y-1.5">
              <Label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <IdCard className="size-3.5" />{" "}
                {tx("Driving Licence Number (Cannot be changed)", "ড্রাইভিং লাইসেন্স নম্বর (পরিবর্তনযোগ্য নয়)")}
              </Label>
              <Input value={me.license_no} disabled className="cursor-not-allowed bg-muted/60 opacity-80" />
              <p className="text-xs text-muted-foreground">
                {tx(
                  "Your licence is verified with official records and cannot be modified. Contact support if details changed.",
                  "আপনার লাইসেন্স সরকারি নথির সাথে যাচাইকৃত এবং পরিবর্তনযোগ্য নয়। তথ্য বদলালে সাপোর্টে যোগাযোগ করুন।",
                )}
              </p>
            </div>

            {/* Non-editable Full Name */}
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">
                {tx("Full Name (From verified ID)", "পূর্ণ নাম (যাচাইকৃত আইডি অনুযায়ী)")}
              </Label>
              <Input value={me.full_name} disabled className="cursor-not-allowed bg-muted/60 opacity-80" />
            </div>

            {/* Editable Phone */}
            <div className="space-y-1.5">
              <Label htmlFor="rider-phone" className="flex items-center gap-1.5">
                <Phone className="size-3.5 text-muted-foreground" /> {tx("Phone Number", "ফোন নম্বর")}
              </Label>
              <Input
                id="rider-phone"
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+8801712345678"
                required
              />
              <p className="text-[11px] text-muted-foreground">
                {tx("Bangladesh mobile (+88013–019 or 01XXXXXXXXX)", "বাংলাদেশি মোবাইল (+88013–019 বা 01XXXXXXXXX)")}
              </p>
            </div>

            {/* Editable Email */}
            <div className="space-y-1.5">
              <Label htmlFor="rider-email" className="flex items-center gap-1.5">
                <Mail className="size-3.5 text-muted-foreground" /> {tx("Email Address", "ইমেইল ঠিকানা")}
              </Label>
              <Input
                id="rider-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="rider@example.com"
                required
              />
            </div>

            {/* Current Password - only if email changed */}
            {emailChanged && (
              <div className="space-y-1.5 rounded-lg border border-amber-400/30 bg-amber-400/5 p-3">
                <Label htmlFor="current-pw" className="flex items-center gap-1.5 text-amber-200">
                  <KeyRound className="size-3.5" /> {tx("Confirm Current Password", "বর্তমান পাসওয়ার্ড নিশ্চিত করুন")}
                </Label>
                <Input
                  id="current-pw"
                  type="password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  placeholder={tx("Enter current password to change email", "ইমেইল বদলাতে বর্তমান পাসওয়ার্ড দিন")}
                  required
                />
                <p className="text-xs text-muted-foreground">
                  {tx(
                    "Since your email is used for sign-in, verifying your password is required.",
                    "সাইন-ইনের জন্য ইমেইল ব্যবহৃত হওয়ায় পাসওয়ার্ড যাচাই প্রয়োজন।",
                  )}
                </p>
              </div>
            )}
          </div>

          <Button type="submit" disabled={saving} className="w-full">
            {saving ? <Loader2 className="animate-spin" /> : <Save className="size-4" />} {tx("Save Changes", "পরিবর্তন সংরক্ষণ করুন")}
          </Button>
        </form>
      </div>
    </div>
  );
}

