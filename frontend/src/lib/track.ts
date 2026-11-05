// First-party product events (docs/freemium.md §5): POST /api/events {name, props?, path?} → 204.
// Fire-and-forget: never throws, never blocks the UI, does nothing during server rendering.

export type TrackName =
  | "page_view"
  | "sign_in_click"
  | "sign_in_prompt_view"
  | "pdf_download"
  | "export_plan"
  | "import_plan"
  | "paywall_view"
  | "pay_interest"
  | "feedback_open"
  | "grocery_open"
  | "tab_view"
  | "plans_open"
  | "plan_reopen"
  | "plan_delete"
  | "saved_open";

export type TrackProps = Record<string, string | number | boolean>;

export interface TrackPayload {
  name: TrackName;
  props?: TrackProps;
  path?: string;
}

/** The backend rejects props over 1 KB; the whole body stays under this. */
export const MAX_EVENT_BYTES = 1024;
const MAX_KEY = 40;
const MAX_STRING = 200;
const MAX_PATH = 200;

const bytes = (s: string) => new TextEncoder().encode(s).length;

/**
 * The JSON body for an event: props keep only string, finite number and boolean values (strings
 * trimmed to 200 characters); props are added in order while the body stays within 1 KB.
 */
export function shapeEvent(name: TrackName, props?: Record<string, unknown>, path?: string | null): TrackPayload {
  const payload: TrackPayload = { name };
  if (typeof path === "string" && path) payload.path = path.slice(0, MAX_PATH);
  if (!props || typeof props !== "object") return payload;

  const kept: TrackProps = {};
  let any = false;
  for (const [rawKey, value] of Object.entries(props)) {
    const key = rawKey.slice(0, MAX_KEY);
    let v: string | number | boolean;
    if (typeof value === "string") v = value.slice(0, MAX_STRING);
    else if (typeof value === "number" && Number.isFinite(value)) v = value;
    else if (typeof value === "boolean") v = value;
    else continue;
    const candidate = { ...payload, props: { ...kept, [key]: v } };
    if (bytes(JSON.stringify(candidate)) > MAX_EVENT_BYTES) continue;
    kept[key] = v;
    any = true;
  }
  if (any) payload.props = kept;
  return payload;
}

/** Fire-and-forget product event. Never throws. */
export function track(name: TrackName, props?: TrackProps): void {
  if (typeof window === "undefined") return;
  try {
    const body = JSON.stringify(shapeEvent(name, props, window.location?.pathname));
    if (typeof fetch === "function") {
      fetch("/api/events", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        keepalive: true,
        credentials: "same-origin",
      }).catch(() => {});
    } else if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
      navigator.sendBeacon("/api/events", new Blob([body], { type: "application/json" }));
    }
  } catch {
    /* metrics must never break the page */
  }
}
