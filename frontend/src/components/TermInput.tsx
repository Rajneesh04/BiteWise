"use client";

import { Check, Pencil, Plus, X } from "lucide-react";
import { useState } from "react";
import { addTerms, parseTerms } from "@/lib/preferences";

/** Chip-style list editor: type comma-separated terms, edit or remove chips. */
export default function TermInput({
  id,
  label,
  values,
  onChange,
  placeholder,
  tone = "pantry",
  hint,
  max,
}: {
  id: string;
  label: string;
  values: string[];
  onChange: (v: string[]) => void;
  placeholder: string;
  tone?: "pantry" | "exclude";
  hint?: string;
  /** Longest list allowed; extra terms are dropped. */
  max?: number;
}) {
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState<number | null>(null);
  const [editText, setEditText] = useState("");

  const cap = (list: string[]) => (max != null ? list.slice(0, Math.max(max, values.length)) : list);
  const full = max != null && values.length >= max;

  const commit = () => {
    if (!draft.trim()) return;
    onChange(cap(addTerms(values, draft)));
    setDraft("");
  };

  const saveEdit = (i: number) => {
    const terms = parseTerms(editText);
    const next = [...values];
    next.splice(i, 1, ...terms);
    onChange(next.filter((v, idx) => next.findIndex((o) => o.toLowerCase() === v.toLowerCase()) === idx));
    setEditing(null);
  };

  const chip = tone === "pantry" ? "bg-sage-wash text-sage border-sage/25" : "bg-brick-wash text-brick border-brick/25";

  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-[13px] font-semibold">
        {label}
      </label>
      <div className="flex gap-2">
        <input
          id={id}
          data-testid={`${id}-input`}
          value={draft}
          onChange={(e) => {
            const v = e.target.value;
            if (v.endsWith(",")) {
              onChange(cap(addTerms(values, v)));
              setDraft("");
            } else setDraft(v);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commit();
            } else if (e.key === "Backspace" && !draft && values.length) {
              onChange(values.slice(0, -1));
            }
          }}
          onBlur={commit}
          placeholder={full ? `${max} max` : placeholder}
          disabled={full}
          className="h-11 min-w-0 flex-1 rounded-md border border-line-strong bg-surface px-3 text-[15px] outline-none transition-colors placeholder:text-stone focus:border-ink disabled:bg-canvas"
          autoComplete="off"
        />
        <button type="button" onClick={commit} disabled={full} aria-label={`Add to ${label}`} className="grid size-11 shrink-0 place-items-center rounded-md bg-ink text-canvas transition-colors hover:bg-terracotta-deep disabled:opacity-40">
          <Plus className="size-4" />
        </button>
      </div>
      {hint && <p className="mt-1.5 text-[12px] text-stone">{hint}</p>}
      {values.length > 0 && (
        <ul className="mt-2.5 flex flex-wrap gap-1.5" aria-label={`${label} list`}>
          {values.map((v, i) => (
            <li key={`${v}-${i}`} className={`flex min-h-8 items-center gap-1 rounded-full border py-0.5 pl-3 pr-0.5 text-[13px] font-medium ${chip}`} data-testid={`${id}-chip`}>
              {editing === i ? (
                <>
                  <input
                    autoFocus
                    aria-label={`Edit ${v}`}
                    value={editText}
                    onChange={(e) => setEditText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        saveEdit(i);
                      } else if (e.key === "Escape") setEditing(null);
                    }}
                    className="w-24 bg-transparent text-xs outline-none"
                  />
                  <button type="button" aria-label="Save edit" onClick={() => saveEdit(i)} className="grid size-5 place-items-center rounded-full hover:bg-white/70">
                    <Check className="size-3" />
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="flex min-h-7 items-center gap-1"
                    aria-label={`Edit ${v}`}
                    onClick={() => {
                      setEditing(i);
                      setEditText(v);
                    }}
                  >
                    {v}
                    <Pencil className="size-2.5 opacity-40" />
                  </button>
                  <button type="button" aria-label={`Remove ${v}`} onClick={() => onChange(values.filter((_, idx) => idx !== i))} className="grid size-7 place-items-center rounded-full hover:bg-white/70">
                    <X className="size-3.5" />
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
