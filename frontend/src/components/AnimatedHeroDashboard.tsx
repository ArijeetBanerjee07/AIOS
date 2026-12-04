"use client";

import { useEffect, useState } from "react";

interface StageData {
  id: string;
  label: string;
  icon: string;
  prompt: string;
  responseLead: string;
  responseHighlight: string;
  responseTail: string;
  ctaLabel: string;
  rightTitle: string;
  rightSub: string;
  badgeText: string;
  slaLabel: string;
  measuredLabel: string;
  svgPath: string;
  dotX: number;
  dotY: number;
  midX: number;
  midY: number;
  kpis: [
    { label: string; value: string; tone: "secondary" | "primary" | "neutral" },
    { label: string; value: string; tone: "secondary" | "primary" | "neutral" },
    { label: string; value: string; tone: "secondary" | "primary" | "neutral" }
  ];
}

const STAGES: StageData[] = [
  {
    id: "advisor",
    label: "AI Cloud Advisor",
    icon: "insights",
    prompt: "Analyze my FastAPI + Redis repo and rightsize CPU/RAM for 100 RPS.",
    responseLead: "Detected FastAPI + Redis. Recommended ",
    responseHighlight: "Balanced (Tuned)",
    responseTail: " at 300m CPU / 128Mi RAM with HPA 2–6 pods.",
    ctaLabel: "Generate 3 Sizing Plans",
    rightTitle: "AI Sizing & Cost Forecast",
    rightSub: "FastAPI + Redis · 101 RPS Target",
    badgeText: "-42% Spend",
    slaLabel: "Baseline Cost: $140/mo",
    measuredLabel: "CloudCure Plan: $81/mo",
    svgPath: "M10,72 Q85,68 155,58 T295,42",
    midX: 155,
    midY: 58,
    dotX: 295,
    dotY: 42,
    kpis: [
      { label: "CPU Request", value: "300m", tone: "neutral" },
      { label: "RAM Limit", value: "128Mi", tone: "neutral" },
      { label: "Monthly Delta", value: "-$59/mo", tone: "secondary" },
    ],
  },
  {
    id: "sandbox",
    label: "Kubernetes Sandbox",
    icon: "science",
    prompt: "Test my Performance (Tuned) plan at 2.5x burst in real Kubernetes.",
    responseLead: "Burst test completed: ",
    responseHighlight: "KEEP at 48ms p95",
    responseTail: " and 0% errors across 2–6 live pods.",
    ctaLabel: "Apply FinOps Fixes (100/100)",
    rightTitle: "Live Latency & Cost Proof",
    rightSub: "Balanced (Tuned) · 200m CPU / 128Mi RAM",
    badgeText: "-42% Spend",
    slaLabel: "SLA Ceiling: 250ms",
    measuredLabel: "Measured p95: 48ms",
    svgPath: "M10,74 Q85,68 155,66 T295,58",
    midX: 155,
    midY: 66,
    dotX: 295,
    dotY: 58,
    kpis: [
      { label: "Readiness", value: "100 / 100", tone: "secondary" },
      { label: "K8s Dry-Run", value: "ACCEPTED", tone: "secondary" },
      { label: "GreenOps", value: "-94% CO₂", tone: "secondary" },
    ],
  },
  {
    id: "guardrails",
    label: "FinOps & Guardrails",
    icon: "policy",
    prompt: "Check container security, non-root UID, and budget ceiling rules.",
    responseLead: "Hardened policy enforced: ",
    responseHighlight: "100/100 Guardrail Score",
    responseTail: " with non-root UID 10001 & OOM protection.",
    ctaLabel: "Auto-Harden Manifests",
    rightTitle: "FinOps & Security Shield",
    rightSub: "Policy Audit · 8 Automated Checks",
    badgeText: "0 Violations",
    slaLabel: "Compliance Threshold: 85%",
    measuredLabel: "Current Score: 100%",
    svgPath: "M10,78 Q90,54 165,44 T295,28",
    midX: 165,
    midY: 44,
    dotX: 295,
    dotY: 28,
    kpis: [
      { label: "Security", value: "Non-Root", tone: "secondary" },
      { label: "OOM Risk", value: "0 Crashes", tone: "secondary" },
      { label: "Budget Cap", value: "Enforced", tone: "primary" },
    ],
  },
  {
    id: "flow",
    label: "n8n Flow Studio",
    icon: "account_tree",
    prompt: "Simulate 101 RPS ingress → K8s Service → App Pods → Execution.",
    responseLead: "Architecture flow verified: ",
    responseHighlight: "HPA Scaled 2 → 4 Pods",
    responseTail: " cleanly with zero dropped requests.",
    ctaLabel: "Open Architecture Studio",
    rightTitle: "Live Topology Telemetry",
    rightSub: "Traffic → Service :80 → Pods → Logic",
    badgeText: "2-6 Pods",
    slaLabel: "Pod CPU Target: 70%",
    measuredLabel: "Observed Load: 41% CPU",
    svgPath: "M10,66 Q80,46 155,52 T295,38",
    midX: 155,
    midY: 52,
    dotX: 295,
    dotY: 38,
    kpis: [
      { label: "Ingress RPS", value: "101 RPS", tone: "neutral" },
      { label: "HPA Policy", value: "Active", tone: "secondary" },
      { label: "Drop Rate", value: "0.00%", tone: "secondary" },
    ],
  },
  {
    id: "export",
    label: "Validate & Export",
    icon: "verified",
    prompt: "Run K8s API dry-run, scan secrets, and export Helm + CI bundle.",
    responseLead: "Server dry-run passed: ",
    responseHighlight: "0 Schema Errors",
    responseTail: ". Helm chart, GitHub Actions & Certificate ready.",
    ctaLabel: "Download Production ZIP",
    rightTitle: "Release Readiness & GreenOps",
    rightSub: "Region: us-central1 · Low-Carbon Grid",
    badgeText: "Prod Ready",
    slaLabel: "Secret & Drift Checks: 8/8",
    measuredLabel: "Release Gate: PASSED",
    svgPath: "M10,70 Q95,64 165,48 T295,26",
    midX: 165,
    midY: 48,
    dotX: 295,
    dotY: 26,
    kpis: [
      { label: "API Dry-Run", value: "0 Errors", tone: "secondary" },
      { label: "Helm + CI", value: "Included", tone: "secondary" },
      { label: "GreenOps", value: "us-central1", tone: "secondary" },
    ],
  },
];

