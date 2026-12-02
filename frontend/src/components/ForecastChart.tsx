"use client";

import { useState } from "react";
import type { SimulatedPlanPoint } from "@/lib/simulator";
import type { OptimizationPlan } from "@/lib/types";

interface ForecastChartProps {
  points: SimulatedPlanPoint[];
  selectedPlan: OptimizationPlan;
  activeMultiplier: number;
  budgetCap: number;
}

export function ForecastChart({
  points,
  selectedPlan,
  activeMultiplier,
  budgetCap,
}: ForecastChartProps) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  if (!points || points.length === 0) {
    return (
      <div className="bg-surface-container-low border border-outline-variant rounded p-gutter-md text-center text-body-sm text-on-surface-variant">
        Select any plan above to inspect its load capacity across 1x–5x surges.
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

  const maxCap = selectedPlan.max_supported_rps;
  const maxY = Math.max(maxCap * 1.2, ...points.map((p) => p.demandRps), 100);

  const toY = (val: number) => {
    const clamped = Math.max(0, Math.min(maxY, val));
    return Number((bottomY - (clamped / maxY) * plotHeight).toFixed(1));
  };

  const stepX = plotWidth / Math.max(points.length - 1, 1);
  const coords = points.map((p, i) => ({
    ...p,
    x: Number((leftPad + i * stepX).toFixed(1)),
    y: toY(p.demandRps),
  }));

  const linePath = coords.map((c, i) => `${i === 0 ? "M" : "L"} ${c.x},${c.y}`).join(" ");
  const capY = toY(maxCap);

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
            Simulated Traffic (RPS)
          </span>
          <span className="inline-flex items-center gap-1.5 font-body text-label-md text-on-surface-variant">
            <span className="w-3 h-0.5 bg-primary inline-block" />
            {selectedPlan.tier} Max Capacity ({Math.round(maxCap)} RPS)
          </span>
        </div>
        <span className="font-mono text-[11px] text-outline">
          Testing: {selectedPlan.tier}
        </span>
      </div>

      {/* Selected / Hovered Scenario Readout */}
      <div className="bg-surface-container-lowest border border-outline-variant rounded px-gutter-sm py-2 flex flex-wrap items-center justify-between gap-2 text-[12px]">
        <span className="font-mono text-on-surface">
          At <strong>{activePoint.label}</strong> ({Math.round(activePoint.demandRps)} RPS):{" "}
          <strong>{activePoint.podsActive}</strong> pods •{" "}
          <strong>${activePoint.monthlyCostUsd}/mo</strong> • p95{" "}
          <strong>{activePoint.estP95Ms}ms</strong>
        </span>
        <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
          <span
            className={`px-2 py-0.5 rounded-full ${
              activePoint.overBudget
                ? "bg-warning-container text-on-warning-container"
                : "bg-success-container text-on-success-container"
            }`}
          >
            {activePoint.overBudget ? `Over $${budgetCap} Cap` : `Within $${budgetCap} Cap`}
          </span>
          <span
            className={`px-2 py-0.5 rounded-full ${
              activePoint.exceedsSla
                ? "bg-error-container text-on-error-container"
                : "bg-secondary-container text-on-secondary-container"
            }`}
          >
            {activePoint.exceedsCapacity
              ? `Breaks Capacity (> ${Math.round(maxCap)} RPS)`
              : activePoint.exceedsSla
              ? "Breaches SLA"
              : "Performs Safely"}
          </span>
        </div>
      </div>

      {/* SVG Graph with Real Numeric Y-Axis & Labeled X-Axis Multipliers */}
      <svg
        viewBox="0 0 600 170"
        className="w-full h-44 overflow-visible"
        role="img"
        aria-label="Selected plan stress-test chart across 1x to 5x load"
      >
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

        {/* Selected Plan Max Capacity Line */}
        <line
          x1={leftPad}
          y1={capY}
          x2={width - rightPad}
          y2={capY}
          stroke="#95002A"
          strokeWidth="1.5"
          strokeDasharray="6 4"
        />

        {/* Load Curve */}
        <path d={linePath} fill="none" stroke="#006A63" strokeWidth="2.5" strokeLinecap="round" />

        {/* Interactive Points */}
        {coords.map((c, idx) => {
          const isActive = c.label === activePoint.label;
          const dotColor = c.exceedsSla ? "#95002A" : c.overBudget ? "#B45309" : "#006A63";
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
                fill={dotColor}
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
                {c.label}
              </text>
              <text
                x={c.x}
                y="163"
                textAnchor="middle"
                fill="#757778"
                fontFamily="DM Mono, monospace"
                fontSize="10"
              >
                {Math.round(c.demandRps)} RPS
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
