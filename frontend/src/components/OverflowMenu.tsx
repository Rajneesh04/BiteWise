"use client";

import { Lock, MoreHorizontal } from "lucide-react";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

export interface MenuAction {
  id: string;
  label: string;
  icon: ReactNode;
  onSelect: () => void;
  /** Not on this tier: shows a lock; `onSelect` is expected to open the sign-in prompt. */
  locked?: boolean;
  testId?: string;
}

/**
 * "⋯" button with a menu of secondary actions. Arrow keys move between items, Escape closes and
 * returns focus to the button, a click outside closes.
 */
export function OverflowMenu({ actions, label = "More actions", testId = "more-actions" }: { actions: MenuAction[]; label?: string; testId?: string }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const items = useRef<(HTMLButtonElement | null)[]>([]);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    items.current[0]?.focus();
    const onDown = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };

  const onMenuKey = (e: KeyboardEvent) => {
    const list = items.current.filter((x): x is HTMLButtonElement => !!x);
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: list.length - 1 }[e.key];
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    } else if (e.key === "Tab") {
      close(false);
    } else if (to !== undefined) {
      e.preventDefault();
      list[(to + list.length) % list.length]?.focus();
    }
  };

  return (
    <div ref={box} className="relative">
      <button
        ref={button}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && !open) {
            e.preventDefault();
            setOpen(true);
          }
        }}
        data-testid={testId}
        className="grid size-11 place-items-center rounded-[10px] border border-line-strong bg-surface text-ink transition-colors hover:border-ink"
      >
        <MoreHorizontal aria-hidden className="size-[18px]" />
      </button>
      {open && (
        <div
          id={menuId}
          role="menu"
          aria-label={label}
          onKeyDown={onMenuKey}
          data-testid={`${testId}-menu`}
          className="absolute right-0 top-full z-40 mt-2 w-56 rounded-xl border border-line bg-surface p-1.5 shadow-xl motion-safe:animate-fade"
        >
          {actions.map((a, i) => (
            <button
              key={a.id}
              ref={(el) => {
                items.current[i] = el;
              }}
              type="button"
              role="menuitem"
              tabIndex={-1}
              data-testid={a.testId}
              data-locked={a.locked ? "true" : undefined}
              onClick={() => {
                close(true);
                a.onSelect();
              }}
              className="flex min-h-11 w-full items-center gap-2.5 rounded-lg px-3 text-left text-[14px] font-medium text-ink hover:bg-canvas focus-visible:bg-canvas"
            >
              <span aria-hidden className="text-stone">
                {a.locked ? <Lock className="size-4" /> : a.icon}
              </span>
              {a.label}
              {a.locked && <span className="sr-only">, sign in required</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
