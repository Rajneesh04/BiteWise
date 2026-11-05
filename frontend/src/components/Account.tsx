"use client";

import { CalendarDays, Check, Lock, LogOut } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { useAccount, type SignInReason } from "@/lib/account";
import { gis } from "@/lib/gis";
import { OFFERS, offerQuestion } from "@/lib/offer";
import { QUOTA_LABEL, formatResetDate, meterText } from "@/lib/quota";
import { track } from "@/lib/track";
import type { FeatureFlag, Quota } from "@/lib/types";
import { CenterModal, CloseButton, btnPrimary, btnQuiet, btnSecondary } from "./controls";

// ---------------------------------------------------------------- Google button

/** The official "Sign in with Google" button. Renders nothing when Google sign-in is unavailable. */
export function GoogleButton({ where, size = "medium" }: { where: string; size?: "large" | "medium" | "small" }) {
  const { google, signingIn, freshenGoogle } = useAccount();
  const ref = useRef<HTMLDivElement>(null);
  // About to show a button: make sure its nonce isn't stale (no-op when it is recent).
  useEffect(() => freshenGoogle(), [freshenGoogle]);
  useEffect(() => {
    const el = ref.current;
    const id = gis();
    if (!el || !google.ready || !id) return;
    el.replaceChildren();
    id.renderButton(el, {
      type: "standard",
      theme: "outline",
      size,
      text: "signin_with",
      shape: "pill",
      logo_alignment: "left",
      click_listener: () => track("sign_in_click", { where }),
    });
  }, [google.ready, google.version, size, where]);
  if (!google.ready) return null;
  return <div ref={ref} data-testid={`google-button-${where}`} aria-busy={signingIn} className="min-h-8" />;
}

// ---------------------------------------------------------------- header

/** Header account area. `onMyPlans` opens My plans (members, from the account menu). */
export function AccountHeader({ onMyPlans }: { onMyPlans?: () => void }) {
  const { me, ready, signOut } = useAccount();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!ready || !me) return null;
  if (!me.user) return <GoogleButton where="header" size="medium" />;

  const user = me.user;
  return (
    <div ref={box} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-controls={menuId}
        aria-haspopup="true"
        data-testid="account-button"
        className="flex items-center gap-2 rounded-full py-0.5 pl-0.5 pr-1 text-[13px] font-medium text-ink hover:bg-line/60 sm:pr-2.5"
      >
        <Avatar name={user.name || user.email} picture={user.picture} />
        <span className="hidden max-w-[9rem] truncate sm:inline">{user.name || user.email}</span>
        <span className="sr-only sm:hidden">Account</span>
      </button>
      {open && (
        <div
          id={menuId}
          data-testid="account-menu"
          className="absolute right-0 top-full z-40 mt-2 w-[min(19rem,calc(100vw-2rem))] rounded-lg border border-line bg-surface p-4 shadow-xl motion-safe:animate-fade"
        >
          <p className="truncate text-[14px] font-semibold text-ink">{user.name || user.email}</p>
          <p className="truncate text-[12px] text-stone" data-testid="account-email">
            {user.email}
          </p>
          {me.tier === "admin" && <p className="mt-1 text-[11px] font-semibold uppercase tracking-wide text-terracotta-deep">Admin</p>}
          {onMyPlans && (
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onMyPlans();
              }}
              className={`${btnSecondary} mt-4 w-full`}
              data-testid="open-plans"
            >
              <CalendarDays className="size-4" /> My plans
            </button>
          )}
          <UsageMeters quotas={me.quotas} />
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              void signOut();
            }}
            className={`${btnSecondary} mt-4 w-full`}
            data-testid="sign-out"
          >
            <LogOut className="size-4" /> Sign out
          </button>
        </div>
      )}
    </div>
  );
}

function Avatar({ name, picture }: { name: string; picture: string | null }) {
  const [broken, setBroken] = useState(false);
  if (picture && !broken)
    return (
      // eslint-disable-next-line @next/next/no-img-element -- remote Google avatar, tiny and not worth the image optimizer
      <img src={picture} alt="" referrerPolicy="no-referrer" onError={() => setBroken(true)} className="size-7 rounded-full border border-line object-cover" />
    );
  return (
    <span aria-hidden className="grid size-7 place-items-center rounded-full bg-ink text-[12px] font-semibold uppercase text-canvas">
      {name.slice(0, 1)}
    </span>
  );
}

