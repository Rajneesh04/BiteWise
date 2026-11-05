"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Notice, Segmented, btnSecondary } from "../controls";
import { BarChart, CHART_COLORS } from "./BarChart";

// Shapes from docs/freemium.md §5–6. Every number is read defensively (missing → 0).
interface Daily {
  date: string;
  visitors: number;
  new_guests: number;
  sign_ups: number;
  active_members: number;
  weeks_guest: number;
  weeks_member: number;
  meal_swaps: number;
  dishes: number;
  quota_hits: number;
  paywall_views: number;
  feedback: number;
}
export interface Summary {
  generated_at?: string;
  days?: number;
  totals?: Partial<Record<"visitors" | "guests" | "members" | "weeks" | "meal_swaps" | "dishes" | "feedback", number>>;
  daily?: Partial<Daily>[];
  funnel?: Partial<Record<"visited" | "first_week" | "hit_guest_limit" | "signed_up" | "second_week", number>>;
  retention?: Partial<Record<"signups" | "returned_d1" | "returned_d7", number>>;
  pay_interest?: Partial<Record<"yes" | "no", number>>;
  quota_hits_by_kind?: Record<string, number>;
  events_by_name?: Record<string, number>;
}
export interface FeedbackItem {
  id: number;
  ts: string;
  rating?: number | null;
  category: string;
  message: string;
  contact?: string | null;
  page?: string | null;
  plan_id?: string | null;
  who?: "member" | "guest";
  email?: string | null;
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const fmt = (v: unknown) => num(v).toLocaleString("en-IN");
const pct = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : "–");

const DAY_LABEL = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
const TS_LABEL = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });
const dayLabel = (d: string) => {
  const t = Date.parse(`${d}T00:00:00Z`);
  return Number.isNaN(t) ? d : DAY_LABEL.format(t);
};
const tsLabel = (ts: string) => {
  const t = Date.parse(ts);
  return Number.isNaN(t) ? ts : TS_LABEL.format(t);
};

const CATEGORY_LABEL: Record<string, string> = { bug: "Bug", idea: "Idea", dish: "Dish quality", other: "Other" };
const KIND_LABEL: Record<string, string> = { week: "Weeks", meal_swap: "Meal swaps", dish: "Dish ideas", substitution: "Substitutions" };

type Load<T> = { kind: "loading" } | { kind: "notfound" } | { kind: "error"; message: string } | { kind: "ready"; data: T };

async function getJson<T>(url: string): Promise<{ status: number; data: T | null }> {
  const res = await fetch(url, { credentials: "same-origin", cache: "no-store", headers: { accept: "application/json" } });
  if (!res.ok) return { status: res.status, data: null };
  return { status: res.status, data: (await res.json()) as T };
}

function AdminNotFound() {
  return (
    <main className="mx-auto flex min-h-[60vh] max-w-xl flex-col justify-center px-6" data-testid="admin-not-found">
      <h1 className="display text-[2.6rem]">Not found</h1>
      <p className="mt-3 text-[14px] text-stone">
        That page isn&apos;t on the menu.{" "}
        <Link href="/" className="underline underline-offset-2">
          Back to MenuGoblin
        </Link>
      </p>
    </main>
  );
}

