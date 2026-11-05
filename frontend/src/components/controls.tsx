"use client";

import { Check, ChevronDown, Lock, Minus, Plus, X } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";

export const btnPrimary =
  "inline-flex items-center justify-center gap-2 rounded-md bg-terracotta-deep px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#9a3f1f] disabled:cursor-not-allowed disabled:opacity-45";
export const btnSecondary =
  "inline-flex items-center justify-center gap-2 rounded-md border border-line-strong bg-surface px-3.5 py-2 text-sm font-semibold text-ink transition-colors hover:border-ink disabled:cursor-not-allowed disabled:opacity-45";
export const btnQuiet =
  "inline-flex items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 text-sm font-medium text-stone transition-colors hover:bg-line/50 hover:text-ink disabled:opacity-45";
export const iconBtn =
  "grid size-8 shrink-0 place-items-center rounded-md text-stone transition-colors hover:bg-line/60 hover:text-ink disabled:opacity-40";

/** A labelled group in the input studio. */
export function Group({ title, aside, children, id }: { title: string; aside?: ReactNode; children: ReactNode; id?: string }) {
  return (
    <section aria-labelledby={id} className="border-t border-line py-5 first:border-t-0 first:pt-0">
      <div className="mb-3 flex items-baseline justify-between gap-3">
        <h2 id={id} className="display text-[1.45rem] text-ink">
          {title}
        </h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

/**
 * One collapsible step of the input studio. Collapsed, it shows a one-line summary of the current
 * choice, so every step stays visible; open, it shows its controls and a button to the next step.
 */
export function Step({
  id,
  number,
  title,
  summary,
  open,
  done,
  attention,
  aside,
  nextLabel,
  onToggle,
  onNext,
  children,
}: {
  id: string;
  number: number;
  title: string;
  /** Current choice in a few words, shown when collapsed. */
  summary: ReactNode;
  open: boolean;
  /** Already looked at: shows a check instead of the number. */
  done?: boolean;
  /** Needs input before planning (e.g. no ingredients yet). */
  attention?: boolean;
  aside?: ReactNode;
  nextLabel?: string;
  onToggle: () => void;
  onNext?: () => void;
  children: ReactNode;
}) {
  const panelId = `${id}-panel`;
  const headId = `${id}-head`;
  return (
    <section className="border-t border-line first:border-t-0" data-testid={`step-${id}`} data-open={open ? "true" : "false"}>
      <h2 className="m-0">
        <button
          type="button"
          id={headId}
          aria-expanded={open}
          aria-controls={panelId}
          onClick={onToggle}
          data-testid={`step-${id}-toggle`}
          className="group flex w-full items-center gap-3 py-3.5 text-left"
        >
          <span
            aria-hidden
            className={`num grid size-6 shrink-0 place-items-center rounded-full text-[11px] font-semibold ${
              attention ? "bg-brick-wash text-brick" : done || open ? "bg-ink text-canvas" : "border border-line-strong text-stone"
            }`}
          >
            {done && !attention && !open ? <Check className="size-3.5" /> : number}
          </span>
          <span className="min-w-0 flex-1">
            <span className="display block text-[1.35rem] leading-tight text-ink">{title}</span>
            {!open && (
              <span className={`mt-0.5 block truncate text-[12px] ${attention ? "font-medium text-brick" : "text-stone"}`} data-testid={`step-${id}-summary`}>
                {summary}
              </span>
            )}
          </span>
          {open && aside}
          <ChevronDown aria-hidden className={`size-4 shrink-0 text-stone transition-transform group-hover:text-ink ${open ? "rotate-180" : ""}`} />
        </button>
      </h2>
      <div id={panelId} role="region" aria-labelledby={headId} hidden={!open} className="pb-5 pl-9">
        {children}
        {onNext && nextLabel && (
          <button type="button" onClick={onNext} className={`${btnQuiet} mt-4 -ml-2.5`} data-testid={`step-${id}-next`}>
            Next: {nextLabel} <ChevronDown className="size-4 -rotate-90" />
          </button>
        )}
      </div>
    </section>
  );
}

/** Multi-select toggle pill. */
export function Pill({
  pressed,
  onClick,
  children,
  disabled,
  title,
  testId,
  locked,
  onLocked,
}: {
  pressed: boolean;
  onClick: () => void;
  children: ReactNode;
  disabled?: boolean;
  title?: string;
  testId?: string;
  /** Not available on this tier: shows a lock and calls `onLocked` instead of `onClick`. */
  locked?: boolean;
  onLocked?: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={locked ? false : pressed}
      data-locked={locked ? "true" : undefined}
      onClick={locked ? onLocked : onClick}
      disabled={disabled}
      title={locked ? "Sign in to use this" : title}
      data-testid={testId}
      className={`rounded-full border px-3 py-1.5 text-[13px] font-medium transition-colors disabled:cursor-not-allowed ${
        locked
          ? "border-dashed border-line-strong bg-canvas text-stone hover:border-ink"
          : pressed
            ? "border-terracotta bg-terracotta-wash text-terracotta-deep"
            : "border-line-strong bg-surface text-ink hover:border-ink"
      } ${disabled && pressed ? "opacity-80" : disabled ? "opacity-45" : ""}`}
    >
      {locked && <Lock aria-hidden className="-ml-0.5 mr-1 inline size-3 align-[-1px]" />}
      {children}
      {locked && <span className="sr-only">, sign in required</span>}
    </button>
  );
}

/** Single-choice segmented control. */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  name,
  size = "md",
  locked = [],
  onLocked,
}: {
  label: string;
  value: T;
  options: { value: T; label: string; hint?: string }[];
  onChange: (v: T) => void;
  name: string;
  size?: "md" | "lg";
  /** Options this tier can't pick: they show a lock and call `onLocked`. */
  locked?: T[];
  onLocked?: (v: T) => void;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex rounded-md border border-line-strong bg-surface p-0.5">
      {options.map((o) => {
        const isLocked = locked.includes(o.value);
        const active = o.value === value && !isLocked;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={active}
            data-locked={isLocked ? "true" : undefined}
            data-testid={`${name}-${o.value}`}
            onClick={() => (isLocked ? onLocked?.(o.value) : onChange(o.value))}
            className={`flex flex-1 flex-col items-center justify-center rounded-[5px] px-2 text-center transition-colors ${
              size === "lg" ? "py-2" : "py-1.5"
            } ${active ? "bg-ink text-canvas" : isLocked ? "text-stone hover:bg-canvas" : "text-ink hover:bg-canvas"}`}
          >
            <span className="flex items-center gap-1 text-[13px] font-semibold leading-tight">
              {isLocked && <Lock aria-hidden className="size-3" />}
              {o.label}
              {isLocked && <span className="sr-only">, sign in required</span>}
            </span>
            {o.hint && <span className={`mt-0.5 text-[11px] leading-tight ${active ? "text-canvas/70" : "text-stone"}`}>{o.hint}</span>}
          </button>
        );
      })}
    </div>
  );
}

