"use client";

import type { ForecastPoint } from "@/lib/types";

interface ForecastChartProps {
  series: ForecastPoint[];
  multiplier: number;
  metricsSource: string;
  slaCeilingRps?: number;
}

export function ForecastChart({
  series,
  multiplier,
  metricsSource,
  slaCeilingRps = 600,
}: ForecastChartProps) {
  if (!series || series.length === 0) {
    return (
      <div className="bg-surface-container-low border border-outline-variant rounded p-gutter-md text-center text-body-sm text-on-surface-variant">
        No forecast series available yet.
      </div>
    );
  }

  const width = 600;
  const topPad = 20;
  const bottomY = 130;
  const plotHeight = bottomY - topPad;

  const maxData = Math.max(slaCeilingRps * 1.15, ...series.map((p) => p.upper_rps), 100);
  const toY = (val: number) => {
    const clamped = Math.max(0, Math.min(maxData, val));
    return Number((bottomY - (clamped / maxData) * plotHeight).toFixed(1));
  };

  const stepX = width / Math.max(series.length - 1, 1);
  const coords = series.map((p, i) => ({
    x: Number((i * stepX).toFixed(1)),
    y: toY(p.predicted_rps),
    yLow: toY(p.lower_rps),
    yHigh: toY(p.upper_rps),
    label: p.time_label,
  }));

  const linePath = coords.map((c, i) => `${i === 0 ? "M" : "L"} ${c.x},${c.y}`).join(" ");
  const bandPath =
    coords.map((c, i) => `${i === 0 ? "M" : "L"} ${c.x},${c.yHigh}`).join(" ") +
    " " +
    [...coords].reverse().map((c) => `L ${c.x},${c.yLow}`).join(" ") +
    " Z";

  const ceilingY = toY(slaCeilingRps);
  const peak = Math.max(...series.map((p) => p.predicted_rps));
  const exceedsCeiling = peak > slaCeilingRps;

  return (
    <div className="bg-surface-container-low border border-outline-variant rounded p-gutter-md">
      <div className="flex flex-wrap items-center justify-between gap-gutter-sm mb-gutter-sm">
        <div className="flex items-center gap-gutter-md">
          <span className="inline-flex items-center gap-gutter-xs font-body text-label-md text-on-surface-variant">
            <span className="w-2.5 h-2.5 rounded-full bg-secondary inline-block" />
            Predicted RPS
          </span>
          <span className="inline-flex items-center gap-gutter-xs font-body text-label-md text-on-surface-variant">
            <span className="w-2.5 h-2.5 rounded-full bg-primary inline-block" />
            SLA Ceiling ({Math.round(slaCeilingRps)} RPS)
          </span>
        </div>
        <span
          className={`font-mono text-mono-sm ${
            exceedsCeiling ? "text-primary font-semibold" : "text-secondary"
          }`}
        >
          Sim {multiplier.toFixed(1)}x •{" "}
          {exceedsCeiling ? "Exceeds SLA ceiling" : "Within SLA headroom"} •{" "}
          {metricsSource === "uploaded-metrics" ? "CSV/JSON Fit" : "Stack Model"}
        </span>
      </div>

      <svg
        viewBox="0 0 600 165"
        className="w-full h-40 overflow-visible"
        role="img"
        aria-label="24 hour workload forecast chart"
      >
        <line x1="0" y1="30" x2="600" y2="30" stroke="#D1D5DB" strokeDasharray="4 4" strokeWidth="1" />
        <line x1="0" y1="80" x2="600" y2="80" stroke="#D1D5DB" strokeDasharray="4 4" strokeWidth="1" />
        <line x1="0" y1="130" x2="600" y2="130" stroke="#D1D5DB" strokeWidth="1" />

        {/* SLA Ceiling */}
        <line
          x1="0"
          y1={ceilingY}
          x2="600"
          y2={ceilingY}
          stroke="#95002A"
          strokeWidth="1.5"
          strokeDasharray="6 4"
        />

        {/* Confidence Band */}
        <path d={bandPath} fill="#99EFE5" opacity="0.55" />

        {/* Forecast Curve */}
        <path d={linePath} fill="none" stroke="#006A63" strokeWidth="2.5" strokeLinecap="round" />

        {/* Data Points */}
        {coords.map((c, idx) => (
          <circle key={idx} cx={c.x} cy={c.y} r="3" fill="#006A63" />
        ))}

        {/* Axis Labels (every 2nd label so it stays crisp) */}
        {coords
          .filter((_, idx) => idx % 2 === 0)
          .map((c, idx) => (
            <text
              key={idx}
              x={Math.min(562, Math.max(0, c.x - 14))}
              y="152"
              fill="#454748"
              fontFamily="DM Mono, monospace"
              fontSize="11"
            >
              {c.label}
            </text>
          ))}
      </svg>
    </div>
  );
}
