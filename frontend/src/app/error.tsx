"use client";

import { useEffect } from "react";

export default function Error({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  const digest = error instanceof Error ? (error as Error & { digest?: string }).digest : undefined;
  return (
    <main className="mx-auto flex min-h-[60vh] max-w-xl flex-col justify-center px-6">
      <h1 className="display text-[2.6rem]">Something went wrong in the kitchen.</h1>
      <p className="mt-3 text-[14px] text-stone">
        This page hit an unexpected problem. Try again, or reload the page. If it keeps happening, let us know with the Feedback button.
        {digest && <span className="num ml-1 text-[12px]">Reference {digest}</span>}
      </p>
      <div className="mt-6">
        <button
          type="button"
          onClick={() => retry()}
          className="inline-flex items-center rounded-md bg-terracotta-deep px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#9a3f1f]"
        >
          Try again
        </button>
      </div>
    </main>
  );
}
