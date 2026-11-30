"use client";

import { useState } from "react";
import useSWR from "swr";
import { toast } from "sonner";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  Clock,
  Eye,
  FileUp,
  Loader2,
  Plus,
  XCircle,
} from "lucide-react";
import { VehicleIcon, VehicleTag } from "@/components/ride-bits";
import { openDocument } from "@/components/rider/documents-panel";
import { PlateNumberInput } from "@/components/rider/plate-number-input";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { api, fetcher } from "@/lib/api";
import { VEHICLE_COLOR } from "@/lib/format";
import { riderDateTime, riderDocLabel, riderVehicleLabel, translateRiderError, useRiderLang } from "@/lib/rider-i18n";
import { useServerHealth } from "@/lib/server";
import { cn } from "@/lib/utils";
import type { DocumentType, RiderMe, VehicleChange, VehicleType } from "@/lib/types";

const CHANGE_STATUS_BADGE = {
  pending: { label: "Pending Admin Approval", icon: Clock, className: "border-amber-400/30 bg-amber-400/10 text-amber-200" },
  approved: { label: "Approved", icon: CheckCircle2, className: "border-emerald-400/30 bg-emerald-400/10 text-emerald-200" },
  rejected: { label: "Rejected", icon: XCircle, className: "border-red-400/30 bg-red-400/10 text-red-200" },
};

