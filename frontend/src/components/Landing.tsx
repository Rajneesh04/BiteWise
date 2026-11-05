"use client";

import { ArrowRight, ChartPie, CookingPot, ListChecks } from "lucide-react";
import { SLOT_TONES } from "./InputStudio";

/** A fixed example, not live data: one day from a non-veg week at the "Stay fit" goal. */
const EXAMPLE_DAY = {
  name: "Monday",
  meals: [
    { slot: "breakfast", label: "Breakfast", name: "Paneer Bhurji", kcal: 545 },
    { slot: "lunch", label: "Lunch", name: "Shakshuka", kcal: 710 },
    { slot: "dinner", label: "Dinner", name: "Chicken Stir Fry", kcal: 698 },
  ],
  protein_g: 125,
} as const;

/** Dishes in backend/data/dishes.jsonl. */
const DISH_COUNT = 596;

const POINTS = [
  { icon: CookingPot, tone: "text-terracotta-deep", text: `${DISH_COUNT} Indian and everyday dishes` },
  { icon: ChartPie, tone: "text-sage", text: "Calories and protein per meal" },
  { icon: ListChecks, tone: "text-slate", text: "Grocery list for the whole week" },
];

/** Mobile-first first screen for new visitors (ad traffic): the promise, one button, a sample day. */
export function Landing({ onStart }: { onStart: () => void }) {
  const total = EXAMPLE_DAY.meals.reduce((a, m) => a + m.kcal, 0);
  return (
    <section data-testid="landing" aria-labelledby="landing-title" className="mx-auto w-full max-w-5xl px-5 pb-10 pt-5 sm:px-8 lg:pb-16 lg:pt-14">
      <div className="lg:grid lg:grid-cols-[1.15fr_1fr] lg:items-center lg:gap-14">
        <div>
          <h1 id="landing-title" className="display text-[2.75rem] text-ink sm:text-[3.4rem] lg:text-[4.1rem]">
            A week of Indian home meals, sized to your macros.
          </h1>
          <p className="mt-3.5 max-w-[34rem] text-[16px] leading-relaxed text-stone">
            Breakfast to dinner for 7 days, from what&apos;s in your kitchen, with a grocery list.
          </p>
          <div className="mt-6 sm:max-w-[22rem]">
            <button
              type="button"
              data-testid="landing-start"
              onClick={onStart}
              className="flex h-14 w-full items-center justify-center gap-2 rounded-[14px] bg-terracotta-deep px-6 text-[17px] font-bold text-white transition-colors hover:bg-[#9a3f1f]"
            >
              Plan my free week
              <ArrowRight aria-hidden className="size-[18px]" strokeWidth={2.2} />
            </button>
            <p className="mt-2.5 text-center text-[13px] text-stone">First week free · No sign-up</p>
          </div>
        </div>

        <figure
          aria-labelledby="landing-example"
          className="mx-[-4px] mt-7 rounded-[18px] border border-line bg-surface px-3.5 pb-1.5 pt-3.5 shadow-[0_10px_30px_rgba(28,27,24,0.06)] sm:mx-0 lg:mt-0"
        >
          <figcaption className="flex items-baseline justify-between gap-3">
            <span>
              <span id="landing-example" className="block text-[11px] font-semibold uppercase tracking-[0.08em] text-stone">
                Example day
              </span>
              <span className="display block text-[1.4rem] text-ink">{EXAMPLE_DAY.name}</span>
            </span>
            <span className="num text-[12px] text-sage">
              {total.toLocaleString("en-US")} kcal · {EXAMPLE_DAY.protein_g} g P
            </span>
          </figcaption>
          <ul className="mt-2">
            {EXAMPLE_DAY.meals.map((m) => (
              <li key={m.slot} className="flex items-center gap-2.5 border-t border-line py-2.5">
                <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: SLOT_TONES[m.slot] }} />
                <span className="min-w-0 flex-1 text-[15px] font-semibold text-ink">
                  <span className="sr-only">{m.label}: </span>
                  {m.name}
                </span>
                <span className="num text-[12px] text-stone">{m.kcal} kcal</span>
              </li>
            ))}
          </ul>
        </figure>
      </div>

      <ul className="mt-6 grid grid-cols-3 gap-2.5 sm:gap-6 lg:mt-12">
        {POINTS.map(({ icon: Icon, tone, text }) => (
          <li key={text} className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-3">
            <Icon aria-hidden className={`size-[22px] shrink-0 ${tone}`} strokeWidth={1.8} />
            <span className="text-[13px] font-semibold leading-snug text-ink sm:text-[14px]">{text}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
