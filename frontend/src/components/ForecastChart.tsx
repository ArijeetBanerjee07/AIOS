"use client";

import { useState } from "react";
import type { ForecastPoint } from "@/lib/types";

interface ForecastChartProps {
  series: ForecastPoint[];
  activeMultiplier: number;
  metricsSource: string;
}

export function ForecastChart({
  series,
  activeMultiplier,
  metricsSource,
}: ForecastChartProps) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  if (!series || series.length === 0) {
    return (
      <div className="bg-surface-container-low border border-outline-variant rounded p-gutter-md text-center text-body-sm text-on-surface-variant">
        Adjust Base RPS or Budget above to simulate load vs. plan capacity.
      </div>
    );
  }

  const leftPad = 48;
  const rightPad = 24;
  const width = 600;
  const plotWidth = width - leftPad - rightPad;
  const topPad = 18;
  const bottomY = 132;
  const plotHeight = bottomY - topPad;

  const econCap = series[0].economy_cap_rps;
  const balCap = series[0].balanced_cap_rps;

  const maxY = Math.max(
    balCap * 1.15,
    econCap * 1.2,
    ...series.map((p) => p.upper_rps),
    100
  );

  const toY = (val: number) => {
    const clamped = Math.max(0, Math.min(maxY, val));
    return Number((bottomY - (clamped / maxY) * plotHeight).toFixed(1));
  };

  const stepX = plotWidth / Math.max(series.length - 1, 1);
  const coords = series.map((p, i) => ({
    ...p,
    x: Number((leftPad + i * stepX).toFixed(1)),
    y: toY(p.predicted_rps),
    yLow: toY(p.lower_rps),
    yHigh: toY(p.upper_rps),
  }));

  const linePath = coords.map((c, i) => `${i === 0 ? "M" : "L"} ${c.x},${c.y}`).join(" ");
  const bandPath =
    coords.map((c, i) => `${i === 0 ? "M" : "L"} ${c.x},${c.yHigh}`).join(" ") +
    " " +
    [...coords].reverse().map((c) => `L ${c.x},${c.yLow}`).join(" ") +
    " Z";

  const econY = toY(econCap);
  const balY = toY(balCap);

  const activePoint =
    hoveredIdx !== null
      ? coords[hoveredIdx]
      : coords.reduce((best, cur) =>
          Math.abs(cur.multiplier - activeMultiplier) < Math.abs(best.multiplier - activeMultiplier)
            ? cur
            : best
        );

  const yTicks = [0, Math.round(maxY / 2), Math.round(maxY)];

  return (
    <div className="bg-surface-container-low border border-outline-variant rounded p-gutter-md flex flex-col gap-gutter-sm">
      {/* Legend */}
      <div className="flex flex-wrap items-center justify-between gap-gutter-sm">
        <div className="flex flex-wrap items-center gap-gutter-md">
          <span className="inline-flex items-center gap-1.5 font-body text-label-md text-on-surface-variant">
            <span className="w-2.5 h-2.5 rounded-full bg-secondary inline-block" />
            Simulated Load (RPS)
          </span>
          <span className="inline-flex items-center gap-1.5 font-body text-label-md text-on-surface-variant">
            <span className="w-3 h-0.5 bg-warning inline-block" />
            Economy Max ({Math.round(econCap)} RPS)
          </span>
          <span className="inline-flex items-center gap-1.5 font-body text-label-md text-on-surface-variant">
            <span className="w-3 h-0.5 bg-primary inline-block" />
            Balanced Max ({Math.round(balCap)} RPS)
          </span>
        </div>
        <span className="font-mono text-[11px] text-outline">
          {metricsSource === "uploaded-metrics" ? "CSV/JSON Fit" : "User RPS Curve"}
        </span>
      </div>

      {/* Clear Inspection Readout for Selected / Hovered Point */}
      <div className="bg-surface-container-lowest border border-outline-variant rounded px-gutter-sm py-1.5 flex flex-wrap items-center justify-between gap-2 text-[12px]">
        <span className="font-mono text-on-surface">
          At <strong>{activePoint.time_label}</strong> ({activePoint.predicted_rps} RPS, ~
          {activePoint.cpu_pct}% CPU):
        </span>
        <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
          <span
            className={`px-2 py-0.5 rounded-full ${
              activePoint.predicted_rps <= econCap
                ? "bg-success-container text-on-success-container"
                : "bg-error-container text-on-error-container"
            }`}
          >
            Economy:{" "}
            {activePoint.predicted_rps <= econCap
              ? "Safe"
              : `Rejected (> ${Math.round(econCap)} RPS)`}
          </span>
          <span
            className={`px-2 py-0.5 rounded-full ${
              activePoint.predicted_rps <= balCap
                ? "bg-secondary-container text-on-secondary-container"
                : "bg-warning-container text-on-warning-container"
            }`}
          >
            Balanced:{" "}
            {activePoint.predicted_rps <= balCap
              ? "Safe"
              : `Needs Performance (> ${Math.round(balCap)} RPS)`}
          </span>
        </div>
      </div>

      {/* SVG Graph with Real Numeric Y-Axis & Labeled X-Axis Multipliers */}
      <svg
        viewBox="0 0 600 170"
        className="w-full h-44 overflow-visible"
        role="img"
        aria-label="Traffic multiplier versus plan capacity chart"
      >
        {/* Horizontal Y-Axis Gridlines & Numeric RPS Labels */}
        {yTicks.map((val, idx) => {
          const yPos = toY(val);
          return (
            <g key={idx}>
              <line
                x1={leftPad}
                y1={yPos}
                x2={width - rightPad}
                y2={yPos}
                stroke="#D1D5DB"
                strokeDasharray={val === 0 ? undefined : "4 4"}
                strokeWidth="1"
              />
              <text
                x={leftPad - 8}
                y={yPos + 4}
                textAnchor="end"
                fill="#454748"
                fontFamily="DM Mono, monospace"
                fontSize="10"
              >
                {val}
              </text>
            </g>
          );
        })}

        {/* Economy Capacity Line */}
        <line
          x1={leftPad}
          y1={econY}
          x2={width - rightPad}
          y2={econY}
          stroke="#B45309"
          strokeWidth="1.5"
          strokeDasharray="5 4"
        />

        {/* Balanced Capacity Line */}
        <line
          x1={leftPad}
          y1={balY}
          x2={width - rightPad}
          y2={balY}
          stroke="#95002A"
          strokeWidth="1.5"
          strokeDasharray="6 4"
        />

        {/* Confidence Band */}
        <path d={bandPath} fill="#99EFE5" opacity="0.45" />

        {/* Load Curve */}
        <path d={linePath} fill="none" stroke="#006A63" strokeWidth="2.5" strokeLinecap="round" />

        {/* Interactive Points + X-Axis Labels */}
        {coords.map((c, idx) => {
          const isActive = c.time_label === activePoint.time_label;
          const isBreach = c.predicted_rps > balCap;
          return (
            <g
              key={idx}
              className="cursor-pointer"
              onMouseEnter={() => setHoveredIdx(idx)}
              onMouseLeave={() => setHoveredIdx(null)}
              onClick={() => setHoveredIdx(idx)}
            >
              <circle
                cx={c.x}
                cy={c.y}
                r={isActive ? 6 : 4}
                fill={isBreach ? "#95002A" : "#006A63"}
                stroke="#FFFFFF"
                strokeWidth="1.5"
              />
              <text
                x={c.x}
                y="150"
                textAnchor="middle"
                fill={isActive ? "#95002A" : "#191C1D"}
                fontWeight={isActive ? "700" : "500"}
                fontFamily="DM Mono, monospace"
                fontSize="11"
              >
                {c.time_label}
              </text>
              <text
                x={c.x}
                y="163"
                textAnchor="middle"
                fill="#757778"
                fontFamily="DM Mono, monospace"
                fontSize="10"
              >
                {Math.round(c.predicted_rps)} RPS
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
