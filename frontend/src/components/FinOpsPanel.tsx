"use client";

import { useCallback, useEffect, useState } from "react";
import { InfoTooltip } from "@/components/InfoTooltip";
import { apiUrl } from "@/lib/api";
import type { FinopsReportResponse, GuardrailCheckItem, ProjectRecord } from "@/lib/types";

interface FinOpsPanelProps {
  project: ProjectRecord;
  onGoSandbox: () => void;
  onGoAdvisor: () => void;
  onPlanApplied: () => Promise<void> | void;
  onReportLoaded?: (report: FinopsReportResponse) => void;
  onAskCopilot: (promptText: string) => void;
}

type BundlePreviewTab = "deployment" | "pdb" | "quota" | "karpenter" | "keda";

export function FinOpsPanel({
  project,
  onGoSandbox,
  onGoAdvisor,
  onPlanApplied,
  onReportLoaded,
  onAskCopilot,
}: FinOpsPanelProps) {
  const [report, setReport] = useState<FinopsReportResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [applyingTuning, setApplyingTuning] = useState(false);
  const [fixingRuleId, setFixingRuleId] = useState<string | null>(null);
  const [runningAi, setRunningAi] = useState(false);
  const [costCenter, setCostCenter] = useState("aios-platform");
  const [environment, setEnvironment] = useState("production");
  const [yamlTab, setYamlTab] = useState<BundlePreviewTab>("deployment");
  const [copiedYaml, setCopiedYaml] = useState(false);
  const [showParamsGuide, setShowParamsGuide] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const syncReport = useCallback(
    (data: FinopsReportResponse) => {
      setReport(data);
      setCostCenter(data.cost_center);
      setEnvironment(data.environment);
      onReportLoaded?.(data);
    },
    [onReportLoaded]
  );

  const loadReport = useCallback(async () => {
    setLoading(true);
    try {
      const resp = await fetch(apiUrl(`/api/v1/finops/projects/${project.id}/report`));
      if (resp.ok) {
        const data: FinopsReportResponse = await resp.json();
        syncReport(data);
      }
    } finally {
      setLoading(false);
    }
  }, [project.id, syncReport]);

  useEffect(() => {
    setNotice(null);
    void loadReport();
  }, [loadReport]);

  const handleApplyTuning = async () => {
    setApplyingTuning(true);
    setNotice(null);
    try {
      const resp = await fetch(
        apiUrl(`/api/v1/finops/projects/${project.id}/apply-rightsizing`),
        { method: "POST" }
      );
      if (resp.ok) {
        const updated: FinopsReportResponse = await resp.json();
        syncReport(updated);
        await onPlanApplied();
        setNotice(
          `Saved "${updated.plan_tier}" as your active plan. Compare before vs after below or download the updated bundle.`
        );
      }
    } finally {
      setApplyingTuning(false);
    }
  };

  const handleFixCheck = async (
    ruleId: string,
    enable: boolean,
    kedaOverride?: boolean
  ) => {
    setFixingRuleId(ruleId);
    setNotice(null);
    try {
      const resp = await fetch(apiUrl(`/api/v1/finops/projects/${project.id}/fix-check`), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          rule_id: ruleId,
          enable,
          cost_center: costCenter.trim() || "aios-platform",
          environment: environment.trim() || "production",
          keda_enabled: kedaOverride ?? report?.keda.enabled ?? false,
        }),
      });
      if (resp.ok) {
        const updated: FinopsReportResponse = await resp.json();
        syncReport(updated);
        setNotice(
          ruleId === "all" && enable
            ? `AI applied all fixes (${updated.readiness_score}/100). deployment.yaml, pdb.yaml, resourcequota.yaml & your ZIP bundle are ready to download.`
            : ruleId === "keda_toggle"
            ? `Updated idle auto-scaling setting in your Kubernetes bundle.`
            : enable
            ? `AI applied fix for "${ruleId}" (${updated.readiness_score}/100). Your updated bundle & ZIP are ready below.`
            : `Reverted "${ruleId}" (${updated.readiness_score}/100) — left unfixed per your choice.`
        );
      }
    } finally {
      setFixingRuleId(null);
    }
  };

  const handleAskAiCopilotReview = async () => {
    if (!report) return;
    setRunningAi(true);
    setNotice(null);
    try {
      const resp = await fetch(apiUrl(`/api/v1/finops/projects/${project.id}/ai-review`), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          auto_fix: false,
          cost_center: costCenter.trim() || "aios-platform",
          environment: environment.trim() || "production",
          keda_enabled: report.keda.enabled,
        }),
      });
      if (resp.ok) {
        const updated: FinopsReportResponse = await resp.json();
        syncReport(updated);
      }
    } finally {
      setRunningAi(false);
    }

    const rs = report.rightsizing;
    const prev = report.previous_plan;
    const failing = report.guardrails
      .filter((g) => !g.passed)
      .map((g) => g.rule)
      .join(", ");
    onAskCopilot(
      `Review my FinOps & Kubernetes plan for "${report.project_name}" in simple plain English:\n` +
        `- Active Plan: ${report.plan_tier} (${rs.current_cpu_millicores}m CPU, ${rs.current_memory_mb}Mi RAM, ${rs.current_min_replicas}-${rs.current_max_replicas} pods, $${rs.current_monthly_cost_usd.toFixed(2)}/mo)\n` +
        (prev
          ? `- Previous Setup: ${prev.tier} (${prev.cpu_millicores}m CPU, ${prev.memory_mb}Mi RAM, $${prev.monthly_cost_usd.toFixed(2)}/mo)\n`
          : "") +
        (rs.has_sandbox_telemetry
          ? `- Sandbox Measured Peak: ${rs.measured_cpu_pct}% CPU, ${rs.measured_ram_mb}Mi RAM, ${rs.measured_p95_ms}ms p95 (SLA < ${report.sla_target_ms}ms) -> Suggested: ${rs.recommended_cpu_millicores}m CPU / ${rs.recommended_memory_mb}Mi RAM\n`
          : "") +
        `- Readiness Score: ${report.readiness_score}/100 | Unfixed checks: ${failing || "None"}\n` +
        `Tell me: (1) How good is this plan? (2) What should I expect in production? (3) Explain the 1-to-1 changes and which checks I should fix before downloading the ZIP bundle.`
    );
  };

  if (loading && !report) {
    return (
      <div className="bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-lg text-center font-body text-body-md text-on-surface-variant">
        Loading FinOps Comparison, Server Sizing &amp; AI Checks...
      </div>
    );
  }

  if (!report) {
    return null;
  }

  const activeYaml =
    yamlTab === "deployment"
      ? report.deployment_yaml || ""
      : yamlTab === "pdb"
      ? report.pdb_yaml
      : yamlTab === "quota"
      ? report.resource_quota_yaml
      : yamlTab === "karpenter"
      ? report.karpenter_nodepool_yaml
      : report.keda.keda_scaledobject_yaml;

  const handleCopyYaml = async () => {
    await navigator.clipboard.writeText(activeYaml);
    setCopiedYaml(true);
    window.setTimeout(() => setCopiedYaml(false), 1800);
  };

  const rs = report.rightsizing;
  const specUnchanged =
    rs.needs_change === false ||
    (rs.current_cpu_millicores === rs.recommended_cpu_millicores &&
      rs.current_memory_mb === rs.recommended_memory_mb &&
      rs.current_max_replicas === rs.recommended_max_replicas);

  const prev = report.previous_plan;
  const ai = report.ai_review;
  const fixedSet = new Set(report.fixed_rules || []);
  const unfixedCount = report.guardrails.filter((g) => g.fixable && !g.passed).length;
  const hasBundleUpdates = fixedSet.size > 0 || report.hardened;

  const cpuDiff = rs.recommended_cpu_millicores - rs.current_cpu_millicores;
  const ramDiff = rs.recommended_memory_mb - rs.current_memory_mb;

  const askRuleInCopilot = (g: GuardrailCheckItem) => {
    onAskCopilot(
      `Explain "${g.rule}" (${g.category}) for my project "${report.project_name}". Currently it is ${
        g.passed ? "PASSING" : "UNFIXED"
      } (${g.detail}). What actually changes in my Kubernetes files if I fix it, or what happens if I leave it unfixed?`
    );
  };

  return (
    <div className="flex flex-col gap-gutter-md">
      {/* 1. Header Strip */}
      <div className="bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-md flex flex-wrap items-center justify-between gap-gutter-sm">
        <div className="flex items-center gap-gutter-sm">
          <span className="material-symbols-outlined text-title-lg text-primary">policy</span>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-headline text-title-lg text-on-surface">
                FinOps &amp; Production Checks — {report.project_name}
              </h1>
              <span
                className={`px-2 py-0.5 rounded-full font-mono text-[11px] font-semibold ${
                  report.readiness_score >= 90
                    ? "bg-emerald-100 text-emerald-800"
                    : "bg-amber-100 text-amber-800"
                }`}
              >
                Readiness: {report.readiness_score}/100
              </span>
            </div>
            <p className="font-mono text-[12px] text-on-surface-variant">
              Active Plan: <strong className="text-on-surface">{report.plan_tier}</strong> (
              {report.cloud_provider.toUpperCase()} • {report.pricing_source})
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleAskAiCopilotReview()}
            disabled={runningAi}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-sm bg-primary text-on-primary hover:bg-primary-container font-body text-label-md disabled:opacity-50"
          >
            <span className="material-symbols-outlined text-[16px]">smart_toy</span>
            <span>{runningAi ? "Sending to AI..." : "Ask AI Copilot to Review"}</span>
          </button>
          <button
            type="button"
            onClick={onGoAdvisor}
            className="px-3 py-1.5 rounded-sm bg-surface-container-low text-on-surface border border-outline-variant font-body text-label-md hover:bg-surface-container-high"
          >
            Advisor
          </button>
          <button
            type="button"
            onClick={onGoSandbox}
            className="px-3 py-1.5 rounded-sm bg-surface-container-low text-on-surface border border-outline-variant font-body text-label-md hover:bg-surface-container-high"
          >
            ← Back to Sandbox
          </button>
        </div>
      </div>

      {notice && (
        <div className="rounded-md border border-secondary/40 bg-secondary-container/25 px-3.5 py-2.5 font-body text-body-sm text-on-surface flex flex-wrap items-center justify-between gap-2">
          <span>{notice}</span>
          {hasBundleUpdates && (
            <a
              href={apiUrl(`/api/v1/sandbox/projects/${project.id}/bundle.zip`)}
              className="font-mono text-[11px] text-secondary font-semibold underline hover:opacity-80"
            >
              Download Updated ZIP ↓
            </a>
          )}
        </div>
      )}

      {/* 2. Executive Cost Summary Strip */}
      <section className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="bg-surface-container-lowest border border-outline-variant rounded-md p-3">
          <div className="flex items-center gap-1">
            <span className="font-body text-[11px] text-on-surface-variant">
              Cost / 1M Requests
            </span>
            <InfoTooltip
              title="Cloud Cost per Million Requests"
              align="left"
              description={`At ${report.base_rps} RPS (~${report.unit_economics.monthly_requests_millions}M requests/month), this is your container cost for every 1 million API calls.`}
            />
          </div>
          <strong className="font-mono text-title-lg text-secondary block mt-0.5">
            ${report.unit_economics.plan_cost_per_million_usd.toFixed(3)}
          </strong>
          <span className="font-mono text-[10px] text-on-surface-variant block">
            Starting setup: ${report.unit_economics.baseline_cost_per_million_usd.toFixed(3)}
          </span>
        </div>

        <div className="bg-surface-container-lowest border border-outline-variant rounded-md p-3">
          <div className="flex items-center gap-1">
            <span className="font-body text-[11px] text-on-surface-variant">
              Monthly Traffic Volume
            </span>
            <InfoTooltip
              title="Projected Monthly Requests"
              description={`Calculated from your ${report.base_rps} RPS target running steady over a 30-day month (${report.base_rps} × 2.59M seconds).`}
            />
          </div>
          <strong className="font-mono text-title-lg text-on-surface block mt-0.5">
            {report.unit_economics.monthly_requests_millions}M
          </strong>
          <span className="font-mono text-[10px] text-on-surface-variant block">
            at {report.base_rps} RPS steady
          </span>
        </div>

        <div className="bg-surface-container-lowest border border-outline-variant rounded-md p-3">
          <div className="flex items-center gap-1">
            <span className="font-body text-[11px] text-on-surface-variant">
              Yearly Savings vs Baseline
            </span>
            <InfoTooltip
              title="Projected Yearly Savings"
              description="12-month cost difference between your original unoptimized sizing and this active plan."
            />
          </div>
          <strong
            className={`font-mono text-title-lg block mt-0.5 ${
              report.unit_economics.annual_savings_vs_baseline_usd >= 0
                ? "text-emerald-700"
                : "text-primary"
            }`}
          >
            ${report.unit_economics.annual_savings_vs_baseline_usd.toFixed(0)}/yr
          </strong>
          <span className="font-mono text-[10px] text-on-surface-variant block">
            Unused budget cut: {report.unit_economics.waste_reduction_pct}%
          </span>
        </div>

        <div className="bg-surface-container-lowest border border-outline-variant rounded-md p-3">
          <div className="flex items-center gap-1">
            <span className="font-body text-[11px] text-on-surface-variant">
              Full Server Cost / 1M Req
            </span>
            <InfoTooltip
              title="Full Cloud Server Unit Cost"
              align="right"
              description="Cost per 1M requests when paying for whole cloud Virtual Machine servers (using the recommended server option below)."
            />
          </div>
          <strong className="font-mono text-title-lg text-on-surface block mt-0.5">
            ${report.unit_economics.vm_node_cost_per_million_usd.toFixed(3)}
          </strong>
          <span className="font-mono text-[10px] text-on-surface-variant block">
            Includes full VM server count
          </span>
        </div>
      </section>

      {/* 3. 1-to-1 Before vs After Plan Comparison & Sandbox Usage */}
      <section className="bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-md flex flex-col gap-gutter-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <span className="material-symbols-outlined text-title-md text-secondary">
              compare_arrows
            </span>
            <h2 className="font-headline text-title-md text-on-surface">
              1-to-1 Plan Comparison: Before vs AI Suggested Changes
            </h2>
            <InfoTooltip
              title="Why Spec Comparison Is Shown"
              align="left"
              description="Shows side-by-side what plan you brought from Kubernetes Sandbox, what your app actually used under test load, and exact changes to resources, cost, and YAML safety."
            />
            <button
              type="button"
              onClick={() => setShowParamsGuide((v) => !v)}
              aria-expanded={showParamsGuide}
              title="Click to see what m, Mi, pods, and /mo mean"
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border font-mono text-[10px] transition-colors ${
                showParamsGuide
                  ? "bg-primary text-on-primary border-primary"
                  : "bg-surface-container-low text-on-surface-variant border-outline-variant hover:text-primary hover:border-primary/40"
              }`}
            >
              <span className="material-symbols-outlined text-[13px]">menu_book</span>
              <span>Parameters</span>
            </button>
          </div>
          {rs.has_sandbox_telemetry && (
            <span className="px-2 py-0.5 rounded-full bg-secondary-container text-on-secondary-container font-mono text-[11px]">
              From Sandbox Run #{rs.source_run_id} ({rs.source_run_driver})
            </span>
          )}
        </div>

        {showParamsGuide && (
          <div className="rounded border border-primary/30 bg-primary/5 p-3 text-xs flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <strong className="font-headline text-xs text-on-surface flex items-center gap-1.5">
                <span className="material-symbols-outlined text-[15px] text-primary">menu_book</span>
                <span>Parameter &amp; Unit Guide (Plain English)</span>
              </strong>
              <button
                type="button"
                onClick={() => setShowParamsGuide(false)}
                className="font-mono text-[10px] text-on-surface-variant hover:text-on-surface"
              >
                Close ✕
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 font-body text-[11px]">
              <div className="rounded bg-surface-container-lowest border border-outline-variant p-2">
                <strong className="font-mono text-primary block">m (e.g. 200m CPU)</strong>
                <span className="text-on-surface-variant">
                  <strong>Millicores</strong> — thousandths of 1 vCPU core (<code>1000m = 1 vCPU</code>, so <code>200m</code> is 20% of one CPU core).
                </span>
              </div>
              <div className="rounded bg-surface-container-lowest border border-outline-variant p-2">
                <strong className="font-mono text-primary block">Mi (e.g. 128Mi RAM)</strong>
                <span className="text-on-surface-variant">
                  <strong>Mebibytes</strong> — RAM memory limit (<code>1024Mi = 1 GiB</code>). Keeps your app from running out of memory and crashing.
                </span>
              </div>
              <div className="rounded bg-surface-container-lowest border border-outline-variant p-2">
                <strong className="font-mono text-primary block">pods (e.g. 2–4 pods)</strong>
                <span className="text-on-surface-variant">
                  <strong>App Containers</strong> — how many live copies run together (<code>min–max</code> auto-scaling range as traffic grows).
                </span>
              </div>
              <div className="rounded bg-surface-container-lowest border border-outline-variant p-2">
                <strong className="font-mono text-primary block">/mo (e.g. $10.11/mo)</strong>
                <span className="text-on-surface-variant">
                  <strong>Monthly Cost</strong> — projected 30-day (730-hour) cloud bill for those pods or servers.
                </span>
              </div>
            </div>
          </div>
        )}

        {!rs.has_sandbox_telemetry ? (
          <div className="rounded border border-dashed border-outline-variant p-4 flex flex-wrap items-center justify-between gap-3 bg-surface-container-low/40">
            <p className="font-body text-body-sm text-on-surface-variant">{rs.summary}</p>
            <button
              type="button"
              onClick={onGoSandbox}
              className="px-3 py-1.5 rounded-sm bg-primary text-on-primary font-body text-label-md shrink-0"
            >
              Run Kubernetes Sandbox First →
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 font-mono text-xs">
            <div className="rounded border border-outline-variant bg-surface-container-low/50 p-3">
              <span className="text-[10px] uppercase text-on-surface-variant block">
                ACTIVE SANDBOX PLAN
              </span>
              <div className="mt-1 text-on-surface font-semibold">
                {rs.current_cpu_millicores}m CPU • {rs.current_memory_mb}Mi RAM
              </div>
              <div className="text-on-surface-variant text-[11px] mt-0.5">
                {rs.current_min_replicas}–{rs.current_max_replicas} pods • $
                {rs.current_monthly_cost_usd.toFixed(2)}/mo
              </div>
            </div>

            <div className="rounded border border-secondary/40 bg-secondary-container/15 p-3">
              <span className="text-[10px] uppercase text-secondary block font-semibold">
                ACTUAL PEAK USED IN TEST
              </span>
              <div className="mt-1 text-on-surface font-semibold">
                {rs.measured_cpu_pct}% CPU • {rs.measured_ram_mb}Mi RAM
              </div>
              <div className="text-on-surface-variant text-[11px] mt-0.5">
                Response p95: {rs.measured_p95_ms}ms • Unused RAM: {rs.ram_slack_pct}%
              </div>
            </div>

            <div
              className={`rounded p-3 ${
                specUnchanged
                  ? "border border-emerald-300 bg-emerald-50/40"
                  : "border-2 border-primary bg-primary/5"
              }`}
            >
              <span
                className={`text-[10px] uppercase block font-semibold ${
                  specUnchanged ? "text-emerald-700" : "text-primary"
                }`}
              >
                {specUnchanged ? "ALREADY AT OPTIMAL SIZE" : "AI SUGGESTED TARGET (2X SAFE)"}
              </span>
              <div className="mt-1 text-on-surface font-semibold">
                {rs.recommended_cpu_millicores}m CPU • {rs.recommended_memory_mb}Mi RAM
              </div>
              <div className="text-emerald-700 text-[11px] font-semibold mt-0.5">
                {specUnchanged
                  ? `$${rs.recommended_monthly_cost_usd.toFixed(2)}/mo • No CPU/RAM change needed`
                  : `$${rs.recommended_monthly_cost_usd.toFixed(2)}/mo (${
                      rs.monthly_savings_usd >= 0
                        ? `Saves $${rs.monthly_savings_usd}/mo`
                        : `+$${Math.abs(rs.monthly_savings_usd)}/mo for SLA`
                    })`}
              </div>
            </div>
          </div>
        )}

        {/* Explicit 1-to-1 Diff Matrix */}
        <div className="overflow-x-auto rounded border border-outline-variant">
          <table className="w-full text-left border-collapse font-mono text-[11px]">
            <thead>
              <tr className="border-b border-outline-variant bg-surface-container-low text-on-surface-variant">
                <th className="py-2 px-3">Setting / Protection</th>
                <th className="py-2 px-3">
                  Before ({prev ? prev.source_label : "Initial Setup"})
                </th>
                <th className="py-2 px-3">Current Active ({report.plan_tier})</th>
                <th className="py-2 px-3">AI Suggested / Target State</th>
                <th className="py-2 px-3">Change / Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-outline-variant/60">
              <tr>
                <td className="py-2 px-3 font-semibold text-on-surface">Pod CPU Limit</td>
                <td className="py-2 px-3 text-on-surface-variant">
                  {prev ? `${prev.cpu_millicores}m` : "—"}
                </td>
                <td className="py-2 px-3 text-on-surface">{rs.current_cpu_millicores}m</td>
                <td className="py-2 px-3 font-semibold text-on-surface">
                  {rs.recommended_cpu_millicores}m
                </td>
                <td className="py-2 px-3">
                  {cpuDiff === 0 ? (
                    <span className="text-emerald-700">Kept (Optimal)</span>
                  ) : cpuDiff < 0 ? (
                    <span className="text-emerald-700 font-semibold">{cpuDiff}m (Trims slack)</span>
                  ) : (
                    <span className="text-primary font-semibold">+{cpuDiff}m (More power)</span>
                  )}
                </td>
              </tr>
              <tr>
                <td className="py-2 px-3 font-semibold text-on-surface">Pod Memory (RAM)</td>
                <td className="py-2 px-3 text-on-surface-variant">
                  {prev ? `${prev.memory_mb}Mi` : "—"}
                </td>
                <td className="py-2 px-3 text-on-surface">{rs.current_memory_mb}Mi</td>
                <td className="py-2 px-3 font-semibold text-on-surface">
                  {rs.recommended_memory_mb}Mi
                </td>
                <td className="py-2 px-3">
                  {ramDiff === 0 ? (
                    <span className="text-emerald-700">Kept (2x safe floor)</span>
                  ) : ramDiff < 0 ? (
                    <span className="text-emerald-700 font-semibold">{ramDiff}Mi (Saves RAM)</span>
                  ) : (
                    <span className="text-primary font-semibold">+{ramDiff}Mi (Prevents OOM)</span>
                  )}
                </td>
              </tr>
              <tr>
                <td className="py-2 px-3 font-semibold text-on-surface">Auto-Scale Pods</td>
                <td className="py-2 px-3 text-on-surface-variant">
                  {prev ? `${prev.min_replicas}–${prev.max_replicas} pods` : "—"}
                </td>
                <td className="py-2 px-3 text-on-surface">
                  {rs.current_min_replicas}–{rs.current_max_replicas} pods
                </td>
                <td className="py-2 px-3 font-semibold text-on-surface">
                  {rs.recommended_min_replicas}–{rs.recommended_max_replicas} pods
                </td>
                <td className="py-2 px-3">
                  {rs.recommended_max_replicas === rs.current_max_replicas ? (
                    <span className="text-emerald-700">Unchanged</span>
                  ) : (
                    <span className="text-primary font-semibold">
                      Max pods → {rs.recommended_max_replicas}
                    </span>
                  )}
                </td>
              </tr>
              <tr>
                <td className="py-2 px-3 font-semibold text-on-surface">Monthly Pod Spend</td>
                <td className="py-2 px-3 text-on-surface-variant">
                  {prev ? `$${prev.monthly_cost_usd.toFixed(2)}/mo` : "—"}
                </td>
                <td className="py-2 px-3 text-on-surface">
                  ${rs.current_monthly_cost_usd.toFixed(2)}/mo
                </td>
                <td className="py-2 px-3 font-semibold text-on-surface">
                  ${rs.recommended_monthly_cost_usd.toFixed(2)}/mo
                </td>
                <td className="py-2 px-3">
                  {rs.monthly_savings_usd === 0 ? (
                    <span className="text-emerald-700">$0 delta</span>
                  ) : rs.monthly_savings_usd > 0 ? (
                    <span className="text-emerald-700 font-semibold">
                      -${rs.monthly_savings_usd.toFixed(2)}/mo saved
                    </span>
                  ) : (
                    <span className="text-primary font-semibold">
                      +${Math.abs(rs.monthly_savings_usd).toFixed(2)}/mo
                    </span>
                  )}
                </td>
              </tr>
              <tr>
                <td className="py-2 px-3 font-semibold text-on-surface">Non-Root Container Security</td>
                <td className="py-2 px-3 text-on-surface-variant">Root (Default)</td>
                <td className="py-2 px-3">
                  {fixedSet.has("non_root") ? (
                    <span className="text-emerald-700 font-semibold">runAsNonRoot (UID 10001)</span>
                  ) : (
                    <span className="text-amber-700">Root (Unfixed)</span>
                  )}
                </td>
                <td className="py-2 px-3 text-on-surface">runAsNonRoot: true in deployment.yaml</td>
                <td className="py-2 px-3">
                  {fixedSet.has("non_root") ? (
                    <span className="text-emerald-700 font-semibold">Applied ✓</span>
                  ) : (
                    <span className="text-amber-700">Fix below</span>
                  )}
                </td>
              </tr>
              <tr>
                <td className="py-2 px-3 font-semibold text-on-surface">
                  Zero-Downtime Shield (PDB) &amp; Spend Cap
                </td>
                <td className="py-2 px-3 text-on-surface-variant">None in bundle</td>
                <td className="py-2 px-3">
                  {fixedSet.has("pdb") && fixedSet.has("resource_quota") ? (
                    <span className="text-emerald-700 font-semibold">pdb.yaml + resourcequota.yaml</span>
                  ) : (
                    <span className="text-amber-700">
                      {[
                        fixedSet.has("pdb") ? "PDB ✓" : "Missing PDB",
                        fixedSet.has("resource_quota") ? "Quota ✓" : "Missing Quota",
                      ].join(" • ")}
                    </span>
                  )}
                </td>
                <td className="py-2 px-3 text-on-surface">Included inside ZIP bundle</td>
                <td className="py-2 px-3">
                  {fixedSet.has("pdb") && fixedSet.has("resource_quota") ? (
                    <span className="text-emerald-700 font-semibold">Applied ✓</span>
                  ) : (
                    <span className="text-amber-700">Fix below</span>
                  )}
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="font-body text-body-sm text-on-surface-variant max-w-2xl">
            {ai?.spec_explanation || rs.summary}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleAskAiCopilotReview()}
              disabled={runningAi}
              className="px-3 py-1.5 rounded-sm border border-outline-variant bg-surface-container-low text-on-surface hover:bg-surface-container-high font-body text-label-md"
            >
              Explain Diff in AI Copilot
            </button>
            <button
              type="button"
              onClick={handleApplyTuning}
              disabled={applyingTuning || specUnchanged || !rs.has_sandbox_telemetry}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-sm bg-primary text-on-primary hover:bg-primary-container font-body text-label-md disabled:opacity-50"
            >
              <span className="material-symbols-outlined text-[16px]">
                {specUnchanged ? "check_circle" : "auto_fix_high"}
              </span>
              <span>
                {applyingTuning
                  ? "Saving..."
                  : specUnchanged
                  ? "Already at Best Safe Size"
                  : "Apply Tuned Plan"}
              </span>
            </button>
          </div>
        </div>
      </section>

      {/* 4. Cloud Server Sizing */}
      <section className="bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-md flex flex-col gap-gutter-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <span className="material-symbols-outlined text-title-md text-primary">dns</span>
            <h2 className="font-headline text-title-md text-on-surface">
              Cloud Server Sizing ({report.cloud_provider.toUpperCase()} Virtual Machines)
            </h2>
            <InfoTooltip
              title="Why Whole Server Sizing Matters"
              align="left"
              description="Cloud providers bill by whole Virtual Machine servers. This shows how many pods fit cleanly on each VM size (reserving ~10% for Kubernetes system overhead) and what your real monthly server bill looks like."
            />
          </div>
          <span className="font-mono text-[11px] text-secondary">{report.pricing_source}</span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse font-mono text-[11px]">
            <thead>
              <tr className="border-b border-outline-variant text-on-surface-variant bg-surface-container-low">
                <th className="py-2 px-2.5">Server Type</th>
                <th className="py-2 px-2.5">Price / Server</th>
                <th className="py-2 px-2.5">Pods / Server</th>
                <th className="py-2 px-2.5">Servers Needed</th>
                <th className="py-2 px-2.5">Server Space Used</th>
                <th className="py-2 px-2.5">Monthly Server Bill</th>
              </tr>
            </thead>
            <tbody>
              {report.node_options.map((opt) => (
                <tr
                  key={opt.sku_name}
                  className={`border-b border-outline-variant/60 ${
                    opt.recommended ? "bg-secondary-container/15" : ""
                  }`}
                >
                  <td className="py-2 px-2.5">
                    <div className="font-semibold text-on-surface flex items-center gap-1.5">
                      <span>{opt.sku_name}</span>
                      {opt.recommended && (
                        <span className="px-1.5 py-0.5 rounded bg-secondary text-white text-[9px]">
                          BEST BACKUP FIT
                        </span>
                      )}
                    </div>
                    <span className="text-[10px] text-on-surface-variant">
                      {opt.vcpu} vCPU • {opt.memory_gb} GiB RAM
                    </span>
                    {opt.ha_warning && (
                      <span className="block text-[10px] text-primary">
                        Only 1 server — app goes offline if this VM restarts
                      </span>
                    )}
                  </td>
                  <td className="py-2 px-2.5">${opt.monthly_node_cost_usd.toFixed(2)}/mo</td>
                  <td className="py-2 px-2.5">{opt.pods_per_node} pods</td>
                  <td className="py-2 px-2.5">
                    {opt.nodes_needed_min}–{opt.nodes_needed_peak} servers
                  </td>
                  <td className="py-2 px-2.5">
                    <div>
                      CPU {opt.cpu_pack_pct}% • RAM {opt.ram_pack_pct}%
                    </div>
                    <div className="h-1.5 w-24 rounded-full bg-surface-container-high overflow-hidden mt-1">
                      <div
                        className="h-full bg-secondary"
                        style={{ width: `${Math.min(100, opt.cpu_pack_pct)}%` }}
                      />
                    </div>
                  </td>
                  <td className="py-2 px-2.5 font-semibold text-on-surface">
                    ${opt.total_monthly_cost_min_usd.toFixed(2)}/mo
                    <span className="block text-[10px] text-on-surface-variant font-normal">
                      Peak: ${opt.total_monthly_cost_peak_usd.toFixed(2)}/mo
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* 5. AI-Involved Production Safety, Cost Checks & Updated Bundle Download */}
      <section className="bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-md flex flex-col gap-gutter-md">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <span className="material-symbols-outlined text-title-md text-secondary">security</span>
            <h2 className="font-headline text-title-md text-on-surface">
              Production Safety &amp; Cost Checks ({report.readiness_score}/100)
            </h2>
            <InfoTooltip
              title="AI-Assisted YAML Checks"
              align="left"
              description="AI reviews your real deployment.yaml and cluster files. Fix individual rules or all rules at once — each fix directly updates deployment.yaml and your downloadable Sandbox ZIP bundle."
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {unfixedCount > 0 ? (
              <button
                type="button"
                onClick={() => void handleFixCheck("all", true)}
                disabled={fixingRuleId !== null || runningAi}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-sm bg-primary text-on-primary hover:bg-primary-container font-body text-label-md disabled:opacity-50"
              >
                <span className="material-symbols-outlined text-[16px]">auto_awesome</span>
                <span>
                  {fixingRuleId === "all"
                    ? "AI Fixing Manifests..."
                    : `Let AI Fix All (${unfixedCount}) & Update Bundle`}
                </span>
              </button>
            ) : (
              <span className="inline-flex items-center gap-1 px-3 py-1.5 rounded-sm bg-emerald-700 text-white font-body text-label-md">
                <span className="material-symbols-outlined text-[16px]">verified</span>
                <span>All Fixes Applied (100/100)</span>
              </span>
            )}

            {hasBundleUpdates && (
              <a
                href={apiUrl(`/api/v1/sandbox/projects/${project.id}/bundle.zip`)}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-sm bg-secondary text-white hover:opacity-90 font-body text-label-md"
              >
                <span className="material-symbols-outlined text-[16px]">download</span>
                <span>Download Updated Bundle (.zip)</span>
              </a>
            )}
          </div>
        </div>

        {/* AI Plan Review & What to Expect directly inside Checks section */}
        {ai && (
          <div className="rounded border border-primary/25 bg-primary/5 p-3.5 flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="material-symbols-outlined text-[18px] text-primary">
                  psychology
                </span>
                <strong className="font-headline text-sm text-on-surface">
                  AI Verdict: {ai.verdict_badge}
                </strong>
                <span className="font-mono text-[10px] text-on-surface-variant">
                  • {ai.powered_by}
                </span>
              </div>
              <button
                type="button"
                onClick={() => void handleAskAiCopilotReview()}
                disabled={runningAi}
                className="px-2.5 py-1 rounded-sm border border-outline-variant bg-surface-container-lowest font-mono text-[11px] text-primary hover:bg-surface-container-low"
              >
                {runningAi ? "Sending..." : "Open Full Explanation in AI Copilot →"}
              </button>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
              <div>
                <p className="font-body text-on-surface leading-relaxed">{ai.headline}</p>
                <p className="font-body text-[11px] text-on-surface-variant mt-1">
                  <strong>What to Expect:</strong> {ai.what_to_expect}
                </p>
              </div>
              <div>
                <strong className="font-mono text-[10px] uppercase text-on-surface-variant block">
                  AI Notes &amp; Next Capability
                </strong>
                <ul className="list-disc pl-4 space-y-0.5 font-body text-[11px] text-on-surface mt-0.5">
                  {ai.problems_and_next_steps.map((item, idx) => (
                    <li key={idx}>{item}</li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        )}

        {/* Team Cost Tags & Idle Scaling Controls */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end rounded bg-surface-container-low/60 border border-outline-variant p-3">
          <div>
            <label className="font-body text-[11px] text-on-surface-variant block mb-1">
              Team / Cost Center Tag
            </label>
            <input
              type="text"
              value={costCenter}
              onChange={(e) => setCostCenter(e.target.value)}
              className="w-full rounded-sm border border-outline-variant bg-surface-container-lowest px-2.5 py-1.5 font-mono text-xs text-on-surface"
            />
          </div>
          <div>
            <label className="font-body text-[11px] text-on-surface-variant block mb-1">
              Environment Tag
            </label>
            <input
              type="text"
              value={environment}
              onChange={(e) => setEnvironment(e.target.value)}
              className="w-full rounded-sm border border-outline-variant bg-surface-container-lowest px-2.5 py-1.5 font-mono text-xs text-on-surface"
            />
          </div>
          <label className="inline-flex items-center gap-2 cursor-pointer py-1.5 font-body text-xs text-on-surface">
            <input
              type="checkbox"
              checked={report.keda.enabled}
              onChange={(e) => void handleFixCheck("keda_toggle", true, e.target.checked)}
              disabled={fixingRuleId !== null || runningAi}
              className="accent-secondary h-4 w-4"
            />
            <span>
              Scale to Zero When Idle via KEDA (~${report.keda.keda_offpeak_monthly_usd.toFixed(0)}
              /mo off-peak, -{report.keda.estimated_offpeak_savings_pct}%)
            </span>
          </label>
        </div>

        {/* 8-Rule Audit Grid with Per-Rule "Fix with AI" or Leave Unfixed */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {report.guardrails.map((g) => (
            <div
              key={g.id}
              className={`rounded border p-3 flex flex-col justify-between gap-2 text-xs ${
                g.passed
                  ? "border-emerald-200 bg-emerald-50/40"
                  : "border-amber-200 bg-amber-50/50"
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <span className="font-mono text-[10px] uppercase text-on-surface-variant block">
                    {g.category}
                  </span>
                  <strong className="font-body text-on-surface block">{g.rule}</strong>
                  <span className="font-body text-[11px] text-on-surface-variant">{g.detail}</span>
                </div>
                <span
                  className={`px-2 py-0.5 rounded-full font-mono text-[10px] font-semibold shrink-0 ${
                    g.passed ? "bg-emerald-700 text-white" : "bg-amber-600 text-white"
                  }`}
                >
                  {g.passed ? "PASS" : "FIX"}
                </span>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-outline-variant/40">
                <button
                  type="button"
                  onClick={() => askRuleInCopilot(g)}
                  className="font-mono text-[10px] text-on-surface-variant hover:text-primary underline"
                >
                  Ask Copilot why
                </button>
                {g.fixable && (
                  <div className="flex items-center gap-1.5">
                    {!g.passed ? (
                      <button
                        type="button"
                        onClick={() => void handleFixCheck(g.id, true)}
                        disabled={fixingRuleId !== null}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-sm bg-primary text-on-primary hover:bg-primary-container font-mono text-[10px] disabled:opacity-50"
                      >
                        <span className="material-symbols-outlined text-[13px]">auto_fix_high</span>
                        <span>{fixingRuleId === g.id ? "Fixing..." : "Fix with AI"}</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleFixCheck(g.id, false)}
                        disabled={fixingRuleId !== null}
                        className="px-2 py-0.5 rounded-sm border border-outline-variant bg-surface-container-lowest text-on-surface-variant hover:text-on-surface font-mono text-[10px] disabled:opacity-50"
                        title="Opt out of this fix if you prefer not to apply it"
                      >
                        {fixingRuleId === g.id ? "Updating..." : "Leave Unfixed"}
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>

        {/* Live Updated Bundle Files Viewer */}
        <div className="pt-2 border-t border-outline-variant flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: "deployment", label: "deployment.yaml (Live Updated)" },
                  { id: "pdb", label: "pdb.yaml" },
                  { id: "quota", label: "resourcequota.yaml" },
                  { id: "karpenter", label: "karpenter-nodepool.yaml" },
                  { id: "keda", label: "keda-scaledobject.yaml" },
                ] as { id: BundlePreviewTab; label: string }[]
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setYamlTab(t.id)}
                  className={`px-2.5 py-1 rounded-sm font-mono text-[11px] border ${
                    yamlTab === t.id
                      ? "bg-primary text-on-primary border-primary"
                      : "bg-surface-container-low text-on-surface border-outline-variant"
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleCopyYaml}
                className="px-2.5 py-1 rounded-sm border border-outline-variant bg-surface-container-lowest font-mono text-[11px] text-on-surface hover:bg-surface-container-low"
              >
                {copiedYaml ? "Copied ✓" : "Copy YAML"}
              </button>
              {hasBundleUpdates && (
                <a
                  href={apiUrl(`/api/v1/sandbox/projects/${project.id}/bundle.zip`)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-sm bg-secondary text-white font-mono text-[11px] hover:opacity-90"
                >
                  <span className="material-symbols-outlined text-[14px]">download</span>
                  <span>Download ZIP</span>
                </a>
              )}
            </div>
          </div>
          <pre className="rounded border border-outline-variant bg-surface-container-low p-3 font-mono text-[11px] text-on-surface overflow-x-auto leading-relaxed">
            {activeYaml}
          </pre>
        </div>
      </section>
    </div>
  );
}
