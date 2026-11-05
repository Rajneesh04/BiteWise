"use client";

import { Check, Star } from "lucide-react";
import Link from "next/link";
import { useId, useState, type FormEvent } from "react";
import { CenterModal, CloseButton, btnPrimary, btnSecondary } from "./controls";

export type FeedbackCategory = "bug" | "idea" | "dish" | "other";

const CATEGORIES: { value: FeedbackCategory; label: string }[] = [
  { value: "bug", label: "Bug" },
  { value: "idea", label: "Idea" },
  { value: "dish", label: "Dish quality" },
  { value: "other", label: "Other" },
];
const RATING_WORDS = ["", "Poor", "Fair", "Good", "Very good", "Excellent"];

export const MESSAGE_MAX = 2000;
export const CONTACT_MAX = 200;

type Field = "rating" | "category" | "message" | "contact";
type Errors = Partial<Record<Field | "form", string>>;

/** Turns a failed POST /api/feedback response into text for the form. */
async function errorsFrom(res: Response): Promise<Errors> {
  let err: { code?: string; message?: string; fields?: { field: string; message: string }[]; retry_after_secs?: number } | undefined;
  try {
    err = ((await res.json()) as { error?: typeof err })?.error;
  } catch {
    /* non-JSON body */
  }
  if (res.status === 429) {
    const mins = err?.retry_after_secs ? Math.max(1, Math.ceil(err.retry_after_secs / 60)) : null;
    return { form: `You've sent several messages in the last hour, thank you. Please try again${mins ? ` in about ${mins} minute${mins === 1 ? "" : "s"}` : " later"}.` };
  }
  if (res.status === 400) {
    const out: Errors = {};
    for (const f of err?.fields ?? []) {
      const key = (["rating", "category", "message", "contact"] as const).find((k) => k === f.field);
      if (key) out[key] = friendlyField(key, f.message);
    }
    if (Object.keys(out).length === 0) out.form = "Something in the form doesn't look right. Check it and try again.";
    return out;
  }
  return { form: "We couldn't send your feedback just now. Please try again in a moment." };
}

function friendlyField(field: Field, fallback: string): string {
  switch (field) {
    case "message":
      return `Write a message of up to ${MESSAGE_MAX} characters.`;
    case "contact":
      return `Keep contact details under ${CONTACT_MAX} characters.`;
    case "category":
      return "Pick what this is about.";
    case "rating":
      return "Choose a rating from 1 to 5, or leave it blank.";
    default:
      return fallback;
  }
}