function Section({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  const id = `admin-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
  return (
    <section aria-labelledby={id} className="mt-10">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id={id} className="display text-[1.6rem] text-ink">
          {title}
        </h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

function Tile({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="rounded-lg border border-line bg-surface px-4 py-3">
      <dt className="text-[12px] font-medium text-stone">{label}</dt>
      <dd className="mt-1 text-[1.6rem] font-semibold leading-tight text-ink">{value}</dd>
      {sub && <dd className="mt-0.5 text-[12px] text-stone">{sub}</dd>}
    </div>
  );
}

/** Horizontal bars for a ranked list (one series, one color); values printed at the bar end. */
function RankBars({ rows, testId, caption }: { rows: { label: string; value: number; sub?: string }[]; testId?: string; caption: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <table className="w-full border-collapse text-[13px]" data-testid={testId}>
      <caption className="sr-only">{caption}</caption>
      <tbody>
        {rows.map((r) => (
          <tr key={r.label}>
            <th scope="row" className="w-[38%] py-1.5 pr-3 text-left align-middle font-medium text-ink">
              {r.label}
            </th>
            <td className="py-1.5 align-middle">
              <div className="flex items-center gap-2">
                <div className="h-3 min-w-0 flex-1" aria-hidden>
                  <div className="h-full rounded-r-[4px]" style={{ width: `${(r.value / max) * 100}%`, minWidth: r.value > 0 ? 2 : 0, background: CHART_COLORS.terracotta }} />
                </div>
                <span className="num w-20 shrink-0 text-right text-ink">
                  {r.value.toLocaleString("en-IN")}
                  {r.sub && <span className="ml-1 text-stone">{r.sub}</span>}
                </span>
              </div>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

type FeedbackPage = { items?: FeedbackItem[]; next_before?: number | null };

async function fetchFeedback(before: number | null): Promise<FeedbackPage> {
  const { status, data } = await getJson<FeedbackPage>(`/api/admin/feedback?limit=50${before != null ? `&before=${encodeURIComponent(before)}` : ""}`);
  if (!data) throw new Error(`feedback ${status}`);
  return data;
}

function FeedbackList() {
  const [items, setItems] = useState<FeedbackItem[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [state, setState] = useState<"loading" | "idle" | "error">("loading");

  const apply = useCallback((before: number | null, data: FeedbackPage) => {
    setItems((prev) => (before == null ? (data.items ?? []) : [...prev, ...(data.items ?? [])]));
    setNext(data.next_before ?? null);
    setState("idle");
  }, []);

  useEffect(() => {
    let live = true;
    fetchFeedback(null)
      .then((data) => live && apply(null, data))
      .catch(() => live && setState("error"));
    return () => {
      live = false;
    };
  }, [apply]);

  const load = (before: number | null) => {
    setState("loading");
    fetchFeedback(before)
      .then((data) => apply(before, data))
      .catch(() => setState("error"));
  };

  return (
    <div data-testid="admin-feedback">
      {items.length === 0 && state === "idle" && <p className="text-[13px] text-stone">No feedback yet.</p>}
      <ul className="grid gap-2">
        {items.map((f) => (
          <li key={f.id} className="rounded-lg border border-line bg-surface p-4" data-testid="admin-feedback-item">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-stone">
              <span className="rounded-full border border-line-strong px-2 py-0.5 font-semibold text-ink">{CATEGORY_LABEL[f.category] ?? f.category}</span>
              {f.rating ? <span className="num">Rating {f.rating}/5</span> : null}
              <span className="num">{tsLabel(f.ts)}</span>
              <span>{f.who === "member" ? (f.email ?? "Member") : "Guest"}</span>
              {f.page && <span className="num break-all">{f.page}</span>}
            </div>
            <p className="mt-2 whitespace-pre-wrap break-words text-[14px] leading-relaxed text-ink">{f.message}</p>
            {(f.contact || f.plan_id) && (
              <p className="num mt-2 break-all text-[12px] text-stone">
                {f.contact && <>Contact: {f.contact}</>}
                {f.contact && f.plan_id && " · "}
                {f.plan_id && <>Plan {f.plan_id}</>}
              </p>
            )}
          </li>
        ))}
      </ul>
      {state === "error" && (
        <div className="mt-3">
          <Notice tone="error">Couldn&apos;t load feedback.</Notice>
        </div>
      )}
      <div className="mt-3">
        {state === "loading" ? (
          <p className="text-[13px] text-stone" role="status">
            Loading feedback…
          </p>
        ) : next != null || state === "error" ? (
          <button type="button" className={btnSecondary} onClick={() => {
              setState("loading");
              void load(state === "error" && items.length === 0 ? null : next);
            }} data-testid="admin-feedback-more">
            {state === "error" ? "Try again" : "Load more"}
          </button>
        ) : null}
      </div>
    </div>
  );
}

const RANGES = [
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
] as const;
type Range = (typeof RANGES)[number]["value"];

/** /admin: product metrics and recent feedback. The backend answers 404 for anyone but admins. */
export default function AdminDashboard() {
  const [days, setDays] = useState<Range>("30");
  const [summary, setSummary] = useState<Load<Summary>>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    getJson<Summary>(`/api/admin/summary?days=${days}`)
      .then(({ status, data }) => {
        if (!live) return;
        if (status === 404 || status === 401 || status === 403) setSummary({ kind: "notfound" });
        else if (!data) setSummary({ kind: "error", message: `The metrics request failed (${status}).` });
        else setSummary({ kind: "ready", data });
      })
      .catch(() => live && setSummary({ kind: "error", message: "Couldn't reach the server." }));
    return () => {
      live = false;
    };
  }, [days, attempt]);

  if (summary.kind === "notfound") return <AdminNotFound />;

  const s = summary.kind === "ready" ? summary.data : null;
  const daily = (s?.daily ?? []).map((d) => ({ ...d, date: String(d.date ?? "") }));
  const labels = daily.map((d) => dayLabel(d.date));
  const t = s?.totals ?? {};
  const f = s?.funnel ?? {};
  const r = s?.retention ?? {};
  const pay = s?.pay_interest ?? {};
  const funnel = [
    { label: "Visited", value: num(f.visited) },
    { label: "Planned a first week", value: num(f.first_week) },
    { label: "Hit a guest limit", value: num(f.hit_guest_limit) },
    { label: "Signed up", value: num(f.signed_up) },
    { label: "Planned a week after sign-up", value: num(f.second_week) },
  ];
  const payYes = num(pay.yes);
  const payNo = num(pay.no);
  const quota = Object.entries(s?.quota_hits_by_kind ?? {}).map(([k, v]) => ({ label: KIND_LABEL[k] ?? k, value: num(v) }));
  const events = Object.entries(s?.events_by_name ?? {})
    .map(([k, v]) => ({ label: k, value: num(v) }))
    .sort((a, b) => b.value - a.value);

  return (
    <div className="flex min-h-screen flex-col">
      <header className="flex h-14 items-center justify-between gap-3 border-b border-line bg-canvas px-4 sm:px-6">
        <Link href="/" className="display text-[1.7rem] leading-none text-ink">
          MenuGoblin
        </Link>
        <span className="text-[13px] font-semibold text-stone">Admin</span>
      </header>
      <main className="mx-auto w-full max-w-5xl flex-1 px-4 pb-16 pt-8 sm:px-6" data-testid="admin-dashboard">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="display text-[2.6rem] leading-none text-ink">Metrics</h1>
            <p className="num mt-2 text-[12px] text-stone">
              {s?.generated_at ? `Generated ${tsLabel(s.generated_at)} IST` : summary.kind === "loading" ? "Loading…" : ""}
            </p>
          </div>
          <div className="w-full sm:w-72">
            <Segmented
              label="Date range"
              name="admin-range"
              value={days}
              options={RANGES.map((o) => ({ value: o.value, label: o.label }))}
              onChange={(v) => {
                setSummary({ kind: "loading" });
                setDays(v);
              }}
            />
          </div>
        </div>

        {summary.kind === "error" && (
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <Notice tone="error">{summary.message}</Notice>
            <button
              type="button"
              className={btnSecondary}
              onClick={() => {
                setSummary({ kind: "loading" });
                setAttempt((a) => a + 1);
              }}
            >
              Try again
            </button>
          </div>
        )}
        {summary.kind === "loading" && (
          <p className="mt-6 text-[13px] text-stone" role="status">
            Loading metrics…
          </p>
        )}

        {s && (
          <>
            <Section title="Totals">
              <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7" data-testid="admin-totals">
                <Tile label="Visitors" value={fmt(t.visitors)} />
                <Tile label="Guests" value={fmt(t.guests)} />
                <Tile label="Members" value={fmt(t.members)} />
                <Tile label="Weeks" value={fmt(t.weeks)} />
                <Tile label="Meal swaps" value={fmt(t.meal_swaps)} />
                <Tile label="Dish ideas" value={fmt(t.dishes)} />
                <Tile label="Feedback" value={fmt(t.feedback)} />
              </dl>
            </Section>

            <Section title="Daily">
              <div className="grid gap-3 lg:grid-cols-3">
                <BarChart title="Visitors per day" labels={labels} series={[{ key: "visitors", label: "Visitors", color: CHART_COLORS.terracotta, values: daily.map((d) => num(d.visitors)) }]} testId="chart-visitors" />
                <BarChart
                  title="Weeks planned per day"
                  labels={labels}
                  series={[
                    { key: "guest", label: "Guest", color: CHART_COLORS.blue, values: daily.map((d) => num(d.weeks_guest)) },
                    { key: "member", label: "Member", color: CHART_COLORS.terracotta, values: daily.map((d) => num(d.weeks_member)) },
                  ]}
                  testId="chart-weeks"
                />
                <BarChart title="Sign-ups per day" labels={labels} series={[{ key: "sign_ups", label: "Sign-ups", color: CHART_COLORS.terracotta, values: daily.map((d) => num(d.sign_ups)) }]} testId="chart-signups" />
              </div>
              <div className="mt-3 max-h-[28rem] overflow-auto rounded-lg border border-line bg-surface scroll-quiet" tabIndex={0} role="region" aria-label="Daily numbers">
                <table className="w-full min-w-[52rem] border-collapse text-right text-[12px]" data-testid="admin-daily">
                  <caption className="sr-only">Daily numbers, newest first</caption>
                  <thead className="sticky top-0 bg-surface">
                    <tr className="border-b border-line text-stone">
                      {["Date", "Visitors", "New guests", "Sign-ups", "Active members", "Weeks (guest)", "Weeks (member)", "Meal swaps", "Dishes", "Quota hits", "Paywall views", "Feedback"].map((h, i) => (
                        <th key={h} scope="col" className={`px-3 py-2 font-semibold ${i === 0 ? "text-left" : ""}`}>
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="num">
                    {[...daily].reverse().map((d) => (
                      <tr key={d.date} className="border-b border-line last:border-b-0">
                        <th scope="row" className="whitespace-nowrap px-3 py-1.5 text-left font-medium text-ink">
                          {dayLabel(d.date)}
                        </th>
                        {(["visitors", "new_guests", "sign_ups", "active_members", "weeks_guest", "weeks_member", "meal_swaps", "dishes", "quota_hits", "paywall_views", "feedback"] as const).map((k) => (
                          <td key={k} className="px-3 py-1.5 text-ink">
                            {fmt(d[k])}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Section>

            <div className="grid gap-x-8 lg:grid-cols-2">
              <Section title="Funnel">
                <table className="w-full border-collapse text-[13px]" data-testid="admin-funnel">
                  <caption className="sr-only">Distinct visitors at each step, with conversion from the previous step and from visit</caption>
                  <thead>
                    <tr className="border-b border-line text-[12px] text-stone">
                      <th scope="col" className="py-2 pr-3 text-left font-semibold">
                        Step
                      </th>
                      <th scope="col" className="py-2 text-right font-semibold">
                        People
                      </th>
                      <th scope="col" className="py-2 pl-3 text-right font-semibold">
                        From previous
                      </th>
                      <th scope="col" className="py-2 pl-3 text-right font-semibold">
                        From visit
                      </th>
                    </tr>
                  </thead>
                  <tbody className="num">
                    {funnel.map((step, i) => (
                      <tr key={step.label} className="border-b border-line last:border-b-0">
                        <th scope="row" className="py-2 pr-3 text-left font-sans font-medium text-ink">
                          {step.label}
                          <div className="mt-1 h-1.5 rounded-r-[4px] bg-line" aria-hidden>
                            <div className="h-full rounded-r-[4px]" style={{ width: `${funnel[0].value ? (step.value / funnel[0].value) * 100 : 0}%`, background: CHART_COLORS.terracotta }} />
                          </div>
                        </th>
                        <td className="py-2 text-right text-ink">{step.value.toLocaleString("en-IN")}</td>
                        <td className="py-2 pl-3 text-right text-stone">{i === 0 ? "–" : pct(step.value, funnel[i - 1].value)}</td>
                        <td className="py-2 pl-3 text-right text-stone">{i === 0 ? "–" : pct(step.value, funnel[0].value)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Section>

              <Section title="Retention">
                <dl className="grid grid-cols-3 gap-2" data-testid="admin-retention">
                  <Tile label="Sign-ups" value={fmt(r.signups)} sub="in this range" />
                  <Tile label="Back after 1 day" value={pct(num(r.returned_d1), num(r.signups))} sub={`${fmt(r.returned_d1)} people`} />
                  <Tile label="Back after 7 days" value={pct(num(r.returned_d7), num(r.signups))} sub={`${fmt(r.returned_d7)} people`} />
                </dl>
              </Section>

              <Section title="Would pay">
                <dl className="grid grid-cols-3 gap-2" data-testid="admin-pay">
                  <Tile label="Yes" value={fmt(payYes)} />
                  <Tile label="Not now" value={fmt(payNo)} />
                  <Tile label="Share yes" value={pct(payYes, payYes + payNo)} />
                </dl>
              </Section>

              <Section title="Quota hits">
                {quota.length ? <RankBars rows={quota} testId="admin-quota" caption="Quota hits by kind" /> : <p className="text-[13px] text-stone">None in this range.</p>}
              </Section>
            </div>

            <Section title="Events">
              {events.length ? <RankBars rows={events} testId="admin-events" caption="Events by name" /> : <p className="text-[13px] text-stone">No events in this range.</p>}
            </Section>
          </>
        )}

        {summary.kind === "ready" && (
          <Section title="Recent feedback">
            <FeedbackList />
          </Section>
        )}
      </main>
    </div>
  );
}