export function UsageMeters({ quotas }: { quotas: Quota[] }) {
  if (!quotas.length) return null;
  return (
    <ul className="mt-3 space-y-2.5 border-t border-line pt-3" aria-label="Your usage" data-testid="usage-meters">
      {quotas
        .filter((q) => q.limit !== 0)
        .map((q) => {
          const pct = q.limit ? Math.min(100, Math.max(0, ((q.remaining ?? q.limit - q.used) / q.limit) * 100)) : 100;
          return (
            <li key={q.kind} data-testid={`quota-${q.kind}`} data-remaining={q.remaining ?? ""} data-limit={q.limit ?? ""}>
              <div className="text-[12px] leading-snug">
                <span className="block font-medium text-ink">{QUOTA_LABEL[q.kind].title}</span>
                <span className="block text-stone">{meterText(q)}</span>
              </div>
              <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-line" aria-hidden>
                <span className={`block h-full rounded-full ${pct > 25 ? "bg-sage" : pct > 0 ? "bg-ochre" : "bg-brick"}`} style={{ width: `${pct}%` }} />
              </div>
            </li>
          );
        })}
    </ul>
  );
}

// ---------------------------------------------------------------- locks

/**
 * Stand-in for content the visitor's tier can't see. For a visitor who could sign in it is a
 * button that opens the sign-in prompt; for someone already allowed it only says the data is missing.
 */
export function LockChip({
  reason = "macros",
  label = "Sign in to see macros",
  compact = false,
  testId = "lock-macros",
  srSuffix,
}: {
  reason?: SignInReason;
  label?: string;
  compact?: boolean;
  testId?: string;
  /** Extra words for screen readers when the visible label is terse. */
  srSuffix?: string;
}) {
  const { can, openSignIn } = useAccount();
  const allowed = reason === "macros" ? can("macros") : false;
  if (allowed) return <span className="text-[11px] text-stone">Nutrition not loaded</span>;
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        openSignIn(reason);
      }}
      data-testid={testId}
      className={`relative z-10 inline-flex items-center gap-1.5 border border-line-strong bg-canvas text-left font-medium text-stone transition-colors hover:border-ink hover:text-ink ${
        compact ? "rounded-full px-2 py-0.5 text-[11px]" : "rounded-md px-3 py-1.5 text-[12px] leading-snug"
      }`}
    >
      <Lock aria-hidden className={`shrink-0 ${compact ? "size-3" : "size-3.5"}`} />
      <span>
        {label}
        {srSuffix && <span className="sr-only">{srSuffix}</span>}
      </span>
    </button>
  );
}

/** Small lock badge added to a control that is locked for this tier. */
export function LockBadge() {
  return <Lock aria-hidden className="size-3.5 shrink-0 text-stone" data-lock="true" />;
}

// ---------------------------------------------------------------- dialogs

const HEADLINE: Record<string, string> = {
  macros: "Sign in to see your macros",
  custom_targets: "Sign in to set your own numbers",
  cuisines: "Sign in to pick cuisine styles",
  special_requests: "Sign in to make special requests",
  max_slots: "Sign in to plan more meals a day",
  pdf: "Sign in to download the PDF",
  export: "Sign in to export your plan",
  import: "Sign in to import a plan",
  ingredient_swaps: "Sign in to swap ingredients",
  week: "You've used your free week",
  meal_swap: "You've used your free swaps",
  dish: "You've used today's free dishes",
  substitution: "You've used today's free ingredient swaps",
  my_plans: "Sign in to keep your weeks",
  saved_sync: "Sign in to keep your saved dishes",
};

/** Reasons whose own benefit leads the list in the sign-in prompt. */
const LEADS: Record<string, string> = { my_plans: "library", saved_sync: "library" };

const UNLOCKS: { feature: string; text: string }[] = [
  { feature: "library", text: "Your past weeks and saved dishes, on every device" },
  { feature: "macros", text: "Calories and macros for every meal, plus how each day hits your targets" },
  { feature: "pdf", text: "A printable A4 PDF of the week" },
  { feature: "export", text: "Export and import plans across devices" },
  { feature: "quota", text: "More weeks, meal swaps and dishes every month" },
  { feature: "custom_targets", text: "Your own calorie and macro targets" },
  { feature: "cuisines", text: "Cuisine styles and special requests" },
  { feature: "ingredient_swaps", text: "Ingredient swaps with recalculated nutrition" },
];

/** The sign-in prompt and the quota dialog, whichever is open. */
export function GateDialogs() {
  const { prompt } = useAccount();
  if (!prompt) return null;
  return prompt.kind === "sign_in" ? <SignInPrompt reason={prompt.reason} /> : <QuotaDialog message={prompt.message} quota={prompt.quota} />;
}

