"use client";

import { useSyncExternalStore } from "react";

/** Same breakpoint as Tailwind's `lg`: below it the app uses the phone layouts. */
export const WIDE_QUERY = "(min-width: 1024px)";
const REDUCED_QUERY = "(prefers-reduced-motion: reduce)";

function useMedia(query: string, serverValue: boolean): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const m = window.matchMedia(query);
      m.addEventListener("change", onChange);
      return () => m.removeEventListener("change", onChange);
    },
    () => window.matchMedia(query).matches,
    () => serverValue,
  );
}

/** True at the `lg` breakpoint and up (desktop layouts). The server renders the desktop layout. */
export const useIsWide = () => useMedia(WIDE_QUERY, true);

export const useReducedMotion = () => useMedia(REDUCED_QUERY, false);