/** Monospace number input with steppers and a slim range track. */
export function NumberField({
  id,
  label,
  value,
  unit,
  min,
  max,
  step,
  onChange,
  swatch,
  note,
}: {
  id: string;
  label: string;
  value: number;
  unit: string;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
  swatch?: string;
  note?: ReactNode;
}) {
  const clamp = (v: number) => Math.min(max, Math.max(min, Math.round(v / step) * step));
  const fill = `${((value - min) / (max - min)) * 100}%`;
  return (
    <div>
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id} className="flex items-center gap-2 text-[13px] font-semibold text-ink">
          {swatch && <span aria-hidden className="size-2 rounded-full" style={{ background: swatch }} />}
          {label}
        </label>
        <div className="flex items-center rounded-md border border-line-strong bg-surface">
          <button type="button" aria-label={`Decrease ${label}`} onClick={() => onChange(clamp(value - step))} disabled={value <= min} className="grid size-8 place-items-center text-stone hover:text-ink disabled:opacity-30">
            <Minus className="size-3.5" />
          </button>
          <input
            id={id}
            data-testid={`${id}-input`}
            type="number"
            inputMode="numeric"
            min={min}
            max={max}
            step={step}
            value={value}
            onChange={(e) => {
              const v = Number(e.target.value);
              if (Number.isFinite(v)) onChange(Math.min(max, Math.max(min, v)));
            }}
            className="num w-[4.6rem] border-x border-line bg-transparent py-1 text-right text-[15px] font-medium text-ink outline-none focus:bg-canvas"
          />
          <span className="num w-9 pl-1.5 text-[12px] text-stone">{unit}</span>
          <button type="button" aria-label={`Increase ${label}`} onClick={() => onChange(clamp(value + step))} disabled={value >= max} className="grid size-8 place-items-center border-l border-line text-stone hover:text-ink disabled:opacity-30">
            <Plus className="size-3.5" />
          </button>
        </div>
      </div>
      <input
        aria-label={`${label} slider`}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        style={{ ["--fill" as string]: fill }}
        className="track mt-3 w-full"
        tabIndex={-1}
      />
      {note}
    </div>
  );
}