function SignInPrompt({ reason }: { reason: SignInReason }) {
  const { closePrompt, google, signInError, signingIn, can } = useAccount();
  // List only what is actually locked right now (flags come from /api/me), plus the bigger allowance.
  const items = UNLOCKS.filter((u) =>
    u.feature === "quota" || u.feature === "library" ? true : u.feature === "cuisines" ? !can("cuisines") || !can("special_requests") : !can(u.feature as FeatureFlag),
  );
  const lead = LEADS[reason];
  if (lead) items.sort((a, b) => Number(b.feature === lead) - Number(a.feature === lead));
  else items.push(...items.splice(items.findIndex((u) => u.feature === "library"), 1));
  return (
    <CenterModal labelledBy="sign-in-title" onClose={closePrompt} testId="sign-in-prompt" width="max-w-md">
      <div className="flex items-start justify-between gap-3 px-6 pt-5">
        <h2 id="sign-in-title" className="display text-[1.9rem] leading-tight text-ink">
          {HEADLINE[reason] ?? "Sign in to MenuGoblin"}
        </h2>
        <CloseButton onClick={closePrompt} label="Close" />
      </div>
      <div className="overflow-y-auto px-6 pb-6 pt-2">
        <p className="text-[14px] text-stone">Signing in with Google is free and unlocks:</p>
        <ul className="mt-3 space-y-1.5 text-[14px] text-ink" data-testid="sign-in-unlocks">
          {items.map((u) => (
            <li key={u.feature} className="flex gap-2">
              <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-sage" />
              {u.text}
            </li>
          ))}
        </ul>
        <p className="mt-4 rounded-md bg-sage-wash px-3 py-2 text-[13px] text-sage">Anything you&apos;ve planned stays: your current week and saved dishes move into your account.</p>
        <div className="mt-5 flex min-h-10 flex-col items-start gap-2">
          {google.ready ? (
            <GoogleButton where="prompt" size="large" />
          ) : (
            <p className="text-[13px] text-stone" data-testid="sign-in-unavailable">
              Sign-in isn&apos;t available right now. Please try again later.
            </p>
          )}
          {signingIn && (
            <p role="status" className="text-[13px] text-stone">
              Signing you in…
            </p>
          )}
          {signInError && (
            <p role="alert" className="text-[13px] text-brick" data-testid="sign-in-error">
              {signInError}
            </p>
          )}
        </div>
        <button type="button" onClick={closePrompt} className={`${btnQuiet} -ml-2.5 mt-3`}>
          Not now
        </button>
      </div>
    </CenterModal>
  );
}

function QuotaDialog({ message, quota }: { message: string; quota: { kind: keyof typeof OFFERS; resets_at: string | null } | null }) {
  const { closePrompt } = useAccount();
  const [answered, setAnswered] = useState(false);
  const offer = quota ? OFFERS[quota.kind] : null;
  const when = formatResetDate(quota?.resets_at);
  const answer = (a: "yes" | "no") => {
    if (quota) track("pay_interest", { answer: a, offer: quota.kind });
    setAnswered(true);
  };
  return (
    <CenterModal labelledBy="quota-title" onClose={closePrompt} testId="quota-dialog" width="max-w-md">
      <div className="flex items-start justify-between gap-3 px-6 pt-5">
        <h2 id="quota-title" className="display text-[1.9rem] leading-tight text-ink">
          {quota ? `You've used your ${QUOTA_LABEL[quota.kind].many}` : "You've reached your limit"}
        </h2>
        <CloseButton onClick={closePrompt} label="Close" />
      </div>
      <div className="px-6 pb-6 pt-2">
        <p className="text-[14px] text-stone">{message}</p>
        {when && (
          <p className="mt-2 text-[14px] text-ink" data-testid="quota-reset">
            More on <strong className="font-semibold">{when}</strong>.
          </p>
        )}
        {offer && (
          <div className="mt-5 rounded-md border border-line bg-canvas p-4" data-testid="pay-interest">
            {answered ? (
              <p role="status" className="text-[14px] text-ink" data-testid="pay-interest-thanks">
                Thanks, that helps us decide what to build next.
              </p>
            ) : (
              <>
                <p className="text-[14px] font-medium text-ink">{offerQuestion(offer)}</p>
                <p className="mt-1 text-[12px] text-stone">Paid packs aren&apos;t available yet. Your answer helps us decide.</p>
                <div className="mt-3 flex gap-2">
                  <button type="button" onClick={() => answer("yes")} className={btnPrimary} data-testid="pay-yes">
                    Yes, I&apos;d pay
                  </button>
                  <button type="button" onClick={() => answer("no")} className={btnSecondary} data-testid="pay-no">
                    Not now
                  </button>
                </div>
              </>
            )}
          </div>
        )}
        <button type="button" onClick={closePrompt} className={`${btnQuiet} -ml-2.5 mt-3`}>
          Close
        </button>
      </div>
    </CenterModal>
  );
}
