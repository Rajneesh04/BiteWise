"use client";

import { useEffect } from "react";

export default function Error({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <main className="mx-auto flex min-h-[60vh] max-w-xl flex-col justify-center px-6">
      <h1 className="display text-[2.6rem]">Something went wrong in the kitchen.</h1>
      <p className="mt-3 text-[14px] text-stone">
        Your inputs and saved plans are stored in this browser and are still there. Try again, or reload the page.
        {error.digest && <span className="num ml-1 text-[12px]">Reference {error.digest}</span>}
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