export function Stepper({ label, value, min, max, onChange, id, suffix }: { label: string; value: number; min: number; max: number; onChange: (v: number) => void; id: string; suffix?: string }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span id={`${id}-label`} className="text-[13px] font-semibold">
        {label}
      </span>
      <div className="inline-flex items-center rounded-md border border-line-strong bg-surface" role="group" aria-labelledby={`${id}-label`}>
        <button type="button" aria-label={`Fewer ${label.toLowerCase()}`} disabled={value <= min} onClick={() => onChange(value - 1)} className="grid size-8 place-items-center text-stone hover:text-ink disabled:opacity-30">
          <Minus className="size-3.5" />
        </button>
        <span className="num w-24 whitespace-nowrap border-x border-line text-center text-[13px]" data-testid={`${id}-value`} aria-live="polite">
          {value}
          {suffix && <span className="text-stone"> {suffix}</span>}
        </span>
        <button type="button" aria-label={`More ${label.toLowerCase()}`} disabled={value >= max} onClick={() => onChange(value + 1)} className="grid size-8 place-items-center text-stone hover:text-ink disabled:opacity-30">
          <Plus className="size-3.5" />
        </button>
      </div>
    </div>
  );
}

/** Right-hand slide-over panel with Escape to close and focus on open. */
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
/** Open modals, innermost last. Only the innermost one handles keys. */
const modalStack: HTMLElement[] = [];

/**
 * Modal behaviour for `ref`: focus on open, Tab and Shift+Tab stay inside, Escape closes, focus
 * returns to the opener on close. Nested modals (a dialog over a drawer) only affect the top one.
 */
export function useModal(ref: React.RefObject<HTMLElement | null>, onClose: () => void) {
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const prev = document.activeElement as HTMLElement | null;
    modalStack.push(el);
    el.focus();
    const onKey = (e: KeyboardEvent) => {
      if (modalStack[modalStack.length - 1] !== el) return;
      if (e.key === "Escape") {
        e.preventDefault();
        closeRef.current();
        return;
      }
      if (e.key !== "Tab") return;
      const items = Array.from(el.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((n) => n.offsetParent !== null || n === document.activeElement);
      if (items.length === 0) {
        e.preventDefault();
        el.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === first || active === el || !el.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !el.contains(active))) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      const i = modalStack.lastIndexOf(el);
      if (i >= 0) modalStack.splice(i, 1);
      prev?.focus?.();
    };
  }, [ref]);
}

export function SlideOver({
  labelledBy,
  onClose,
  children,
  width = "max-w-[34rem]",
  testId,
}: {
  labelledBy: string;
  onClose: () => void;
  children: ReactNode;
  width?: string;
  testId?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useModal(ref, onClose);
  useEffect(() => {
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = overflow;
    };
  }, []);
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-ink/35 motion-safe:animate-fade" onClick={onClose}>
      <div
        ref={ref}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        data-testid={testId}
        onClick={(e) => e.stopPropagation()}
        className={`flex h-full w-full ${width} flex-col border-l border-line bg-surface outline-none motion-safe:animate-drawer`}
      >
        {children}
      </div>
    </div>
  );
}

/** Downward drag (px) on a sheet's grip that closes it. */
const SHEET_CLOSE_PX = 90;

/**
 * Centered modal popup with rounded edges. With `sheet`, phones (below `lg`) get a bottom sheet
 * instead: rounded top, a drag handle, and a swipe down on the handle or on any element marked
 * `data-sheet-grip` closes it. Larger screens keep the centered modal.
 */
