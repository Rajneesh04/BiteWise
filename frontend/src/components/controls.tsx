"use client";

import { Minus, Plus } from "lucide-react";
import type { ReactNode } from "react";

export function Section({ title, kicker, children, className = "" }: { title: string; kicker?: string; children: ReactNode; className?: string }) {
  return (
    <section className={`rounded-2xl border border-line bg-paper/90 p-4 sm:p-5 shadow-sm ${className}`}>
      <header className="mb-3 flex items-baseline justify-between gap-2">
        <h2 className="font-display text-base sm:text-lg font-semibold tracking-tight">{title}</h2>
        {kicker && <span className="text-[11px] font-medium uppercase tracking-wider text-ink-soft">{kicker}</span>}
      </header>
      {children}
    </section>
  );
}

export function Segmented<T extends string | number>({
  label,
  value,
  options,
  onChange,
  name,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  name: string;
}) {
  return (
    <fieldset>
      <legend className="mb-1.5 text-xs sm:text-sm font-semibold">{label}</legend>
      <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1.5">
        {options.map((o) => {
          const active = o.value === value;
          return (
            <button
              key={String(o.value)}
              type="button"
              role="radio"
              aria-checked={active}
              data-testid={`${name}-${o.value}`}
              onClick={() => onChange(o.value)}
              className={`rounded-full border px-3 py-1.5 text-xs sm:text-sm font-medium transition focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-carrot ${
                active ? "border-leaf bg-leaf text-white shadow-sm" : "border-line bg-white text-ink hover:border-leaf/60 hover:bg-leaf-soft/50"
              }`}
            >
              {o.label}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

export function RangeField({
  id,
  label,
  value,
  min,
  max,
  step,
  unit,
  onChange,
  disabled,
  trailing,
}: {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit: string;
  onChange: (v: number) => void;
  disabled?: boolean;
  trailing?: ReactNode;
}) {
  const fill = `${((value - min) / (max - min)) * 100}%`;
  return (
    <div className={disabled ? "opacity-60" : ""}>
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <label htmlFor={id} className="text-xs sm:text-sm font-semibold">
          {label}
        </label>
        <div className="flex items-center gap-1.5">
          {trailing}
          <output htmlFor={id} className="min-w-[4.8rem] rounded-full bg-cream-deep px-2.5 py-0.5 text-right font-display text-sm font-semibold tabular-nums" data-testid={`${id}-value`}>
            {disabled ? "—" : `${value} ${unit}`}
          </output>
        </div>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
        style={{ ["--fill" as string]: fill }}
        className="w-full"
        aria-valuetext={`${value} ${unit}`}
      />
      <div className="mt-0.5 flex justify-between text-[10px] text-ink-soft">
        <span>
          {min} {unit}
        </span>
        <span>
          {max} {unit}
        </span>
      </div>
    </div>
  );
}

export function Stepper({ label, value, min, max, onChange, id }: { label: string; value: number; min: number; max: number; onChange: (v: number) => void; id: string }) {
  return (
    <div>
      <span id={`${id}-label`} className="mb-1.5 block text-xs sm:text-sm font-semibold">
        {label}
      </span>
      <div className="inline-flex items-center gap-1 rounded-full border border-line bg-white p-0.5" role="group" aria-labelledby={`${id}-label`}>
        <button type="button" aria-label={`Fewer ${label.toLowerCase()}`} disabled={value <= min} onClick={() => onChange(value - 1)} className="grid size-7 sm:size-8 place-items-center rounded-full hover:bg-cream-deep disabled:opacity-30">
          <Minus className="size-3.5" />
        </button>
        <span className="w-8 text-center font-display text-base font-semibold tabular-nums" data-testid={`${id}-value`} aria-live="polite">
          {value}
        </span>
        <button type="button" aria-label={`More ${label.toLowerCase()}`} disabled={value >= max} onClick={() => onChange(value + 1)} className="grid size-7 sm:size-8 place-items-center rounded-full hover:bg-cream-deep disabled:opacity-30">
          <Plus className="size-3.5" />
        </button>
      </div>
    </div>
  );
}

export function Toggle({ checked, onChange, label, id }: { checked: boolean; onChange: (v: boolean) => void; label: string; id: string }) {
  return (
    <label htmlFor={id} className="inline-flex cursor-pointer select-none items-center gap-3 text-sm font-medium">
      <span className="relative inline-flex">
        <input id={id} type="checkbox" className="peer sr-only" checked={checked} onChange={(e) => onChange(e.target.checked)} />
        <span className="h-6 w-11 rounded-full bg-cream-deep transition peer-checked:bg-leaf peer-focus-visible:outline-3 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-carrot" />
        <span className="absolute left-0.5 top-0.5 size-5 rounded-full bg-white shadow transition peer-checked:translate-x-5" />
      </span>
      {label}
    </label>
  );
}
