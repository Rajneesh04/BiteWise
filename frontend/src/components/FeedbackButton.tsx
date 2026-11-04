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
 * Always-visible feedback button. Bottom-right on large screens; on phones and tablets it sits
 * above the sticky "Plan my week" bar so it never covers it.
 */
export function FeedbackButton({ email, planId }: { email?: string | null; planId?: string | null }) {
  const { show, dialog } = useFeedbackDialog(email, planId);
  return (
    <>
      <button
        type="button"
        onClick={show}
        data-testid="feedback-open"
        className="fixed right-3 bottom-[calc(6.75rem+env(safe-area-inset-bottom))] z-40 inline-flex items-center gap-1.5 rounded-full border border-line-strong bg-surface/95 px-3 py-2 text-[13px] font-semibold text-ink shadow-[0_2px_10px_rgba(28,27,24,0.12)] backdrop-blur transition-colors hover:border-ink lg:right-5 lg:bottom-5"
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