function UploadDocButton({
  docType,
  replacing,
  onUploaded,
}: {
  docType: DocumentType;
  replacing: boolean;
  onUploaded: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const { data: health } = useServerHealth();
  const { lang, isBn, tx } = useRiderLang();

  async function handleFile(file: File) {
    const limit = (health?.max_upload_mb ?? 5) * 1024 * 1024;
    if (file.size > limit) {
      toast.error(isBn ? `ফাইল ${health?.max_upload_mb ?? 5} MB এর কম হতে হবে` : `File must be under ${health?.max_upload_mb ?? 5} MB`);
      return;
    }
    const form = new FormData();
    form.append("doc_type", docType);
    form.append("file", file);
    setBusy(true);
    try {
      await api("/api/rider/vehicle-change/documents", { method: "POST", body: form });
      toast.success(tx("Document uploaded successfully", "ডকুমেন্ট আপলোড সম্পন্ন হয়েছে"));
      onUploaded();
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Upload failed";
      toast.error(translateRiderError(msg, lang));
    } finally {
      setBusy(false);
    }
  }

  return (
    <label className="cursor-pointer">
      <input
        type="file"
        accept="image/jpeg,image/png,image/webp,application/pdf"
        className="hidden"
        disabled={busy}
        onChange={(e) => e.target.files?.[0] && void handleFile(e.target.files[0])}
      />
      <Button size="sm" variant={replacing ? "outline" : "default"} asChild disabled={busy}>
        <span>
          {busy ? <Loader2 className="size-3.5 animate-spin" /> : <FileUp className="size-3.5" />}
          {replacing ? tx("Replace", "বদলান") : tx("Upload", "আপলোড")}
        </span>
      </Button>
    </label>
  );
}

export function ChangeVehicleScreen({
  me,
  onBack,
  onSuccess,
}: {
  me: RiderMe;
  onBack: () => void;
  onSuccess: () => Promise<void> | void;
}) {
  const [closing, setClosing] = useState(false);
  const { lang, tx } = useRiderLang();
  const [vehicleType, setVehicleType] = useState<VehicleType>(me.vehicle?.vehicle_type ?? "bike");
  const [plateNo, setPlateNo] = useState("");
  const [model, setModel] = useState("");
  const [color, setColor] = useState("");
  const [registrationNo, setRegistrationNo] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [cancelling, setCancelling] = useState(false);

  const { data: change, mutate: refreshChange, isLoading } = useSWR<VehicleChange | null>(
    "/api/rider/vehicle-change",
    fetcher,
  );

  function close() {
    setClosing(true);
    setTimeout(onBack, 220);
  }

  async function handleStartChange(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      await api("/api/rider/vehicle-change", {
        method: "POST",
        json: {
          vehicle_type: vehicleType,
          plate_no: plateNo.trim().toUpperCase(),
          model: model.trim(),
          color: color.trim(),
          registration_no: registrationNo.trim().toUpperCase(),
        },
      });
      toast.success(tx("Vehicle change request sent to the admin.", "গাড়ি পরিবর্তনের অনুরোধ অ্যাডমিনের কাছে পাঠানো হয়েছে।"));
      await refreshChange();
      await onSuccess();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to request vehicle change";
      toast.error(translateRiderError(msg, lang));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCancelChange() {
    if (!confirm(tx("Are you sure you want to cancel this pending vehicle change?", "আপনি কি নিশ্চিত যে এই অপেক্ষমাণ অনুরোধটি বাতিল করতে চান?"))) return;
    setCancelling(true);
    try {
      await api("/api/rider/vehicle-change", { method: "DELETE" });
      toast.success(tx("Vehicle change request cancelled", "গাড়ি পরিবর্তনের অনুরোধ বাতিল হয়েছে"));
      await refreshChange();
      await onSuccess();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to cancel request";
      toast.error(translateRiderError(msg, lang));
    } finally {
      setCancelling(false);
    }
  }

  const isPending = change?.status === "pending";

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={tx("Change vehicle details", "গাড়ির তথ্য পরিবর্তন")}
      className={cn(
        "fixed inset-0 z-[3010] flex flex-col overflow-hidden bg-background",
        closing ? "subpage-wipe-out" : "subpage-wipe-in",
      )}
    >
      <header className="flex h-14 shrink-0 items-center gap-2 border-b px-2">
        <Button variant="ghost" size="icon" onClick={close} aria-label={tx("Back", "পেছনে")}>
          <ChevronLeft />
        </Button>
        <h1 className="text-base font-semibold">{tx("Change Vehicle Details", "গাড়ির তথ্য পরিবর্তন")}</h1>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden p-4">
        <div className="mx-auto w-full max-w-lg space-y-6">
          {/* Important Info Notice */}
          <Alert className="border-amber-400/30 bg-amber-400/5">
            <AlertTriangle className="size-4 text-amber-300" />
            <AlertTitle className="text-amber-200">{tx("Admin approval needed", "অ্যাডমিনের অনুমোদন প্রয়োজন")}</AlertTitle>
            <AlertDescription className="text-xs text-muted-foreground">
              {tx(
                "A vehicle’s plate and registration are tied together. Changing details replaces your vehicle. The change won’t apply immediately: an admin approves it first, and adding the new registration certificate and a photo helps. Until approved, you keep driving your current vehicle.",
                "গাড়ির প্লেট ও রেজিস্ট্রেশন একত্রে যুক্ত। তথ্য পরিবর্তন করলে নতুন গাড়ি যুক্ত হবে, তবে অ্যাডমিন অনুমোদনের আগ পর্যন্ত আপনি বর্তমান গাড়িটিই চালাতে পারবেন।",
              )}
            </AlertDescription>
          </Alert>

          {/* Current Vehicle Summary */}
          <div className="space-y-2 rounded-xl border p-4">
            <div className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
              {tx("Current Active Vehicle", "বর্তমান সক্রিয় গাড়ি")}
            </div>
            {me.vehicle ? (
              <div className="flex items-center gap-3">
                <span className="grid size-11 shrink-0 place-items-center rounded-full bg-muted">
                  <VehicleIcon
                    type={me.vehicle.vehicle_type}
                    className="size-5"
                    style={{ color: VEHICLE_COLOR[me.vehicle.vehicle_type] }}
                  />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-semibold break-words">
                    {me.vehicle.model}
                    {me.vehicle.color ? ` · ${me.vehicle.color}` : ""}
                  </div>
                  <div className="text-xs text-muted-foreground break-words">
                    {tx("Plate:", "প্লেট:")} {me.vehicle.plate_no}
                  </div>
                  {me.vehicle.registration_no && (
                    <div className="text-xs text-muted-foreground break-words">
                      {tx("Reg:", "রেজি:")} {me.vehicle.registration_no}
                    </div>
                  )}
                </div>
                <VehicleTag type={me.vehicle.vehicle_type} label={riderVehicleLabel(me.vehicle.vehicle_type, lang)} />
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">{tx("No active vehicle assigned.", "কোনো সক্রিয় গাড়ি নির্ধারিত নেই।")}</p>
            )}
          </div>

          {isLoading ? (
            <Skeleton className="h-48" />
          ) : isPending && change ? (
            /* Active Pending Vehicle Change & Document Uploads */
            <div className="space-y-4 rounded-xl border border-amber-400/40 bg-card p-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold">{tx("Vehicle Change Request", "গাড়ি পরিবর্তনের অনুরোধ")}</h2>
                  <p className="text-xs text-muted-foreground">
                    {tx("Submitted", "জমা হয়েছে:")} {riderDateTime(change.created_at, lang)}
                  </p>
                </div>
                <Badge variant="outline" className={CHANGE_STATUS_BADGE.pending.className}>
                  <Clock className="size-3" /> {tx("Pending Review", "পর্যালোচনাধীন")}
                </Badge>
              </div>

              {/* Proposed vehicle info */}
              <div className="flex items-center gap-3 rounded-lg border bg-muted/30 p-3">
                <span className="grid size-10 shrink-0 place-items-center rounded-full bg-muted">
                  <VehicleIcon
                    type={change.vehicle_type}
                    className="size-5"
                    style={{ color: VEHICLE_COLOR[change.vehicle_type] }}
                  />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium break-words">
                    {change.model}
                    {change.color ? ` · ${change.color}` : ""}
                  </div>
                  <div className="text-xs text-muted-foreground break-words">
                    {tx("Plate:", "প্লেট:")} {change.plate_no}
                  </div>
                  {change.registration_no && (
                    <div className="text-xs text-muted-foreground break-words">
                      {tx("Reg:", "রেজি:")} {change.registration_no}
                    </div>
                  )}
                </div>
                <VehicleTag type={change.vehicle_type} label={riderVehicleLabel(change.vehicle_type, lang)} />
              </div>

              {/* Document upload checklist */}
              <div className="space-y-3">
                <div className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                  {tx("Required Proof for New Vehicle", "নতুন গাড়ির প্রমাণপত্র")}
                </div>
                {change.documents.map((item) => {
                  const doc = item.document;
                  const displayLabel = riderDocLabel(item.doc_type, item.label, lang);
                  return (
                    <div
                      key={item.doc_type}
                      className="flex items-center justify-between gap-2 rounded-lg border p-3"
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-medium">{displayLabel}</div>
                        <div className="text-xs text-muted-foreground">
                          {doc ? `${doc.original_name} · ${tx("Uploaded", "আপলোড হয়েছে")}` : tx("Missing upload", "আপলোড বাকি")}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        {doc && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => void openDocument(doc)}
                            aria-label={`${tx("View", "দেখুন")} ${displayLabel}`}
                          >
                            <Eye className="size-4" />
                          </Button>
                        )}
                        <UploadDocButton
                          docType={item.doc_type}
                          replacing={!!doc}
                          onUploaded={() => void refreshChange()}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>

              {change.documents_complete ? (
                <div className="flex items-center gap-2 rounded-lg bg-emerald-500/10 p-3 text-xs text-emerald-300 border border-emerald-500/20">
                  <CheckCircle2 className="size-4 shrink-0" />
                  {tx("Documents uploaded. Waiting for admin verification.", "ডকুমেন্ট আপলোড হয়েছে। অ্যাডমিন যাচাইয়ের অপেক্ষায়।")}
                </div>
              ) : (
                <div className="flex items-center gap-2 rounded-lg bg-amber-500/10 p-3 text-xs text-amber-300 border border-amber-500/20">
                  <AlertCircle className="size-4 shrink-0" />
                  {tx(
                    "Registration and vehicle photo are optional, but they help the admin review.",
                    "রেজিস্ট্রেশন ও গাড়ির ছবি ঐচ্ছিক, তবে এগুলো অ্যাডমিন যাচাইয়ে সাহায্য করে।",
                  )}
                </div>
              )}

              <Button
                variant="outline"
                className="w-full text-red-300 hover:text-red-200"
                disabled={cancelling}
                onClick={handleCancelChange}
              >
                {cancelling ? <Loader2 className="animate-spin" /> : <XCircle className="size-4" />}
                {tx("Cancel This Request", "এই অনুরোধ বাতিল করুন")}
              </Button>
            </div>
          ) : (
            /* New Request Form */
            <form onSubmit={handleStartChange} className="space-y-4 rounded-xl border p-4">
              <div className="space-y-1">
                <h2 className="text-sm font-semibold">{tx("Register New Vehicle", "নতুন গাড়ি নিবন্ধন")}</h2>
                <p className="text-xs text-muted-foreground">
                  {tx("Enter the vehicle's details to start the change process.", "গাড়ি পরিবর্তনের জন্য নতুন গাড়ির তথ্য দিন।")}
                </p>
              </div>

              {change?.status === "rejected" && change.review_note && (
                <Alert variant="destructive">
                  <XCircle className="size-4" />
                  <AlertTitle>{tx("Previous request was rejected", "আগের অনুরোধটি বাতিল হয়েছে")}</AlertTitle>
                  <AlertDescription className="text-xs">
                    {tx("Reason:", "কারণ:")} {change.review_note}
                  </AlertDescription>
                </Alert>
              )}

              <div className="space-y-1.5">
                <Label htmlFor="new-vehicle-type">{tx("Vehicle Type", "গাড়ির ধরন")}</Label>
                <Select
                  value={vehicleType}
                  onValueChange={(v) => setVehicleType(v as VehicleType)}
                >
                  <SelectTrigger id="new-vehicle-type" className="w-full">
                    <SelectValue placeholder={tx("Select vehicle type", "গাড়ির ধরন নির্বাচন করুন")} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="bike">{tx("Bike (Motorcycle)", "বাইক (মোটরসাইকেল)")}</SelectItem>
                    <SelectItem value="cng">{tx("CNG (Auto-rickshaw)", "সিএনজি (অটোরিকশা)")}</SelectItem>
                    <SelectItem value="car">{tx("Car", "কার")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="new-vehicle-model">{tx("Vehicle Model / Make", "গাড়ির মডেল / ব্র্যান্ড")}</Label>
                  <Input
                    id="new-vehicle-model"
                    value={model}
                    onChange={(e) => setModel(e.target.value)}
                    placeholder="e.g. Yamaha FZ-S"
                    minLength={2}
                    maxLength={60}
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="new-vehicle-color">{tx("Vehicle Color", "গাড়ির রঙ")}</Label>
                  <Input
                    id="new-vehicle-color"
                    value={color}
                    onChange={(e) => setColor(e.target.value)}
                    placeholder={tx("e.g. Matte Black", "যেমন Matte Black")}
                    minLength={2}
                    maxLength={32}
                    required
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label>{tx("License Plate Number", "লাইসেন্স প্লেট নম্বর")}</Label>
                <PlateNumberInput
                  value={plateNo}
                  onChange={setPlateNo}
                  vehicleType={vehicleType}
                />
                <p className="text-xs text-muted-foreground">
                  {tx(
                    "Must be unique and match official registration papers.",
                    "প্লেট নম্বরটি অনন্য হতে হবে এবং রেজিস্ট্রেশন কাগজের সাথে মিল থাকতে হবে।",
                  )}
                </p>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="new-vehicle-registration-no">{tx("Registration Number", "রেজিস্ট্রেশন নম্বর")}</Label>
                <Input
                  id="new-vehicle-registration-no"
                  value={registrationNo}
                  onChange={(e) => setRegistrationNo(e.target.value)}
                  placeholder="e.g. REG-2026-8899"
                  minLength={3}
                  maxLength={64}
                  required
                />
              </div>

              <Button type="submit" disabled={submitting} className="w-full">
                {submitting ? <Loader2 className="animate-spin" /> : <Plus className="size-4" />}
                {tx("Submit for approval", "অনুমোদনের জন্য জমা দিন")}
              </Button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}