export function AnimatedHeroDashboard() {
  const [activeIndex, setActiveIndex] = useState(1);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (paused) return;
    const timer = setInterval(() => {
      setActiveIndex((prev) => (prev + 1) % STAGES.length);
    }, 4200);
    return () => clearInterval(timer);
  }, [paused]);

  const stage = STAGES[activeIndex];

  return (
    <div
      className="mt-10 relative rounded-3xl p-4 sm:p-7 md:p-9 border border-outline-variant/70 shadow-xl overflow-hidden"
      style={{
        background:
          "linear-gradient(135deg, rgba(149,0,42,0.14) 0%, rgba(190,18,60,0.08) 45%, rgba(0,106,99,0.12) 100%)",
      }}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      {/* Top Floating Pill Bar */}
      <div className="flex flex-wrap items-center justify-center gap-2 mb-5">
        <div className="inline-flex flex-wrap items-center justify-center gap-3 rounded-full bg-surface-container-lowest/95 backdrop-blur-md px-4 py-1.5 border border-outline-variant/80 shadow-sm text-xs font-mono text-on-surface">
          <span className="inline-flex items-center gap-1.5">
            <span className="relative flex h-2 w-2">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-secondary opacity-75" />
              <span className="relative inline-flex rounded-full h-2 w-2 bg-secondary" />
            </span>
            Live Interactive Preview
          </span>
          <span className="text-outline-variant">•</span>
          <span className="inline-flex items-center gap-1.5">
            <span className="material-symbols-outlined text-[15px] text-secondary">
              verified_user
            </span>
            Private &amp; Local-First
          </span>
          <span className="text-outline-variant hidden sm:inline">•</span>
          <span className="inline-flex items-center gap-1.5">
            <span className="material-symbols-outlined text-[15px] text-primary">
              science
            </span>
            Real Kubernetes Pods
          </span>
          <span className="text-outline-variant hidden md:inline">•</span>
          <span className="inline-flex items-center gap-1.5 hidden md:inline-flex">
            <span className="material-symbols-outlined text-[15px] text-secondary">
              smart_toy
            </span>
            Actionable AI Ops-Agent
          </span>
        </div>
      </div>

      {/* Floating 3-Pane CloudCure Workspace Mockup */}
      <div className="rounded-2xl bg-surface-container-lowest border border-outline-variant shadow-2xl overflow-hidden text-left transition-all duration-300">
        <div className="grid grid-cols-1 lg:grid-cols-12">
          {/* Left Nav Rail */}
          <div className="lg:col-span-3 bg-surface-container-low/80 border-b lg:border-b-0 lg:border-r border-outline-variant/80 p-4 space-y-2">
            <div className="flex items-center justify-between px-2 py-1">
              <span className="text-[11px] font-mono uppercase tracking-wider text-on-surface-variant">
                Workspace Pipeline
              </span>
              <span className="text-[10px] font-mono text-primary">
                0{activeIndex + 1}/05
              </span>
            </div>

            {STAGES.map((item, idx) => {
              const isActive = idx === activeIndex;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveIndex(idx)}
                  className={`w-full flex items-center justify-between gap-2.5 px-3 py-2 rounded-lg text-xs font-medium transition-all duration-200 text-left ${
                    isActive
                      ? "bg-surface-container-lowest text-primary border border-outline-variant/80 shadow-sm translate-x-0.5"
                      : "text-on-surface-variant hover:bg-surface-container-lowest/60 hover:text-on-surface"
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <span
                      className={`material-symbols-outlined text-[16px] ${
                        isActive ? "text-primary" : "text-on-surface-variant"
                      }`}
                    >
                      {item.icon}
                    </span>
                    {item.label}
                  </span>
                  {isActive && (
                    <span className="w-1.5 h-1.5 rounded-full bg-primary animate-pulse" />
                  )}
                </button>
              );
            })}

            {/* Auto-cycle progress bar */}
            <div className="pt-2 px-1">
              <div className="h-1 w-full rounded-full bg-outline-variant/40 overflow-hidden">
                <div
                  key={`${stage.id}-${paused}`}
                  className="h-full bg-gradient-to-r from-primary to-secondary rounded-full transition-all duration-500"
                  style={{
                    width: `${((activeIndex + 1) / STAGES.length) * 100}%`,
                  }}
                />
              </div>
              <p className="mt-1.5 text-[10px] font-mono text-on-surface-variant">
                {paused ? "Paused on hover · Click any stage" : "Auto-touring live pipeline"}
              </p>
            </div>
          </div>

          {/* Center AI Ops-Agent Stream */}
          <div
            key={`center-${stage.id}`}
            className="lg:col-span-4 border-b lg:border-b-0 lg:border-r border-outline-variant/80 p-5 flex flex-col justify-between gap-4 animate-fade-slide-up"
          >
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-on-surface">
                  <span className="material-symbols-outlined text-[16px] text-primary">
                    smart_toy
                  </span>
                  AI Ops-Agent
                </span>
                <span className="inline-flex items-center gap-1 text-[11px] font-mono text-secondary">
                  <span className="w-1.5 h-1.5 rounded-full bg-secondary animate-pulse" />
                  Groq Live
                </span>
              </div>

              <div className="rounded-xl bg-primary/5 border border-primary/15 p-3 text-xs text-on-surface">
                {stage.prompt}
              </div>

              <div className="rounded-xl bg-surface-container-low border border-outline-variant/80 p-3 text-xs text-on-surface space-y-2">
                <p>
                  {stage.responseLead}
                  <span className="font-mono font-semibold text-secondary">
                    {stage.responseHighlight}
                  </span>
                  {stage.responseTail}
                </p>
                <div className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-secondary text-white font-medium text-[11px] shadow-sm">
                  <span className="material-symbols-outlined text-[14px]">
                    bolt
                  </span>
                  {stage.ctaLabel}
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-outline-variant px-3 py-2 flex items-center justify-between text-xs text-on-surface-variant bg-surface">
              <span>Ask to tune CPU/RAM or launch test...</span>
              <span className="material-symbols-outlined text-[16px] text-primary">
                send
              </span>
            </div>
          </div>

          {/* Right Live Telemetry & Savings Card */}
          <div
            key={`right-${stage.id}`}
            className="lg:col-span-5 p-5 space-y-4 bg-surface-container-lowest animate-fade-slide-up"
          >
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs font-semibold text-on-surface">
                  {stage.rightTitle}
                </p>
                <p className="text-[11px] text-on-surface-variant font-mono">
                  {stage.rightSub}
                </p>
              </div>
              <span className="px-2.5 py-1 rounded-full bg-primary text-on-primary font-mono text-[11px] font-medium shadow-sm">
                {stage.badgeText}
              </span>
            </div>

            {/* Animated SVG Curve */}
            <div className="rounded-xl border border-outline-variant/80 bg-surface p-3">
              <svg
                viewBox="0 0 320 96"
                className="w-full h-24 overflow-visible"
                aria-label="Live performance and optimization telemetry curve"
              >
                <line
                  x1="10"
                  y1="22"
                  x2="310"
                  y2="22"
                  stroke="#D1D5DB"
                  strokeDasharray="4 4"
                />
                <text
                  x="12"
                  y="16"
                  fill="#95002A"
                  fontSize="9"
                  fontFamily="DM Mono, monospace"
                >
                  {stage.slaLabel}
                </text>
                <path
                  key={`path-${stage.id}`}
                  d={stage.svgPath}
                  fill="none"
                  stroke="#006A63"
                  strokeWidth="3"
                  strokeLinecap="round"
                  className="animate-draw-path"
                />
                <circle
                  cx={stage.midX}
                  cy={stage.midY}
                  r="4"
                  fill="#006A63"
                />
                <circle
                  cx={stage.dotX}
                  cy={stage.dotY}
                  r="9"
                  fill="#95002A"
                  opacity="0.16"
                />
                <circle
                  cx={stage.dotX}
                  cy={stage.dotY}
                  r="4.5"
                  fill="#95002A"
                />
                <text
                  x="168"
                  y="88"
                  fill="#006A63"
                  fontSize="9"
                  fontFamily="DM Mono, monospace"
                >
                  {stage.measuredLabel}
                </text>
              </svg>
            </div>

            <div className="grid grid-cols-3 gap-2.5">
              {stage.kpis.map((kpi) => (
                <div
                  key={kpi.label}
                  className="rounded-lg bg-surface-container-low border border-outline-variant/60 p-2.5"
                >
                  <p className="text-[10px] font-mono text-on-surface-variant">
                    {kpi.label}
                  </p>
                  <p
                    className={`text-sm font-mono font-semibold ${
                      kpi.tone === "secondary"
                        ? "text-secondary"
                        : kpi.tone === "primary"
                        ? "text-primary"
                        : "text-on-surface"
                    }`}
                  >
                    {kpi.value}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