/** Feedback form in a centered modal: optional rating, category, message, optional contact. */
export function FeedbackDialog({ email, planId, onClose }: { email?: string | null; planId?: string | null; onClose: () => void }) {
  const uid = useId();
  const titleId = `${uid}-title`;
  const [rating, setRating] = useState<number | null>(null);
  const [category, setCategory] = useState<FeedbackCategory | null>(null);
  const [message, setMessage] = useState("");
  const [contact, setContact] = useState(email ?? "");
  const [errors, setErrors] = useState<Errors>({});
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const local: Errors = {};
    if (!category) local.category = "Pick what this is about.";
    if (!message.trim()) local.message = "Write a short message.";
    if (Object.keys(local).length) {
      setErrors(local);
      return;
    }
    setSending(true);
    setErrors({});
    const page = typeof window !== "undefined" ? window.location.pathname.slice(0, 200) : undefined;
    const body = {
      ...(rating ? { rating } : {}),
      category,
      message: message.trim().slice(0, MESSAGE_MAX),
      ...(contact.trim() ? { contact: contact.trim().slice(0, CONTACT_MAX) } : {}),
      ...(page ? { page } : {}),
      ...(planId ? { plan_id: planId } : {}),
    };
    try {
      const res = await fetch("/api/feedback", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        credentials: "same-origin",
      });
      if (res.ok) setSent(true);
      else setErrors(await errorsFrom(res));
    } catch {
      setErrors({ form: "We couldn't reach MenuGoblin. Check your connection and try again." });
    } finally {
      setSending(false);
    }
  };

  const err = (f: Field) =>
    errors[f] ? (
      <p id={`${uid}-${f}-error`} className="mt-1.5 text-[12px] font-medium text-brick">
        {errors[f]}
      </p>
    ) : null;
  const describedBy = (f: Field, extra?: string) => [errors[f] ? `${uid}-${f}-error` : null, extra].filter(Boolean).join(" ") || undefined;

  return (
    <CenterModal labelledBy={titleId} onClose={onClose} testId="feedback-dialog" width="max-w-lg">
      <div className="flex items-start justify-between gap-4 border-b border-line px-5 py-4 sm:px-6">
        <div>
          <p className="text-[13px] font-medium text-stone">Tell us what you think</p>
          <h2 id={titleId} className="display text-[1.9rem] text-ink">
            Feedback
          </h2>
        </div>
        <CloseButton onClick={onClose} label="Close feedback" />
      </div>

      {sent ? (
        <div className="px-5 py-8 sm:px-6" role="status" data-testid="feedback-sent">
          <span aria-hidden className="grid size-10 place-items-center rounded-full bg-sage-wash text-sage">
            <Check className="size-5" />
          </span>
          <p className="display mt-4 text-[1.6rem] text-ink">Thank you, that helps.</p>
          <p className="mt-2 text-[14px] leading-relaxed text-stone">
            We read every message. {contact.trim() ? "If it needs a reply, we'll use the contact details you gave." : "Add contact details next time if you'd like a reply."}
          </p>
          <button type="button" onClick={onClose} className={`${btnSecondary} mt-6`}>
            Close
          </button>
        </div>
      ) : (
        <form onSubmit={submit} noValidate className="flex-1 space-y-5 overflow-y-auto px-5 py-5 scroll-quiet sm:px-6">
          <fieldset aria-describedby={describedBy("rating")}>
            <legend className="text-[13px] font-semibold text-ink">
              How is MenuGoblin so far? <span className="font-normal text-stone">(optional)</span>
            </legend>
            <div className="mt-2 flex items-center gap-1">
              {[1, 2, 3, 4, 5].map((n) => {
                const on = rating != null && n <= rating;
                return (
                  <label key={n} className="relative grid size-10 cursor-pointer place-items-center rounded-md hover:bg-line/50 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-terracotta">
                    <input
                      type="radio"
                      name={`${uid}-rating`}
                      value={n}
                      checked={rating === n}
                      onChange={() => setRating(n)}
                      className="peer sr-only"
                      data-testid={`feedback-rating-${n}`}
                    />
                    <Star aria-hidden className={`size-6 ${on ? "fill-ochre text-ochre-ink" : "text-line-strong"}`} />
                    <span className="sr-only">
                      {n} of 5, {RATING_WORDS[n]}
                    </span>
                  </label>
                );
              })}
              <span className="ml-2 text-[12px] text-stone" aria-hidden>
                {rating ? RATING_WORDS[rating] : ""}
              </span>
              {rating != null && (
                <button type="button" onClick={() => setRating(null)} className="ml-auto text-[12px] font-medium text-stone underline underline-offset-2 hover:text-ink">
                  Clear rating
                </button>
              )}
            </div>
            {err("rating")}
          </fieldset>

          <fieldset aria-describedby={describedBy("category")}>
            <legend className="text-[13px] font-semibold text-ink">What is it about?</legend>
            <div className="mt-2 flex flex-wrap gap-2">
              {CATEGORIES.map((c) => (
                <label
                  key={c.value}
                  className={`cursor-pointer rounded-full border px-3 py-1.5 text-[13px] font-medium transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-terracotta ${
                    category === c.value ? "border-terracotta bg-terracotta-wash text-terracotta-deep" : "border-line-strong bg-surface text-ink hover:border-ink"
                  }`}
                >
                  <input
                    type="radio"
                    name={`${uid}-category`}
                    value={c.value}
                    checked={category === c.value}
                    onChange={() => setCategory(c.value)}
                    className="sr-only"
                    data-testid={`feedback-category-${c.value}`}
                  />
                  {c.label}
                </label>
              ))}
            </div>
            {err("category")}
          </fieldset>

          <div>
            <div className="flex items-baseline justify-between gap-3">
              <label htmlFor={`${uid}-message`} className="text-[13px] font-semibold text-ink">
                Message
              </label>
              <span id={`${uid}-count`} className={`num text-[11px] ${message.length > MESSAGE_MAX - 100 ? "text-brick" : "text-stone"}`}>
                {message.length} / {MESSAGE_MAX}
              </span>
            </div>
            <textarea
              id={`${uid}-message`}
              data-testid="feedback-message"
              value={message}
              onChange={(e) => setMessage(e.target.value.slice(0, MESSAGE_MAX))}
              maxLength={MESSAGE_MAX}
              rows={5}
              required
              aria-required="true"
              aria-invalid={errors.message ? true : undefined}
              aria-describedby={describedBy("message", `${uid}-count`)}
              placeholder="What worked, what didn't, what you'd like to see…"
              className="mt-1.5 w-full resize-y rounded-md border border-line-strong bg-surface px-3 py-2 text-[14px] leading-relaxed text-ink outline-none placeholder:text-stone/80 focus:border-ink"
            />
            {err("message")}
          </div>

          <div>
            <label htmlFor={`${uid}-contact`} className="text-[13px] font-semibold text-ink">
              Email or contact for a reply <span className="font-normal text-stone">(optional)</span>
            </label>
            <input
              id={`${uid}-contact`}
              data-testid="feedback-contact"
              type="text"
              inputMode="email"
              autoComplete="email"
              value={contact}
              onChange={(e) => setContact(e.target.value.slice(0, CONTACT_MAX))}
              maxLength={CONTACT_MAX}
              aria-invalid={errors.contact ? true : undefined}
              aria-describedby={describedBy("contact")}
              className="mt-1.5 w-full rounded-md border border-line-strong bg-surface px-3 py-2 text-[14px] text-ink outline-none focus:border-ink"
            />
            {err("contact")}
          </div>

          {errors.form && (
            <p role="alert" className="rounded-md border border-brick/30 bg-brick-wash px-3.5 py-2.5 text-[13px] text-brick" data-testid="feedback-error">
              {errors.form}
            </p>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            <button type="button" onClick={onClose} className={btnSecondary}>
              Cancel
            </button>
            <button type="submit" disabled={sending} className={btnPrimary} data-testid="feedback-submit">
              {sending ? "Sending…" : "Send feedback"}
            </button>
          </div>
          <p className="text-[11px] leading-relaxed text-stone">
            Please don&apos;t include health records or payment details. See the{" "}
            <Link href="/privacy" className="underline underline-offset-2 hover:text-ink">
              privacy policy
            </Link>
            .
          </p>
        </form>
      )}
    </CenterModal>
  );
}
