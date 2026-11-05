"use client";

/** Minimal surface of Google Identity Services (Sign in with Google) that MenuGoblin uses. */
export interface GisButtonOptions {
  type?: "standard" | "icon";
  theme?: "outline" | "filled_blue" | "filled_black";
  size?: "large" | "medium" | "small";
  text?: "signin_with" | "signup_with" | "continue_with" | "signin";
  shape?: "rectangular" | "pill" | "circle" | "square";
  logo_alignment?: "left" | "center";
  width?: number;
  click_listener?: () => void;
}

interface GisId {
  initialize(config: {
    client_id: string;
    callback: (r: { credential?: string }) => void;
    nonce?: string;
    ux_mode?: "popup" | "redirect";
    auto_select?: boolean;
    context?: "signin" | "signup" | "use";
    itp_support?: boolean;
  }): void;
  renderButton(el: HTMLElement, options: GisButtonOptions): void;
  disableAutoSelect(): void;
}

declare global {
  interface Window {
    google?: { accounts?: { id?: GisId } };
  }
}

const SCRIPT_SRC = "https://accounts.google.com/gsi/client";
let scriptPromise: Promise<GisId> | null = null;

/** Load the GIS script once (client-side only). Rejects when it can't be loaded. */
export function loadGis(): Promise<GisId> {
  const ready = window.google?.accounts?.id;
  if (ready) return Promise.resolve(ready);
  scriptPromise ??= new Promise<GisId>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = SCRIPT_SRC;
    s.async = true;
    s.defer = true;
    const fail = () => {
      scriptPromise = null;
      s.remove();
      reject(new Error("Google sign-in script failed to load"));
    };
    s.onload = () => {
      const id = window.google?.accounts?.id;
      if (id) resolve(id);
      else fail();
    };
    s.onerror = fail;
    document.head.appendChild(s);
  });
  return scriptPromise;
}

export const gis = (): GisId | null => (typeof window !== "undefined" ? (window.google?.accounts?.id ?? null) : null);
