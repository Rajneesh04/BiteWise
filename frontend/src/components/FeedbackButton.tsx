"use client";

import { MessageSquare } from "lucide-react";
import { useState, type ReactNode } from "react";
import { track } from "@/lib/track";
import { FeedbackDialog } from "./FeedbackDialog";

/** Opens the feedback dialog from any button; records `feedback_open`. */
function useFeedbackDialog(email?: string | null, planId?: string | null) {
  const [open, setOpen] = useState(false);
  const show = () => {
    track("feedback_open");
    setOpen(true);
  };
  const dialog = open ? <FeedbackDialog email={email} planId={planId} onClose={() => setOpen(false)} /> : null;
  return { show, dialog };
}

/**
 * Feedback button. On large screens it floats bottom-right; on phones and tablets it is an
 * ordinary button where it is rendered (the page footer), so it never covers content.
 */
export function FeedbackButton({ email, planId }: { email?: string | null; planId?: string | null }) {
  const { show, dialog } = useFeedbackDialog(email, planId);
  return (
    <>
      <button
        type="button"
        onClick={show}
        data-testid="feedback-open"
        className="mx-4 mb-6 inline-flex min-h-11 self-start items-center gap-1.5 rounded-full border border-line-strong bg-surface px-4 py-2 text-[13px] font-semibold text-ink transition-colors hover:border-ink sm:mx-6 lg:fixed lg:right-5 lg:bottom-5 lg:z-40 lg:m-0 lg:min-h-0 lg:bg-surface/95 lg:px-3 lg:shadow-[0_2px_10px_rgba(28,27,24,0.12)] lg:backdrop-blur"
      >
        <MessageSquare aria-hidden className="size-4 text-terracotta-deep" />
        Feedback
      </button>
      {dialog}
    </>
  );
}

/** An inline button (e.g. on /pricing) that opens the same feedback dialog. */
export function FeedbackLink({ children, className, testId }: { children: ReactNode; className?: string; testId?: string }) {
  const { show, dialog } = useFeedbackDialog();
  return (
    <>
      <button type="button" onClick={show} className={className} data-testid={testId}>
        {children}
      </button>
      {dialog}
    </>
  );
}
