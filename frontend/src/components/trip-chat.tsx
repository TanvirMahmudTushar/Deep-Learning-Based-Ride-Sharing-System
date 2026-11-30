"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import useSWR from "swr";
import { toast } from "sonner";
import { Loader2, MessageCircle, SendHorizontal } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, fetcher } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { useLiveInterval } from "@/lib/realtime";
import { riderCount, riderDateTime, translateRiderError, useRiderLang } from "@/lib/rider-i18n";
import { cn } from "@/lib/utils";
import type { TripMessage } from "@/lib/types";

const RIDER_QUICK_REPLIES_EN = ["On my way", "Reached pickup", "Wait 2 mins", "Where are you?"] as const;
const RIDER_QUICK_REPLIES_BN = ["রওনা হয়েছি", "পিকআপে পৌঁছেছি", "২ মিনিট অপেক্ষা করুন", "আপনি কোথায়?"] as const;

/**
 * Text chat between a passenger and their rider. `basePath` is `/api/trips/{id}` for the passenger
 * and `/api/rider/trips/{id}` for the rider; messages can be sent only while the trip is under way.
 */
export function TripChat({ basePath, otherName, canSend }: { basePath: string; otherName: string; canSend: boolean }) {
  const key = `${basePath}/messages`;
  const isRider = basePath.startsWith("/api/rider/");
  const { lang, isBn } = useRiderLang();
  const bn = isRider && isBn;
  const quickReplies = bn ? RIDER_QUICK_REPLIES_BN : RIDER_QUICK_REPLIES_EN;
  const { data: messages, mutate } = useSWR<TripMessage[]>(key, fetcher, { refreshInterval: useLiveInterval(4000, 30000) });
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState(0);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  const theirs = messages?.filter((m) => !m.mine).length ?? 0;
  const unread = open ? 0 : Math.max(0, theirs - seen);

  useEffect(() => {
    if (open) endRef.current?.scrollIntoView({ block: "end" });
  }, [open, messages?.length]);

  function toggle() {
    // Everything visible while the panel was open counts as read.
    setSeen(theirs);
    setOpen(!open);
  }

  async function sendBody(raw: string) {
    const body = raw.trim();
    if (!body || sending) return;
    setSending(true);
    try {
      await api(key, { json: { body } });
      setText("");
      await mutate();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Message not sent";
      toast.error(bn ? translateRiderError(msg, lang) : msg);
    } finally {
      setSending(false);
    }
  }

  function send(e: FormEvent) {
    e.preventDefault();
    void sendBody(text);
  }

  return (
    <div className="rounded-lg border">
      <button type="button" onClick={toggle} className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-sm">
        <span className="inline-flex items-center gap-2 font-medium">
          <MessageCircle className="size-4" /> {bn ? `${otherName}-কে মেসেজ দিন` : `Message ${otherName}`}
        </span>
        {unread > 0 ? (
          <Badge className="h-5 min-w-5 px-1.5 tabular-nums">{unread}</Badge>
        ) : (
          <span className="text-xs text-muted-foreground">
            {open
              ? bn
                ? "লুকান"
                : "Hide"
              : messages?.length
                ? riderCount(messages.length, "message", "messages", "টি মেসেজ", bn ? "bn" : "en")
                : bn
                  ? "খুলুন"
                  : "Open"}
          </span>
        )}
      </button>
      {open && (
        <div className="space-y-3 border-t p-3">
          <div className="max-h-56 space-y-2 overflow-y-auto" aria-live="polite">
            {messages?.length === 0 && (
              <p className="text-center text-xs text-muted-foreground">{bn ? "এখনো কোনো মেসেজ নেই।" : "No messages yet."}</p>
            )}
            {messages?.map((m) => (
              <div key={m.id} className={cn("flex", m.mine ? "justify-end" : "justify-start")}>
                <div className={cn("max-w-[80%] rounded-2xl px-3 py-1.5 text-sm", m.mine ? "bg-primary text-primary-foreground" : "bg-muted")}>
                  <p className="whitespace-pre-wrap text-pretty">{m.body}</p>
                  <p className={cn("mt-0.5 text-[10px]", m.mine ? "text-primary-foreground/70" : "text-muted-foreground")}>
                    {bn ? riderDateTime(m.created_at, "bn") : formatDateTime(m.created_at)}
                  </p>
                </div>
              </div>
            ))}
            <div ref={endRef} />
          </div>
          {canSend ? (
            <div className="space-y-2">
              {isRider && (
                <div
                  className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                  aria-label={bn ? "দ্রুত উত্তর" : "Quick replies"}
                >
                  {quickReplies.map((reply) => (
                    <button
                      key={reply}
                      type="button"
                      disabled={sending}
                      onClick={() => void sendBody(reply)}
                      className="shrink-0 rounded-full border border-border/80 bg-muted/60 px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-muted active:scale-[0.97] disabled:opacity-50"
                    >
                      {reply}
                    </button>
                  ))}
                </div>
              )}
              <form onSubmit={send} className="flex gap-2">
                <Input
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  placeholder={bn ? `${otherName}-কে মেসেজ দিন` : `Message ${otherName}`}
                  maxLength={500}
                  aria-label={bn ? `${otherName}-কে মেসেজ দিন` : `Message ${otherName}`}
                />
                <Button type="submit" size="icon" disabled={sending || !text.trim()} aria-label={bn ? "পাঠান" : "Send"}>
                  {sending ? <Loader2 className="animate-spin" /> : <SendHorizontal />}
                </Button>
              </form>
            </div>
          ) : (
            <p className="text-center text-xs text-muted-foreground">
              {bn ? "ট্রিপ শেষ হলে চ্যাট বন্ধ হয়ে যায়।" : "Chat closes when the trip ends."}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
