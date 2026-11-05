"use client";

import { useCallback, useEffect, useRef } from "react";

/** Minimal surface of the Cloudflare Turnstile explicit-rendering API that MenuGoblin uses. */
interface TurnstileApi {
  render(container: HTMLElement, options: Record<string, unknown>): string;
  execute(container: HTMLElement | string): void;
  reset(widgetId: string): void;
  remove(widgetId: string): void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const SCRIPT_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
let scriptPromise: Promise<void> | null = null;

function loadScript(): Promise<void> {
  if (window.turnstile) return Promise.resolve();
  scriptPromise ??= new Promise<void>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = SCRIPT_SRC;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => {
      scriptPromise = null;
      reject(new Error("turnstile script failed to load"));
    };
    document.head.appendChild(s);
  });
  return scriptPromise;
}

/**
 * Invisible-unless-needed Turnstile challenge. `getToken()` resolves to a fresh single-use token,
 * or null when no site key is configured. Render `containerRef` somewhere visible: Turnstile shows
 * an interactive check there only when it can't decide on its own.
 */
export function useTurnstile(siteKey: string | null) {
  const containerRef = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | null>(null);
  const pending = useRef<{ resolve: (t: string) => void; reject: (e: Error) => void } | null>(null);

  useEffect(
    () => () => {
      if (widgetId.current && window.turnstile) window.turnstile.remove(widgetId.current);
      widgetId.current = null;
    },
    [],
  );

  const getToken = useCallback(async (): Promise<string | null> => {
    if (!siteKey) return null;
    const el = containerRef.current;
    if (!el) return null;
    await loadScript();
    const ts = window.turnstile;
    if (!ts) throw new Error("turnstile unavailable");
    if (!widgetId.current) {
      widgetId.current = ts.render(el, {
        sitekey: siteKey,
        execution: "execute",
        appearance: "interaction-only",
        callback: (token: string) => pending.current?.resolve(token),
        "error-callback": (code: string) => pending.current?.reject(new Error(`turnstile error ${code}`)),
      });
    } else {
      ts.reset(widgetId.current);
    }
    const token = new Promise<string>((resolve, reject) => {
      pending.current = { resolve, reject };
      setTimeout(() => reject(new Error("turnstile timed out")), 60_000);
    });
    ts.execute(el);
    try {
      return await token;
    } finally {
      pending.current = null;
    }
  }, [siteKey]);

  return { containerRef, getToken };
}
