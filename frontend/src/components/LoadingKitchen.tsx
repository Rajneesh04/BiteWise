"use client";

import { useEffect, useState } from "react";
import Goblin from "./Goblin";

const MESSAGES = [
  "Consulting the BiteWise kitchen…",
  "Balancing your macros…",
  "Raiding the spice rack…",
  "Checking every ingredient against your exclusions…",
  "Weighing things in grams, very seriously…",
  "Taste-testing (theoretically)…",
];

export default function LoadingKitchen() {
  const [i, setI] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setI((n) => (n + 1) % MESSAGES.length), 1600);
    return () => clearInterval(t);
  }, []);
  return (
    <div role="status" aria-live="polite" data-testid="loading">
      <div className="mb-8 flex flex-col items-center gap-3 text-center">
        <Goblin className="size-24 animate-wobble" mood="think" />
        <p className="font-display text-2xl font-semibold">{MESSAGES[i]}</p>
      </div>
      <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-3" aria-hidden>
        {[0, 1, 2].map((k) => (
          <div key={k} className="overflow-hidden rounded-[var(--radius-card)] border border-line bg-paper">
            <div className="skeleton aspect-[16/10]" />
            <div className="space-y-3 p-5">
              <div className="skeleton h-6 w-3/4 rounded-full" />
              <div className="skeleton h-4 w-full rounded-full" />
              <div className="grid grid-cols-4 gap-2">
                {[0, 1, 2, 3].map((n) => (
                  <div key={n} className="skeleton h-12 rounded-2xl" />
                ))}
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
