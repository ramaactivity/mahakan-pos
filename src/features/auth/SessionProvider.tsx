"use client";

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  SessionProvider as NextAuthSessionProvider,
  useSession as useNextAuthSession,
  signOut as nextAuthSignOut,
} from "next-auth/react";
import type { Role } from "@/lib/auth";
import { clearCache } from "@/lib/cache-store";
import { checkConnection } from "@/lib/offline/connection";
import { clearSnapshots } from "@/lib/offline/snapshots";
import { useOnlineStatus } from "@/lib/useOnlineStatus";
import { forgetSession, recallSession, rememberSession } from "./last-session";

export interface SessionUser {
  id: string;
  name: string;
  email: string | null;
  role: Role;
  outletId: string;
}

export interface SessionData {
  user: SessionUser;
  expires: string;
}

type SessionStatus = "loading" | "authenticated" | "unauthenticated";

interface SessionContextValue {
  session: SessionData | null;
  status: SessionStatus;
  refresh: () => Promise<unknown>;
  logout: (callbackUrl?: string) => Promise<void>;
}

const SessionContext = createContext<SessionContextValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  return (
    <NextAuthSessionProvider>
      <SessionBridge>{children}</SessionBridge>
    </NextAuthSessionProvider>
  );
}

/** Ask the server directly: next-auth reports "no internet" and "logged out" alike. */
async function askServer(): Promise<"logged_in" | "logged_out" | "unreachable"> {
  try {
    const res = await fetch("/api/auth/session", { signal: AbortSignal.timeout(6_000) });
    if (!res.ok) return "unreachable";
    const body = (await res.json()) as { user?: unknown } | null;
    return body?.user ? "logged_in" : "logged_out";
  } catch {
    return "unreachable";
  }
}

function SessionBridge({ children }: { children: ReactNode }) {
  const { data, status, update } = useNextAuthSession();
  const online = useOnlineStatus();

  const live = useMemo<SessionData | null>(() => {
    if (!data) return null;
    return {
      user: {
        id: data.user.id,
        name: data.user.name,
        email: data.user.email ?? null,
        role: data.user.role,
        outletId: data.user.outletId,
      },
      expires: data.expires,
    };
  }, [data]);

  /** Remembered login, held on to until the server says otherwise. */
  const [held, setHeld] = useState<SessionData | null>(null);
  const [verdict, setVerdict] = useState<"asking" | "logged_out" | "unreachable">("asking");

  useEffect(() => {
    if (live) {
      rememberSession(live);
      /* eslint-disable react-hooks/set-state-in-effect -- mirrors next-auth's external store */
      setHeld(live);
      setVerdict("asking");
      /* eslint-enable react-hooks/set-state-in-effect */
      return;
    }
    const last = recallSession();
    if (!last) {
      setHeld(null);
      setVerdict("logged_out");
      return;
    }
    // Still loading: find out fast whether waiting makes any sense.
    if (status === "loading") {
      void checkConnection().then((ok) => {
        if (ok) return;
        setHeld(last);
        setVerdict("unreachable");
      });
      return;
    }
    let cancelled = false;
    void askServer().then((answer) => {
      if (cancelled) return;
      if (answer === "logged_in") {
        void update();
        return;
      }
      if (answer === "logged_out") {
        forgetSession();
        setHeld(null);
      } else {
        setHeld(last);
      }
      setVerdict(answer);
    });
    return () => {
      cancelled = true;
    };
    // `online` re-asks the moment the connection is back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, status, online]);

  /* `held` outlives a failed refetch, so the POS (cart, printer link, open
   * payment screen) is never torn down just because the line went dead. */
  const session = live ?? held;

  const value = useMemo<SessionContextValue>(
    () => ({
      session,
      status: session
        ? "authenticated"
        : status === "loading" || verdict === "asking"
          ? "loading"
          : "unauthenticated",
      refresh: update,
      logout: async (callbackUrl: string = "/login") => {
        // Clear the server-side session cookie, then hard-navigate to ensure
        // all client-side React state (including stale useSession context) is
        // discarded. Without window.location.assign, the next page would mount
        // with the still-cached session and auto-redirect back to the
        // dashboard — making "logout then login as different user"
        // effectively impossible from the same tab.
        await nextAuthSignOut({ redirect: false });
        // Also nuke what this device remembers so the next user starts clean.
        // The offline queue stays: unsent sales belong to the outlet.
        clearCache();
        forgetSession();
        localStorage.removeItem("mahakan.posDrafts");
        await clearSnapshots();
        window.location.assign(callbackUrl);
      },
    }),
    [session, status, verdict, update],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionContextValue {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error("useSession must be used inside SessionProvider");
  return ctx;
}
