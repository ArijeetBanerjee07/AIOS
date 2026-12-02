"use client";

import { useMemo, useState } from "react";
import type { SimulatedPlanPoint } from "@/lib/simulator";
import type { OptimizationPlan } from "@/lib/types";

type ChartMode = "rps" | "cost_latency";

interface ForecastChartProps {
  points: SimulatedPlanPoint[];
  selectedPlan: OptimizationPlan;
  activeMultiplier: number;
  budgetCap: number;
  slaTargetMs?: number;
}

export function ForecastChart({
  points,
  selectedPlan,
  activeMultiplier,
  budgetCap,
  slaTargetMs = 250,
}: ForecastChartProps) {
  const [chartMode, setChartMode] = useState<ChartMode>("rps");
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const activeIndex = useMemo(() => {
    if (hoveredIdx !== null && points[hoveredIdx]) {
      return hoveredIdx;
    }
    let bestIdx = 0;
    let bestDiff = Infinity;
    points.forEach((pt, idx) => {
      const diff = Math.abs(pt.multiplier - activeMultiplier);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestIdx = idx;
      }
    });
    return bestIdx;
  }, [points, hoveredIdx, activeMultiplier]);

  const activePoint = points[activeIndex] ?? points[0];

  if (!points.length || !activePoint) {
    return null;
  }

  const width = 640;
  const height = 215;
  const padLeft = 48;
  const padRight = chartMode === "cost_latency" ? 54 : 26;
  const padTop = 18;
  const padBottom = 42;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const xFor = (idx: number) =>
    points.length === 1
      ? padLeft + plotW / 2
      : padLeft + (idx / (points.length - 1)) * plotW;

  // RPS axis scale
  const rawMaxRps = Math.max(
    selectedPlan.max_supported_rps * 1.2,
    ...points.map((p) => p.demandRps * 1.12),
    100
  );
  const maxRpsScale = Math.ceil(rawMaxRps / 50) * 50;
  const yRps = (val: number) =>
    padTop + plotH - Math.min(Math.max(val / maxRpsScale, 0), 1) * plotH;

  // Cost & Latency dual axis scales
  const rawMaxCost = Math.max(
    budgetCap * 1.3,
    ...points.map((p) => p.monthlyCostUsd * 1.15),
    40
  );
  const maxCostScale = Math.ceil(rawMaxCost / 20) * 20;
  const yCost = (val: number) =>
    padTop + plotH - Math.min(Math.max(val / maxCostScale, 0), 1) * plotH;

  const rawMaxLat = Math.max(
    slaTargetMs * 1.2,
    ...points.map((p) => p.estP95Ms * 1.15),
    200
  );
  const maxLatScale = Math.ceil(rawMaxLat / 50) * 50;
  const yLat = (val: number) =>
    padTop + plotH - Math.min(Math.max(val / maxLatScale, 0), 1) * plotH;

  const rpsPath = points
    .map((pt, idx) => `${idx === 0 ? "M" : "L"} ${xFor(idx).toFixed(1)} ${yRps(pt.demandRps).toFixed(1)}`)
    .join(" ");

  const costPath = points
    .map((pt, idx) => `${idx === 0 ? "M" : "L"} ${xFor(idx).toFixed(1)} ${yCost(pt.monthlyCostUsd).toFixed(1)}`)
    .join(" ");

  const latPath = points
    .map((pt, idx) => `${idx === 0 ? "M" : "L"} ${xFor(idx).toFixed(1)} ${yLat(pt.estP95Ms).toFixed(1)}`)
    .join(" ");

  const capY = yRps(selectedPlan.max_supported_rps);
  const budgetY = yCost(budgetCap);
  const slaY = yLat(slaTargetMs);

  const safePoint =
    !activePoint.overBudget && !activePoint.exceedsCapacity && !activePoint.exceedsSla;

  return (
    <div className="rounded-xl border border-outline-variant bg-surface-container-low/50 p-3.5">
      {/* Top Bar: Legend + Chart Mode Toggle */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-3 text-[11px] text-on-surface-variant">
          {chartMode === "rps" ? (
            <>
              <span className="inline-flex items-center gap-1.5 font-medium text-on-surface">
                <span className="h-2.5 w-2.5 rounded-full bg-secondary" />
                Simulated Traffic (RPS)
              </span>
              <span className="inline-flex items-center gap-1.5 font-medium text-primary">
                <span className="inline-block h-0.5 w-3.5 border-t-2 border-dashed border-primary" />
                {selectedPlan.tier} Max Capacity ({Math.round(selectedPlan.max_supported_rps)} RPS)
              </span>
            </>
          ) : (
            <>
              <span className="inline-flex items-center gap-1.5 font-medium text-secondary">
                <span className="h-2.5 w-2.5 rounded-full bg-secondary" />
                Cost ($/mo vs ${Math.round(budgetCap)} cap)
              </span>
              <span className="inline-flex items-center gap-1.5 font-medium text-primary">
                <span className="h-2.5 w-2.5 rounded-full bg-primary" />
                p95 Latency (ms vs {Math.round(slaTargetMs)}ms SLA)
              </span>
            </>
          )}
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-lg border border-outline-variant bg-surface-container-lowest p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setChartMode("rps")}
              className={`rounded-md px-2 py-0.5 font-medium transition-colors ${
                chartMode === "rps"
                  ? "bg-primary text-on-primary"
                  : "text-on-surface-variant hover:text-on-surface"
              }`}
            >
              RPS Capacity
            </button>
            <button
              type="button"
              onClick={() => setChartMode("cost_latency")}
              className={`rounded-md px-2 py-0.5 font-medium transition-colors ${
                chartMode === "cost_latency"
                  ? "bg-secondary text-white"
                  : "text-on-surface-variant hover:text-on-surface"
              }`}
            >
              Cost &amp; Latency
            </button>
          </div>
          <span className="hidden text-[11px] font-mono text-on-surface-variant sm:inline">
            Testing: {selectedPlan.tier}
          </span>
        </div>
      </div>

      {/* Selected / Hovered Readout Strip */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-outline-variant/80 bg-surface-container-lowest px-3 py-2 text-xs">
        <div className="font-mono text-on-surface">
          At <span className="font-semibold text-primary">{activePoint.label}</span> (
          {Math.round(activePoint.demandRps)} RPS):{" "}
          <span className="font-semibold">{activePoint.podsActive} pods</span> •{" "}
          <span className="font-semibold text-secondary">
            ${Math.round(activePoint.monthlyCostUsd)}/mo
          </span>{" "}
          • <span className="font-semibold">p95 {activePoint.estP95Ms.toFixed(1)}ms</span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-medium">
          {safePoint && (
            <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-emerald-800">
              Within Budget &amp; SLA
            </span>
          )}
          {activePoint.overBudget && (
            <span className="rounded-full bg-amber-100 px-2 py-0.5 text-amber-800">
              Over ${Math.round(budgetCap)} Cap
            </span>
          )}
          {activePoint.exceedsCapacity && (
            <span className="rounded-full bg-rose-100 px-2 py-0.5 text-primary">
              Breaks Capacity (&gt; {Math.round(selectedPlan.max_supported_rps)} RPS)
            </span>
          )}
          {activePoint.exceedsSla && (
            <span className="rounded-full bg-rose-100 px-2 py-0.5 text-primary">
              SLA Breach (&gt; {Math.round(slaTargetMs)}ms)
            </span>
          )}
        </div>
      </div>

      {/* Interactive SVG Plot */}
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full overflow-visible select-none"
        onMouseLeave={() => setHoveredIdx(null)}
      >
        {/* Horizontal Gridlines */}
        {[0, 0.5, 1].map((frac) => {
          const y = padTop + plotH - frac * plotH;
          return (
            <g key={frac}>
              <line
                x1={padLeft}
                y1={y}
                x2={width - padRight}
                y2={y}
                stroke="#E5E7EB"
                strokeWidth="1"
              />
              {chartMode === "rps" ? (
                <text
                  x={padLeft - 8}
                  y={y + 3}
                  textAnchor="end"
                  className="fill-on-surface-variant text-[10px] font-mono"
                >
                  {Math.round(frac * maxRpsScale)}
                </text>
              ) : (
                <>
                  <text
                    x={padLeft - 8}
                    y={y + 3}
                    textAnchor="end"
                    className="fill-secondary text-[10px] font-mono"
                  >
                    ${Math.round(frac * maxCostScale)}
                  </text>
                  <text
                    x={width - padRight + 8}
                    y={y + 3}
                    textAnchor="start"
                    className="fill-primary text-[10px] font-mono"
                  >
                    {Math.round(frac * maxLatScale)}ms
                  </text>
                </>
              )}
            </g>
          );
        })}

        {chartMode === "rps" ? (
          <>
            {/* Plan Max Capacity Ceiling */}
            <line
              x1={padLeft}
              y1={capY}
              x2={width - padRight}
              y2={capY}
              stroke="#95002A"
              strokeWidth="1.75"
              strokeDasharray="6 4"
            />
            <text
              x={width - padRight}
              y={Math.max(padTop + 10, capY - 5)}
              textAnchor="end"
              className="fill-primary text-[10px] font-mono font-medium"
            >
              Max {Math.round(selectedPlan.max_supported_rps)} RPS
            </text>

            {/* Simulated Demand Curve */}
            <path
              d={rpsPath}
              fill="none"
              stroke="#006A63"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />

            {points.map((pt, idx) => {
              const cx = xFor(idx);
              const cy = yRps(pt.demandRps);
              const isSelected = idx === activeIndex;
              const dotColor = pt.exceedsCapacity
                ? "#95002A"
                : pt.overBudget
                ? "#B45309"
                : "#006A63";
              return (
                <g
                  key={pt.label}
                  className="cursor-pointer"
                  onMouseEnter={() => setHoveredIdx(idx)}
                  onClick={() => setHoveredIdx(idx)}
                >
                  {isSelected && (
                    <circle
                      cx={cx}
                      cy={cy}
                      r={9}
                      fill={dotColor}
                      fillOpacity={0.14}
                    />
                  )}
                  <circle
                    cx={cx}
                    cy={cy}
                    r={isSelected ? 5 : 3.5}
                    fill={dotColor}
                    stroke="#FFFFFF"
                    strokeWidth="1.5"
                  />
                </g>
              );
            })}
          </>
        ) : (
          <>
            {/* Budget Cap Reference (Left Axis) */}
            <line
              x1={padLeft}
              y1={budgetY}
              x2={width - padRight}
              y2={budgetY}
              stroke="#006A63"
              strokeWidth="1.25"
              strokeDasharray="5 4"
              strokeOpacity="0.65"
            />
            <text
              x={padLeft + 4}
              y={Math.max(padTop + 10, budgetY - 4)}
              textAnchor="start"
              className="fill-secondary text-[10px] font-mono"
            >
              Budget ${Math.round(budgetCap)}/mo
            </text>

            {/* SLA Ceiling Reference (Right Axis) */}
            <line
              x1={padLeft}
              y1={slaY}
              x2={width - padRight}
              y2={slaY}
              stroke="#95002A"
              strokeWidth="1.25"
              strokeDasharray="3 4"
              strokeOpacity="0.65"
            />
            <text
              x={width - padRight - 4}
              y={Math.max(padTop + 10, slaY - 4)}
              textAnchor="end"
              className="fill-primary text-[10px] font-mono"
            >
              SLA {Math.round(slaTargetMs)}ms
            </text>

            {/* Monthly Cost Line (#006A63) */}
            <path
              d={costPath}
              fill="none"
              stroke="#006A63"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />

            {/* p95 Latency Line (#95002A) */}
            <path
              d={latPath}
              fill="none"
              stroke="#95002A"
              strokeWidth="2.25"
              strokeLinecap="round"
              strokeLinejoin="round"
            />

            {points.map((pt, idx) => {
              const cx = xFor(idx);
              const cyCost = yCost(pt.monthlyCostUsd);
              const cyLat = yLat(pt.estP95Ms);
              const isSelected = idx === activeIndex;
              return (
                <g
                  key={pt.label}
                  className="cursor-pointer"
                  onMouseEnter={() => setHoveredIdx(idx)}
                  onClick={() => setHoveredIdx(idx)}
                >
                  {isSelected && (
                    <line
                      x1={cx}
                      y1={padTop}
                      x2={cx}
                      y2={padTop + plotH}
                      stroke="#9CA3AF"
                      strokeWidth="1"
                      strokeDasharray="3 3"
                    />
                  )}
                  <circle
                    cx={cx}
                    cy={cyCost}
                    r={isSelected ? 5 : 3.5}
                    fill="#006A63"
                    stroke="#FFFFFF"
                    strokeWidth="1.5"
                  />
                  <circle
                    cx={cx}
                    cy={cyLat}
                    r={isSelected ? 5 : 3.5}
                    fill="#95002A"
                    stroke="#FFFFFF"
                    strokeWidth="1.5"
                  />
                </g>
              );
            })}
          </>
        )}

        {/* X-Axis Labels */}
        {points.map((pt, idx) => {
          const cx = xFor(idx);
          const isSelected = idx === activeIndex;
          return (
            <g
              key={`x-${pt.label}`}
              className="cursor-pointer"
              onMouseEnter={() => setHoveredIdx(idx)}
              onClick={() => setHoveredIdx(idx)}
            >
              <text
                x={cx}
                y={height - 20}
                textAnchor="middle"
                className={`text-[11px] font-mono ${
                  isSelected ? "fill-primary font-bold" : "fill-on-surface"
                }`}
              >
                {pt.label}
              </text>
              <text
                x={cx}
                y={height - 6}
                textAnchor="middle"
                className="fill-on-surface-variant text-[10px] font-mono"
              >
                {Math.round(pt.demandRps)} RPS
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
