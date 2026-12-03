"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { useSWRConfig } from "swr";
import { toast } from "sonner";
import { API_URL } from "@/lib/api";
import { chime, showSystemNotification } from "@/lib/notifications";
import { clearSession, getToken, useSession } from "@/lib/session";

/**
 * One WebSocket per signed-in browser tab. Server events are "refresh these" signals: each event
 * type revalidates the SWR keys that depend on it, so the REST API stays the source of truth.
 * Pages keep a slow polling fallback that speeds up when the socket is down.
 */

interface ServerEvent {
  type: string;
  notify?: { title: string; body: string };
  [key: string]: unknown;
}

const EVENT_KEYS: Record<string, string[]> = {
  "trip.updated": ["/api/trips", "/api/rider/active", "/api/rider/offer", "/api/rider/me", "/api/rider/pending-payment", "/api/rider/trips", "/api/passenger"],
  "trip.location": ["/api/trips/active", "/api/trips/"],
  "offer.new": ["/api/rider/offer"],
  "offer.closed": ["/api/rider/offer"],
  "live.changed": ["/api/admin/trips/live", "/api/admin/stats", "/api/admin/forecasts"],
  "alert.new": ["/api/admin/alerts", "/api/admin/stats"],
  "riders.changed": ["/api/admin/riders", "/api/admin/accounts", "/api/admin/stats"],
  "profile.updated": ["/api/rider/me", "/api/rider/documents", "/api/rider/vehicle-change"],
  "earnings.updated": ["/api/rider/earnings", "/api/rider/me"],
  "payments.changed": ["/api/admin/payments", "/api/admin/stats"],
  "support.changed": ["/api/admin/support-agents", "/api/admin/stats"],
  "alert.updated": ["/api/admin/alerts", "/api/admin/trips/"],
  "alert.escalated": ["/api/admin/alerts", "/api/admin/alerts/summary"],
  "report.updated": ["/api/trips/"],
  "trip.message": ["/api/trips/", "/api/rider/trips/"],
};

/** Events worth a sound even when the tab is visible. */
const URGENT = new Set(["offer.new", "alert.new", "alert.escalated"]);

export type ConnectionStatus = "live" | "reconnecting" | "offline";
export const CONNECTIVITY_RESTORED_EVENT = "cholo:connectivity-restored";

const RealtimeContext = createContext<{ connected: boolean; status: ConnectionStatus }>({
  connected: false,
  status: "reconnecting",
});

export function useRealtime() {
  return useContext(RealtimeContext);
}

/** Polling interval to use alongside the socket: slow when live, fast when disconnected (paused when browser is offline). */
export function useLiveInterval(fastMs = 3000, slowMs = 30000) {
  const { connected, status } = useRealtime();
  if (status === "offline") return slowMs;
  return connected ? slowMs : fastMs;
}

function wsUrl() {
  return `${API_URL.replace(/^http/, "ws")}/ws`;
}

export function RealtimeProvider({ children }: { children: ReactNode }) {
  const session = useSession();
  const { mutate } = useSWRConfig();
  const [connected, setConnected] = useState(false);
  const [browserOnline, setBrowserOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine));
  // A support agent connects only once approved; until then their pages poll instead.
  const profileId =
    session.status === "authenticated" && (session.profile.role !== "support" || session.profile.approval_status === "approved")
      ? session.profile.id
      : null;

  useEffect(() => {
    const onOnline = () => {
      setBrowserOnline(true);
      void mutate((key) => typeof key === "string" && key.startsWith("/api/"));
      window.dispatchEvent(new CustomEvent(CONNECTIVITY_RESTORED_EVENT));
    };
    const onOffline = () => {
      setBrowserOnline(false);
      setConnected(false);
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, [mutate]);

  useEffect(() => {
    if (!profileId || !browserOnline) return;
    let ws: WebSocket | null = null;
    let stopped = false;
    let attempt = 0;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;

    const revalidate = (prefixes: string[]) =>
      // Only a matcher: passing data (even `undefined`) would wipe the cached data and make the page flicker empty.
      mutate((key) => typeof key === "string" && prefixes.some((p) => key.startsWith(p)));

    const handle = (event: ServerEvent) => {
      if (event.type === "account.suspended") {
        if (event.notify) toast(event.notify.title, { description: event.notify.body });
        clearSession();
        return;
      }
      const prefixes = EVENT_KEYS[event.type];
      if (prefixes) void revalidate(prefixes);
      if (event.notify) {
        toast(event.notify.title, { description: event.notify.body });
        if (URGENT.has(event.type) || document.visibilityState !== "visible") chime();
        showSystemNotification(event.notify.title, event.notify.body);
      }
    };

    const connect = () => {
      if (stopped || (typeof navigator !== "undefined" && navigator.onLine === false)) return;
      ws = new WebSocket(wsUrl());
      ws.onopen = () => ws?.send(JSON.stringify({ type: "auth", token: getToken() }));
      ws.onmessage = (e) => {
        let event: ServerEvent;
        try {
          event = JSON.parse(e.data);
        } catch {
          return;
        }
        if (event.type === "ready") {
          attempt = 0;
          setConnected(true);
          void revalidate(["/api/"]); // catch up on anything missed while disconnected
          window.dispatchEvent(new CustomEvent(CONNECTIVITY_RESTORED_EVENT));
        } else if (event.type !== "pong") {
          handle(event);
        }
      };
      ws.onclose = (e) => {
        setConnected(false);
        // 4401: not allowed to connect. 4403: access was removed (a support agent).
        if (stopped || e.code === 4401 || e.code === 4403) return;
        retryTimer = setTimeout(connect, Math.min(15000, 1000 * 2 ** attempt++));
      };
    };

    const onVisibility = () => {
      if (document.visibilityState === "visible" && (!ws || ws.readyState === WebSocket.CLOSED)) {
        attempt = 0;
        clearTimeout(retryTimer);
        connect();
        void revalidate(["/api/"]);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    connect();
    const ping = setInterval(() => ws?.readyState === WebSocket.OPEN && ws.send("ping"), 25000);
    return () => {
      stopped = true;
      document.removeEventListener("visibilitychange", onVisibility);
      clearTimeout(retryTimer);
      clearInterval(ping);
      ws?.close();
    };
  }, [profileId, browserOnline, mutate]);

  const effectiveConnected = connected && browserOnline && !!profileId;
  const status: ConnectionStatus = !browserOnline ? "offline" : effectiveConnected ? "live" : "reconnecting";
  return <RealtimeContext.Provider value={{ connected: effectiveConnected, status }}>{children}</RealtimeContext.Provider>;
}
