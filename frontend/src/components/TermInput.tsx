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
  tone = "leaf",
  hint,
}: {
  id: string;
  label: string;
  values: string[];
  onChange: (v: string[]) => void;
  placeholder: string;
  tone?: "leaf" | "tomato";
  hint?: string;
}) {
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState<number | null>(null);
  const [editText, setEditText] = useState("");

  const commit = () => {
    if (!draft.trim()) return;
    onChange(addTerms(values, draft));
    setDraft("");
  };

  const saveEdit = (i: number) => {
    const terms = parseTerms(editText);
    const next = [...values];
    next.splice(i, 1, ...terms);
    onChange(next.filter((v, idx) => next.findIndex((o) => o.toLowerCase() === v.toLowerCase()) === idx));
    setEditing(null);
  };

  const chip = tone === "leaf" ? "bg-leaf-soft text-leaf-dark border-leaf/25" : "bg-tomato-soft text-tomato border-tomato/25";

  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-xs sm:text-sm font-semibold">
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
              onChange(addTerms(values, v));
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
          placeholder={placeholder}
          className="min-w-0 flex-1 rounded-xl border border-line bg-white px-3.5 py-2 text-sm outline-none transition placeholder:text-ink-soft/60 focus:border-leaf focus:ring-3 focus:ring-leaf/15"
          autoComplete="off"
        />
        <button type="button" onClick={commit} aria-label={`Add to ${label}`} className="grid size-9 sm:size-10 shrink-0 place-items-center rounded-xl bg-ink text-cream transition hover:bg-leaf-dark">
          <Plus className="size-4" />
        </button>
      </div>
      {hint && <p className="mt-1 text-[11px] text-ink-soft">{hint}</p>}
      {values.length > 0 && (
        <ul className="mt-2.5 flex flex-wrap gap-1.5" aria-label={`${label} list`}>
          {values.map((v, i) => (
            <li key={`${v}-${i}`} className={`flex items-center gap-1 rounded-full border py-0.5 pl-2.5 pr-1 text-xs font-medium ${chip}`} data-testid={`${id}-chip`}>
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
                    className="flex items-center gap-1"
                    aria-label={`Edit ${v}`}
                    onClick={() => {
                      setEditing(i);
                      setEditText(v);
                    }}
                  >
                    {v}
                    <Pencil className="size-2.5 opacity-40" />
                  </button>
                  <button type="button" aria-label={`Remove ${v}`} onClick={() => onChange(values.filter((_, idx) => idx !== i))} className="grid size-5 place-items-center rounded-full hover:bg-white/70">
                    <X className="size-3" />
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
