"use client";

import { useEffect, useId, useRef, useState } from "react";

export interface Series {
  key: string;
  label: string;
  color: string;
  values: number[];
}

/** Validated (dataviz validate_palette.js, light surface #fff): both pass CVD and contrast checks. */
export const CHART_COLORS = { blue: "#2f6f9f", terracotta: "#c85a32" } as const;

const PLOT_H = 140;
const AXIS_W = 34;
const X_AXIS_H = 20;
const GRID = "#e6e2d8";
const AXIS_TEXT = "#6e6a63";

/** A clean axis maximum (1, 2, 2.5, 5 × 10^n) at or above `v`. */
export function niceMax(v: number): number {
  if (!(v > 0)) return 1;
  const pow = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * pow >= v) return Math.max(1, m * pow);
  return 10 * pow;
}

const compact = (n: number) => (n >= 10_000 ? `${Math.round(n / 1000)}K` : n.toLocaleString("en-IN"));

/** Rect with a rounded data end (top) and a square baseline. */
function barPath(x: number, y: number, w: number, h: number): string {
  if (h <= 0 || w <= 0) return "";
  const r = Math.min(4, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.floor(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

/**
 * Column chart over days: one series, or two side by side. Hovering a day shows its values above
 * the plot; the daily table on the same page is the full table view.
 */
export function BarChart({ title, labels, series, testId }: { title: string; labels: string[]; series: Series[]; testId?: string }) {
  const uid = useId();
  const [wrapRef, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const n = labels.length;
  const max = niceMax(Math.max(0, ...series.flatMap((s) => s.values)));
  const plotW = Math.max(0, width - AXIS_W);
  const band = n ? plotW / n : 0;
  const groupGap = series.length > 1 ? 2 : 0;
  const barW = Math.max(1, Math.min(24, (band * 0.72 - groupGap * (series.length - 1)) / series.length));
  const groupW = barW * series.length + groupGap * (series.length - 1);
  const y = (v: number) => PLOT_H - (v / max) * PLOT_H;
  const totals = series.map((s) => s.values.reduce((a, b) => a + b, 0));
  const shown = hover ?? n - 1;
  const xTicks = n <= 1 ? [0] : [0, Math.floor((n - 1) / 2), n - 1];

  return (
    <figure className="rounded-lg border border-line bg-surface p-4" data-testid={testId}>
      <figcaption className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <span id={`${uid}-title`} className="text-[13px] font-semibold text-ink">
          {title}
        </span>
        {series.length > 1 && (
          <span className="flex flex-wrap gap-3 text-[12px] text-stone" aria-hidden>
            {series.map((s) => (
              <span key={s.key} className="inline-flex items-center gap-1.5">
                <span className="inline-block size-2.5 rounded-[2px]" style={{ background: s.color }} />
                {s.label}
              </span>
            ))}
          </span>
        )}
      </figcaption>
      <p className="num mt-1 min-h-[1.25rem] text-[12px] text-stone" aria-hidden>
        {n > 0 && (
          <>
            <span className="text-ink">{labels[shown]}</span>
            {series.map((s) => (
              <span key={s.key} className="ml-3">
                {series.length > 1 && `${s.label} `}
                <strong className="font-semibold text-ink">{(s.values[shown] ?? 0).toLocaleString("en-IN")}</strong>
              </span>
            ))}
          </>
        )}
      </p>
      <div ref={wrapRef} className="mt-1 w-full">
        {width > 0 && (
          <svg
            width={width}
            height={PLOT_H + X_AXIS_H}
            role="img"
            aria-labelledby={`${uid}-title ${uid}-desc`}
            onPointerLeave={() => setHover(null)}
            className="block overflow-visible"
          >
            <desc id={`${uid}-desc`}>
              {`${n} days. ${series.map((s, i) => `${s.label}: ${totals[i]} in total`).join("; ")}. Daily values are in the table below.`}
            </desc>
            {[0, max / 2, max].map((t) => (
              <g key={t}>
                <line x1={AXIS_W} x2={width} y1={y(t)} y2={y(t)} stroke={GRID} strokeWidth={1} shapeRendering="crispEdges" />
                <text x={AXIS_W - 6} y={y(t)} dy="0.32em" textAnchor="end" fontSize={11} fill={AXIS_TEXT} className="num">
                  {compact(t)}
                </text>
              </g>
            ))}
            {labels.map((label, i) => {
              const x0 = AXIS_W + i * band + (band - groupW) / 2;
              return (
                <g key={label}>
                  {series.map((s, k) => {
                    const v = s.values[i] ?? 0;
                    return <path key={s.key} d={barPath(x0 + k * (barW + groupGap), y(v), barW, PLOT_H - y(v))} fill={s.color} opacity={hover == null || hover === i ? 1 : 0.55} />;
                  })}
                  <rect x={AXIS_W + i * band} y={0} width={band} height={PLOT_H} fill="transparent" onPointerEnter={() => setHover(i)} onPointerDown={() => setHover(i)} />
                </g>
              );
            })}
            {xTicks.map((i) => (
              <text
                key={i}
                x={n > 1 && i === 0 ? AXIS_W : n > 1 && i === n - 1 ? AXIS_W + n * band : AXIS_W + i * band + band / 2}
                y={PLOT_H + 14}
                fontSize={11}
                fill={AXIS_TEXT}
                textAnchor={n > 1 && i === 0 ? "start" : n > 1 && i === n - 1 ? "end" : "middle"}
                className="num"
              >
                {labels[i]}
              </text>
            ))}
          </svg>
        )}
      </div>
    </figure>
  );
}
