"use client";

import { Minus, Plus } from "lucide-react";
import type { ReactNode } from "react";

export function Section({ title, kicker, children, className = "" }: { title: string; kicker?: string; children: ReactNode; className?: string }) {
  return (
    <section className={`rounded-[var(--radius-card)] border border-line bg-paper/90 p-5 shadow-[var(--shadow-card)] sm:p-6 ${className}`}>
      <header className="mb-4 flex items-baseline justify-between gap-3">
        <h2 className="font-display text-xl font-semibold tracking-tight">{title}</h2>
        {kicker && <span className="text-xs font-medium uppercase tracking-wider text-ink-soft">{kicker}</span>}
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
      <legend className="mb-2 text-sm font-semibold">{label}</legend>
      <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-2">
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
              className={`rounded-full border px-4 py-2 text-sm font-medium transition focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-carrot ${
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
      <div className="mb-2 flex items-center justify-between gap-3">
        <label htmlFor={id} className="text-sm font-semibold">
          {label}
        </label>
        <div className="flex items-center gap-2">
          {trailing}
          <output htmlFor={id} className="min-w-[5.5rem] rounded-full bg-cream-deep px-3 py-1 text-right font-display text-base font-semibold tabular-nums" data-testid={`${id}-value`}>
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
      <div className="mt-1 flex justify-between text-[11px] text-ink-soft">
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
      <span id={`${id}-label`} className="mb-2 block text-sm font-semibold">
        {label}
      </span>
      <div className="inline-flex items-center gap-1 rounded-full border border-line bg-white p-1" role="group" aria-labelledby={`${id}-label`}>
        <button type="button" aria-label={`Fewer ${label.toLowerCase()}`} disabled={value <= min} onClick={() => onChange(value - 1)} className="grid size-9 place-items-center rounded-full hover:bg-cream-deep disabled:opacity-30">
          <Minus className="size-4" />
        </button>
        <span className="w-10 text-center font-display text-lg font-semibold tabular-nums" data-testid={`${id}-value`} aria-live="polite">
          {value}
        </span>
        <button type="button" aria-label={`More ${label.toLowerCase()}`} disabled={value >= max} onClick={() => onChange(value + 1)} className="grid size-9 place-items-center rounded-full hover:bg-cream-deep disabled:opacity-30">
          <Plus className="size-4" />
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
