"use client";

import { useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import { Camera, Check, Loader2, RefreshCw, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SPRING_UI } from "@/components/ui/motion";
import { Switch } from "@/components/ui/switch";
import { api } from "@/lib/api";
import { translateRiderError, useRiderLang } from "@/lib/rider-i18n";
import { useServerHealth } from "@/lib/server";

const SQUARE_SIZE = 720;

function cropToSquareBlob(canvas: HTMLCanvasElement, source: HTMLVideoElement | HTMLImageElement, sw: number, sh: number): Promise<Blob | null> {
  const side = Math.min(sw, sh);
  if (side <= 0) return Promise.resolve(null);
  const target = Math.min(side, SQUARE_SIZE);
  const sx = (sw - side) / 2;
  const sy = (sh - side) / 2;
  canvas.width = target;
  canvas.height = target;
  const ctx = canvas.getContext("2d");
  if (!ctx) return Promise.resolve(null);
  ctx.drawImage(source, sx, sy, side, side, 0, 0, target, target);
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), "image/jpeg", 0.9));
}

export function SelfieCaptureDialog({
  open,
  onOpenChange,
  onUploaded,
  useAsProfile: controlledUseAsProfile,
  onUseAsProfileChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onUploaded: () => void;
  useAsProfile?: boolean;
  onUseAsProfileChange?: (v: boolean) => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const { data: health } = useServerHealth();
  const { lang, isBn, tx } = useRiderLang();
  const maxMb = health?.max_upload_mb ?? 5;
  const maxBytes = maxMb * 1024 * 1024;

  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraReady, setCameraReady] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [capturedBlob, setCapturedBlob] = useState<Blob | null>(null);
  const [internalUseAsProfile, setInternalUseAsProfile] = useState(true);
  const [uploading, setUploading] = useState(false);

  const useAsProfile = controlledUseAsProfile ?? internalUseAsProfile;
  const setUseAsProfile = onUseAsProfileChange ?? setInternalUseAsProfile;

  function releaseStream() {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  }

  function stopStream() {
    releaseStream();
    setCameraReady(false);
  }

  useEffect(() => {
    if (!open || capturedBlob) return;
    let cancelled = false;
    const unsupported = !navigator.mediaDevices?.getUserMedia;
    const request = unsupported
      ? Promise.reject(new Error("unsupported"))
      : navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: { ideal: 720 }, height: { ideal: 720 } }, audio: false });
    request
      .then((stream) => {
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void videoRef.current.play().catch(() => undefined);
        }
        setCameraReady(true);
      })
      .catch(() => {
        if (cancelled) return;
        setCameraError(
          unsupported
            ? tx(
                "Live camera unavailable here. You can still take or choose a photo below.",
                "এখানে লাইভ ক্যামেরা পাওয়া যায়নি। নিচ থেকে ছবি তুলুন বা বাছাই করুন।",
              )
            : tx(
                "Camera permission not granted. Use the button below to take or upload a clear selfie.",
                "ক্যামেরা অনুমতি দেওয়া হয়নি। নিচের বোতাম দিয়ে সেলফি তুলুন বা আপলোড করুন।",
              ),
        );
      });

    return () => {
      cancelled = true;
      releaseStream();
      setCameraReady(false);
      setCameraError(null);
    };
  }, [open, capturedBlob]);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  async function captureFrame() {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas) return;
    const w = video.videoWidth || SQUARE_SIZE;
    const h = video.videoHeight || SQUARE_SIZE;
    const blob = await cropToSquareBlob(canvas, video, w, h);
    if (!blob) return;
    if (blob.size > maxBytes) {
      toast.error(isBn ? `ফাইল ${maxMb} MB এর কম হতে হবে` : `Files must be under ${maxMb} MB`);
      return;
    }
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setCapturedBlob(blob);
    setPreviewUrl(URL.createObjectURL(blob));
    stopStream();
  }

  async function handleFilePick(file: File) {
    const sizeErr = isBn ? `ফাইল ${maxMb} MB এর কম হতে হবে` : `Files must be under ${maxMb} MB`;
    if (file.size > maxBytes) {
      toast.error(sizeErr);
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas) return;
    const tempUrl = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error("Could not read image"));
        el.src = tempUrl;
      });
      const blob = await cropToSquareBlob(canvas, img, img.naturalWidth, img.naturalHeight);
      if (!blob) {
        toast.error(tx("Could not process selected image", "নির্বাচিত ছবিটি প্রক্রিয়া করা যায়নি"));
        return;
      }
      if (blob.size > maxBytes) {
        toast.error(sizeErr);
        return;
      }
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      setCapturedBlob(blob);
      setPreviewUrl(URL.createObjectURL(blob));
      stopStream();
    } catch {
      toast.error(tx("Please choose a valid JPG, PNG, or WebP image", "অনুগ্রহ করে সঠিক JPG, PNG বা WebP ছবি বাছাই করুন"));
    } finally {
      URL.revokeObjectURL(tempUrl);
    }
  }

  function retake() {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(null);
    setCapturedBlob(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  async function submitSelfie() {
    if (!capturedBlob) return;
    if (capturedBlob.size > maxBytes) {
      toast.error(isBn ? `ফাইল ${maxMb} MB এর কম হতে হবে` : `Files must be under ${maxMb} MB`);
      return;
    }
    setUploading(true);
    try {
      const form = new FormData();
      form.append("doc_type", "photo");
      form.append("use_as_profile_photo", useAsProfile ? "true" : "false");
      form.append("file", capturedBlob, "selfie.jpg");
      await api("/api/rider/documents", { method: "POST", body: form });
      toast.success(
        useAsProfile
          ? tx("Selfie uploaded & set as profile photo", "সেলফি আপলোড হয়েছে ও প্রোফাইল ছবি হিসেবে সেট হয়েছে")
          : tx("Selfie uploaded for verification", "যাচাইয়ের জন্য সেলফি আপলোড হয়েছে"),
      );
      retake();
      onUploaded();
      onOpenChange(false);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Could not upload selfie";
      toast.error(translateRiderError(msg, lang));
    } finally {
      setUploading(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          stopStream();
          retake();
        }
        onOpenChange(next);
      }}
    >
      <DialogContent className="max-w-[calc(100vw-2rem)] sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{tx("Clear Face Selfie", "মুখের স্পষ্ট সেলফি")}</DialogTitle>
          <DialogDescription>
            {tx(
              "Centre your face in good lighting with no sunglasses or mask.",
              "চশমা ও মাস্ক ছাড়া ভালো আলোতে আপনার মুখ মাঝখানে রাখুন।",
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="relative mx-auto aspect-square w-64 overflow-hidden rounded-full border-2 border-primary/60 bg-muted shadow-inner">
            {previewUrl ? (
              <motion.img
                initial={{ opacity: 0, scale: 0.96 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={SPRING_UI}
                src={previewUrl}
                alt={tx("Selfie preview", "সেলফি প্রিভিউ")}
                className="size-full object-cover"
              />
            ) : cameraError ? (
              <div className="flex size-full flex-col items-center justify-center gap-2 p-6 text-center text-xs text-muted-foreground">
                <Camera className="size-8 text-muted-foreground/70" />
                <span>{cameraError}</span>
              </div>
            ) : (
              <>
                <video ref={videoRef} playsInline muted className="size-full -scale-x-100 object-cover" />
                {!cameraReady && (
                  <div className="absolute inset-0 grid place-items-center bg-muted/70">
                    <Loader2 className="size-6 animate-spin text-muted-foreground" />
                  </div>
                )}
              </>
            )}
            <canvas ref={canvasRef} className="hidden" />
          </div>

          <div className="flex items-center justify-between gap-3 rounded-xl border bg-muted/30 px-3.5 py-2.5">
            <div className="min-w-0">
              <div className="text-xs font-semibold">
                {tx("Use this selfie as profile photo", "এই সেলফি প্রোফাইল ছবি হিসেবে ব্যবহার করুন")}
              </div>
              <div className="text-[11px] text-muted-foreground">
                {tx("No separate profile photo upload needed", "আলাদা প্রোফাইল ছবি আপলোডের প্রয়োজন নেই")}
              </div>
            </div>
            <Switch checked={useAsProfile} onCheckedChange={setUseAsProfile} aria-label={tx("Use selfie as profile photo", "প্রোফাইল ছবি হিসেবে ব্যবহার করুন")} />
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            capture="user"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void handleFilePick(file);
            }}
          />
        </div>

        <DialogFooter className="flex-col gap-2 sm:flex-col">
          {!capturedBlob ? (
            <>
              {cameraReady && (
                <Button type="button" className="h-11 w-full" onClick={() => void captureFrame()}>
                  <Camera /> {tx("Capture Selfie", "সেলফি তুলুন")}
                </Button>
              )}
              <Button type="button" variant={cameraReady ? "outline" : "default"} className="h-11 w-full" onClick={() => fileInputRef.current?.click()}>
                <Upload /> {cameraReady ? tx("Or Choose Photo", "অথবা ছবি বাছাই করুন") : tx("Take / Choose Selfie", "সেলফি তুলুন / বাছাই করুন")}
              </Button>
            </>
          ) : (
            <div className="flex w-full gap-2">
              <Button type="button" variant="outline" className="h-11 flex-1" disabled={uploading} onClick={retake}>
                <RefreshCw /> {tx("Retake", "আবার তুলুন")}
              </Button>
              <Button type="button" className="h-11 flex-1" disabled={uploading} onClick={() => void submitSelfie()}>
                {uploading ? <Loader2 className="animate-spin" /> : <Check />} {tx("Submit Selfie", "সেলফি জমা দিন")}
              </Button>
            </div>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