export function CenterModal({
  labelledBy,
  onClose,
  children,
  width = "max-w-2xl",
  testId,
  sheet = false,
}: {
  labelledBy: string;
  onClose: () => void;
  children: ReactNode;
  width?: string;
  testId?: string;
  sheet?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useModal(ref, onClose);
  useEffect(() => {
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = overflow;
    };
  }, []);

  // Swipe down to close (sheet on phones only). The pointer is captured only once it moves, so taps
  // on buttons inside the grip (Close) still click.
  const drag = useRef<{ y: number; id: number; moving: boolean } | null>(null);
  const [dy, setDy] = useState(0);
  const onDown = (e: PointerEvent<HTMLDivElement>) => {
    if (!sheet || e.button !== 0 || window.matchMedia("(min-width: 1024px)").matches) return;
    if (!(e.target as Element).closest("[data-sheet-grip]")) return;
    drag.current = { y: e.clientY, id: e.pointerId, moving: false };
  };
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    const s = drag.current;
    if (!s || s.id !== e.pointerId) return;
    const d = e.clientY - s.y;
    if (!s.moving && d > 6) {
      s.moving = true;
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    if (s.moving) setDy(Math.max(0, d));
  };
  const onEnd = (e: PointerEvent<HTMLDivElement>, commit: boolean) => {
    const s = drag.current;
    if (!s || s.id !== e.pointerId) return;
    drag.current = null;
    if (commit && s.moving && e.clientY - s.y > SHEET_CLOSE_PX) onClose();
    else setDy(0);
  };

  return (
    <div
      className={`fixed inset-0 z-50 flex justify-center bg-ink/35 ${sheet ? "items-end motion-safe:animate-fade lg:items-center lg:p-6" : "items-center p-3.5 sm:p-6"}`}
      onClick={onClose}
    >
      <div
        ref={ref}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        data-testid={testId}
        onClick={(e) => e.stopPropagation()}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={(e) => onEnd(e, true)}
        onPointerCancel={(e) => onEnd(e, false)}
        style={sheet && dy ? { transform: `translateY(${dy}px)`, transition: "none" } : undefined}
        className={`flex w-full ${width} flex-col border border-line shadow-2xl outline-none overflow-hidden ${
          sheet
            ? "max-h-[86vh] rounded-t-[22px] border-b-0 bg-canvas transition-transform duration-200 motion-safe:animate-sheet lg:max-h-[90vh] lg:rounded-3xl lg:border-b lg:bg-surface lg:motion-safe:animate-none"
            : "max-h-[90vh] rounded-2xl bg-surface sm:rounded-3xl"
        }`}
      >
        {sheet && (
          <div data-sheet-grip className="flex shrink-0 touch-none justify-center pb-0.5 pt-2 lg:hidden" data-testid="sheet-handle">
            <span aria-hidden className="h-1 w-10 rounded-full bg-line-strong" />
          </div>
        )}
        {children}
      </div>
    </div>
  );
}

export function CloseButton({ onClick, label = "Close" }: { onClick: () => void; label?: string }) {
  return (
    <button type="button" onClick={onClick} aria-label={label} className={iconBtn}>
      <X className="size-4" />
    </button>
  );
}

export function Notice({ tone, children, onDismiss }: { tone: "error" | "warn" | "info"; children: ReactNode; onDismiss?: () => void }) {
  const styles = {
    error: "border-brick/30 bg-brick-wash text-brick",
    warn: "border-ochre/40 bg-ochre-wash text-ochre-ink",
    info: "border-slate/25 bg-slate-wash text-slate",
  }[tone];
  return (
    <div role={tone === "error" ? "alert" : "status"} data-testid={`banner-${tone}`} className={`flex items-start gap-3 rounded-md border px-3.5 py-2.5 text-[13px] leading-relaxed ${styles}`}>
      <div className="flex-1">{children}</div>
      {onDismiss && (
        <button type="button" onClick={onDismiss} aria-label="Dismiss" className="-mr-1 grid size-6 place-items-center rounded hover:bg-white/60">
          <X className="size-3.5" />
        </button>
      )}
    </div>
  );
}
