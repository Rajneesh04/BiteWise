"use client";

// Account state for the app: who is signed in (GET /api/me), what their tier unlocks, and the two
// gate dialogs (sign-in prompt, quota exceeded). Limits are never hardcoded here; see docs/freemium.md.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, ApiError, type QuotaInfo } from "./api";
import { gis, loadGis } from "./gis";
import { track } from "./track";
import type { FeatureFlag, Features, Me } from "./types";

/** Why the sign-in prompt opened: a locked feature, a used-up guest quota, or the header. */
export type SignInReason = FeatureFlag | "max_slots" | "week" | "meal_swap" | "dish" | "substitution" | "header" | (string & {});

export type GatePrompt = { kind: "sign_in"; reason: SignInReason } | { kind: "quota"; quota: QuotaInfo | null; message: string } | null;

interface GoogleState {
  /** Google client id, or null when Google sign-in is off or failed to load. */
  clientId: string | null;
  /** The GIS script is loaded and initialised with a fresh nonce. */
  ready: boolean;
  /** Bumps on every (re-)initialisation, so rendered buttons are redrawn. */
  version: number;
}

interface AccountContext {
  /** Null until /api/me has answered (or when it failed). */
  me: Me | null;
  ready: boolean;
  /** Feature check. While /api/me is still loading every feature counts as allowed (the server enforces). */
  can: (f: FeatureFlag) => boolean;
  maxSlots: number;
  refresh: () => Promise<Me | null>;
  prompt: GatePrompt;
  openSignIn: (reason: SignInReason) => void;
  closePrompt: () => void;
  /** True when allowed; otherwise opens the sign-in prompt and returns false. */
  gate: (f: FeatureFlag) => boolean;
  /** Opens the matching dialog for sign_in_required / quota_exceeded errors. Returns true when handled. */
  handleGateError: (e: unknown) => boolean;
  google: GoogleState;
  /** Get a fresh nonce if the current one is older than NONCE_REFRESH_MS. */
  freshenGoogle: () => void;
  signingIn: boolean;
  signInError: string | null;
  signInWithGoogle: (credential: string) => Promise<void>;
  signOut: () => Promise<void>;
}

const Ctx = createContext<AccountContext | null>(null);

/** A GIS nonce older than this is replaced before the header button or the sign-in prompt is used. */
export const NONCE_REFRESH_MS = 5 * 60 * 1000;

export function useAccount(): AccountContext {
  const c = useContext(Ctx);
  if (!c) throw new Error("useAccount must be used inside <AccountProvider>");
  return c;
}

/** Whether macros may be shown for something carrying `locked` (WeekPlan.locked / Menu.locked). */
export function useMacrosVisible(locked?: string[] | null): boolean {
  const { can } = useAccount();
  return can("macros") && !locked?.includes("macros");
}

