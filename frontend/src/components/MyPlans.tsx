"use client";

import { CalendarDays, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAccount } from "@/lib/account";
import { api, ApiError } from "@/lib/api";
import { planDate } from "@/lib/format";
import { cadenceLabel } from "@/lib/mealPlan";
import type { PlanSummary } from "@/lib/types";
import { CloseButton, SlideOver, btnPrimary, btnQuiet, btnSecondary } from "./controls";

const message = (e: unknown) => (e instanceof ApiError ? e.message : "Something went wrong. Try again.");

/**
 * My plans (docs/freemium.md §9): the member's weeks, newest first, with Open and Delete.
 * `onOpen` loads a week into the week view and resolves to an error message, or null when it opened
 * (the parent then closes this panel). `newestKnown` is the newest `updated_at` listed here.
 */
export default function MyPlans({
  currentPlanId,
  onOpen,
  onDeleted,
  onClose,
}: {
  currentPlanId: string | null;
  onOpen: (id: string, newestKnown: string | null) => Promise<string | null>;
  onDeleted: (id: string) => void;
  onClose: () => void;
}) {
  const { handleGateError } = useAccount();
  const [items, setItems] = useState<PlanSummary[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [pending, setPending] = useState<{ id: string; kind: "open" | "delete" } | null>(null);
  const [rowError, setRowError] = useState<{ id: string; text: string } | null>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);

  const fetchPage = useCallback(
    async (before: string | null) => {
      try {
        const page = await api.listPlans(before);
        setItems((cur) => {
          const seen = new Set(cur.map((p) => p.id));
          return [...cur, ...page.items.filter((p) => !seen.has(p.id))];
        });
        setNext(page.next_before);
        setListError(null);
      } catch (e) {
        if (handleGateError(e)) {
          onClose();
          return;
        }
        setListError(message(e));
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [handleGateError, onClose],
  );

  // Only the first page on open; "Load more" fetches the rest.
  const first = useRef(fetchPage);
  useEffect(() => {
    void first.current(null);
  }, []);

  useEffect(() => {
    if (confirming) keepRef.current?.focus();
  }, [confirming]);

  const retry = () => {
    setLoading(true);
    setListError(null);
    void fetchPage(null);
  };

  const more = () => {
    if (!next || loadingMore) return;
    setLoadingMore(true);
    void fetchPage(next);
  };

  const open = async (id: string) => {
    setRowError(null);
    setPending({ id, kind: "open" });
    const err = await onOpen(id, items[0]?.updated_at ?? null);
    setPending(null);
    if (err) setRowError({ id, text: err });
  };

  const remove = async (id: string) => {
    setRowError(null);
    setPending({ id, kind: "delete" });
    try {
      await api.deletePlan(id);
      setItems((cur) => cur.filter((p) => p.id !== id));
      setConfirming(null);
      onDeleted(id);
      titleRef.current?.focus();
    } catch (e) {
      // Already gone (another device): drop the row as if it was deleted here.
      if (e instanceof ApiError && e.status === 404) {
        setItems((cur) => cur.filter((p) => p.id !== id));
        setConfirming(null);
        titleRef.current?.focus();
      } else if (handleGateError(e)) {
        onClose();
      } else {
        setRowError({ id, text: message(e) });
      }
    } finally {
      setPending(null);
    }
  };

  return (
    <SlideOver labelledBy="plans-title" onClose={onClose} width="max-w-md" testId="plans-drawer">
      <header className="flex items-start justify-between gap-3 border-b border-line px-5 py-3.5">
        <div className="min-w-0">
          <h2 id="plans-title" ref={titleRef} tabIndex={-1} className="display text-[1.9rem] outline-none">
            My plans
          </h2>
          <p className="text-[12px] text-stone">Weeks you&apos;ve planned, newest first. Kept in your account.</p>
        </div>
        <CloseButton onClick={onClose} label="Close my plans" />
      </header>
      <div className="flex-1 overflow-y-auto scroll-quiet p-5" tabIndex={0} role="region" aria-label="Your weeks" aria-busy={loading}>
        {loading ? (
          <p role="status" className="py-16 text-center text-sm text-stone" data-testid="plans-loading">
            Loading your weeks…
          </p>
        ) : listError && items.length === 0 ? (
          <div className="py-12 text-center">
            <p role="alert" className="text-sm text-brick" data-testid="plans-error">
              {listError}
            </p>
            <button type="button" onClick={retry} className={`${btnSecondary} mt-4`}>
              Try again
            </button>
          </div>
        ) : items.length === 0 ? (
          <div className="py-16 text-center" data-testid="plans-empty">
            <CalendarDays aria-hidden className="mx-auto size-6 text-stone" />
            <p className="display mt-3 text-[1.6rem]">Your weeks will appear here</p>
            <p className="mx-auto mt-2 max-w-xs text-sm text-stone">Plan a week and it&apos;s kept in your account, so you can open it again on any device.</p>
          </div>
        ) : (
          <>
            <ul className="divide-y divide-line border-y border-line" data-testid="plans-list">
              {items.map((p) => {
                const current = p.id === currentPlanId;
                const date = planDate(p.created_at) ?? "A week";
                const busy = pending?.id === p.id;
                const confirmId = `plan-confirm-${p.id}`;
                return (
                  <li key={p.id} data-testid="plan-row" data-plan-id={p.id} data-current={current ? "true" : undefined} className="py-4">
                    <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
                      <h3 className="display text-[1.4rem] leading-tight text-ink" data-testid="plan-date">
                        {date}
                      </h3>
                      {current && (
                        <span className="rounded-full bg-sage-wash px-2 py-0.5 text-[11px] font-semibold text-sage" data-testid="plan-current">
                          Open now
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-[12px] text-stone" data-testid="plan-slots">
                      {cadenceLabel(p.meal_slots)} · {p.days} days
                    </p>
                    {p.preview.length > 0 && (
                      <ul className="mt-2 space-y-0.5 font-serif text-[1.02rem] leading-snug text-ink" aria-label="First dishes" data-testid="plan-preview">
                        {p.preview.slice(0, 3).map((name, i) => (
                          <li key={`${i}-${name}`}>{name}</li>
                        ))}
                      </ul>
                    )}
                    {p.request && (
                      <p className="mt-2 text-[12px] italic text-stone" data-testid="plan-request">
                        <span className="sr-only">Wish: </span>&ldquo;{p.request}&rdquo;
                      </p>
                    )}

                    {confirming === p.id ? (
                      <div role="group" aria-labelledby={confirmId} className="mt-3 rounded-md border border-brick/30 bg-brick-wash px-3 py-2.5" data-testid="plan-confirm">
                        <p id={confirmId} className="text-[13px] text-brick">
                          {current ? "Delete this week? It's the one you have open, so it's removed from this screen too." : "Delete this week? This can't be undone."}
                        </p>
                        <div className="mt-2 flex gap-2">
                          <button
                            type="button"
                            onClick={() => void remove(p.id)}
                            disabled={busy}
                            className="inline-flex items-center justify-center gap-1.5 rounded-md bg-brick px-3 py-1.5 text-sm font-semibold text-white transition-colors hover:bg-[#7f2618] disabled:opacity-45"
                            data-testid="plan-delete-confirm"
                          >
                            <Trash2 className="size-4" aria-hidden /> {busy && pending?.kind === "delete" ? "Deleting…" : "Delete week"}
                          </button>
                          <button ref={keepRef} type="button" onClick={() => setConfirming(null)} disabled={busy} className={btnSecondary} data-testid="plan-delete-cancel">
                            Keep it
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="mt-3 flex items-center gap-2">
                        <button type="button" onClick={() => void open(p.id)} disabled={busy} className={btnPrimary + " px-3.5 py-1.5"} data-testid="plan-open">
                          {busy && pending?.kind === "open" ? "Opening…" : "Open"}
                          <span className="sr-only"> week of {date}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setRowError(null);
                            setConfirming(p.id);
                          }}
                          disabled={busy}
                          className={`${btnQuiet} hover:text-brick`}
                          data-testid="plan-delete"
                        >
                          <Trash2 className="size-4" aria-hidden /> Delete<span className="sr-only"> week of {date}</span>
                        </button>
                      </div>
                    )}
                    {rowError?.id === p.id && (
                      <p role="alert" className="mt-2 text-[12px] text-brick" data-testid="plan-error">
                        {rowError.text}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
            {listError && (
              <p role="alert" className="mt-3 text-[12px] text-brick">
                {listError}
              </p>
            )}
            {next && (
              <button type="button" onClick={more} disabled={loadingMore} className={`${btnSecondary} mt-4 w-full`} data-testid="plans-more">
                {loadingMore ? "Loading…" : "Load more"}
              </button>
            )}
          </>
        )}
      </div>
    </SlideOver>
  );
}