export function AccountProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [ready, setReady] = useState(false);
  const [prompt, setPrompt] = useState<GatePrompt>(null);
  const [google, setGoogle] = useState<GoogleState>({ clientId: null, ready: false, version: 0 });
  const [signingIn, setSigningIn] = useState(false);
  const [signInError, setSignInError] = useState<string | null>(null);
  const credentialHandler = useRef<(credential: string) => void>(() => {});

  const refresh = useCallback(async () => {
    const m = await api.getMe();
    if (m) setMe(m);
    setReady(true);
    return m;
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set after the fetch resolves
    void refresh();
  }, [refresh]);

  const features: Features | null = me?.features ?? null;
  const can = useCallback((f: FeatureFlag) => (features ? features[f] : true), [features]);

  // ----- Google Identity Services -----

  /** When GIS was last initialised with a fresh nonce (0 = never). */
  const nonceAt = useRef(0);
  /** Initialisations run one after another, so the bw_nonce cookie always matches the nonce GIS holds. */
  const initChain = useRef<Promise<void>>(Promise.resolve());

  /** Fetch a fresh nonce and (re-)initialise GIS with it. Each nonce is good for one sign-in. */
  const initGoogle = useCallback(() => {
    const run = async () => {
      const { nonce, clientId } = await api.authNonce();
      if (!clientId || !nonce) {
        setGoogle((g) => ({ ...g, clientId: null, ready: false }));
        return;
      }
      try {
        const id = await loadGis();
        id.initialize({
          client_id: clientId,
          nonce,
          ux_mode: "popup",
          auto_select: false,
          context: "signin",
          itp_support: true,
          callback: (r) => {
            if (r.credential) credentialHandler.current(r.credential);
          },
        });
        nonceAt.current = Date.now();
        setGoogle((g) => ({ clientId, ready: true, version: g.version + 1 }));
      } catch {
        setGoogle((g) => ({ ...g, clientId: null, ready: false }));
      }
    };
    const next = initChain.current.then(run, run);
    initChain.current = next;
    return next;
  }, []);

  const signedIn = !!me?.user;

  /** Re-initialise GIS when its nonce is older than NONCE_REFRESH_MS (the cookie lives 30 minutes). */
  const freshenGoogle = useCallback(() => {
    if (signedIn || !nonceAt.current || Date.now() - nonceAt.current < NONCE_REFRESH_MS) return;
    void initGoogle();
  }, [signedIn, initGoogle]);

  const openSignIn = useCallback(
    (reason: SignInReason) => {
      setSignInError(null);
      setPrompt({ kind: "sign_in", reason });
      track("sign_in_prompt_view", { reason: String(reason) });
      // Every prompt gets a nonce of its own, however long the page has been open.
      if (!signedIn && nonceAt.current) void initGoogle();
    },
    [signedIn, initGoogle],
  );

  const gate = useCallback(
    (f: FeatureFlag) => {
      if (can(f)) return true;
      openSignIn(f);
      return false;
    },
    [can, openSignIn],
  );

  const handleGateError = useCallback(
    (e: unknown) => {
      if (!(e instanceof ApiError)) return false;
      if (e.code === "sign_in_required") {
        openSignIn((e.feature ?? e.quota?.kind ?? "header") as SignInReason);
        void refresh();
        return true;
      }
      if (e.code === "quota_exceeded") {
        setPrompt({ kind: "quota", quota: e.quota ?? null, message: e.message });
        track("paywall_view", { kind: e.quota?.kind ?? "unknown" });
        void refresh();
        return true;
      }
      return false;
    },
    [openSignIn, refresh],
  );

  useEffect(() => {
    // A tab left open: refresh the nonce when the visitor comes back to it.
    if (signedIn) return;
    const onVisible = () => {
      if (document.visibilityState === "visible") freshenGoogle();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [signedIn, freshenGoogle]);

  useEffect(() => {
    // Only visitors who can sign in need GIS; members never load the script.
    if (ready && !signedIn) void initGoogle();
  }, [ready, signedIn, initGoogle]);

  const signInWithGoogle = useCallback(
    async (credential: string) => {
      setSigningIn(true);
      setSignInError(null);
      try {
        const m = await api.googleSignIn(credential);
        setMe(m);
        setPrompt(null);
        void refresh();
      } catch (e) {
        setSignInError(e instanceof ApiError ? e.message : "We couldn't sign you in. Please try again.");
        // The nonce was used up; get a new one for the next attempt.
        void initGoogle();
      } finally {
        setSigningIn(false);
      }
    },
    [refresh, initGoogle],
  );

  useEffect(() => {
    credentialHandler.current = (c) => void signInWithGoogle(c);
  }, [signInWithGoogle]);

  const signOut = useCallback(async () => {
    try {
      await api.signOut();
    } catch {
      /* the session cookie may already be gone */
    }
    gis()?.disableAutoSelect();
    await refresh();
  }, [refresh]);

  const value = useMemo<AccountContext>(
    () => ({
      me,
      ready,
      can,
      maxSlots: features?.max_slots ?? 4,
      refresh,
      prompt,
      openSignIn,
      closePrompt: () => setPrompt(null),
      gate,
      handleGateError,
      google,
      freshenGoogle,
      signingIn,
      signInError,
      signInWithGoogle,
      signOut,
    }),
    [me, ready, can, features, refresh, prompt, openSignIn, gate, handleGateError, google, freshenGoogle, signingIn, signInError, signInWithGoogle, signOut],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
