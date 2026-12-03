"use client";

import { useCallback, useEffect, useState } from "react";
import { InfoTooltip } from "@/components/InfoTooltip";
import { apiUrl } from "@/lib/api";
import type { FinopsReportResponse, ProjectRecord } from "@/lib/types";

interface FinOpsPanelProps {
  project: ProjectRecord;
  onGoSandbox: () => void;
  onGoAdvisor: () => void;
  onPlanApplied: () => Promise<void> | void;
}

type GuardYamlTab = "pdb" | "quota" | "karpenter" | "keda";

export function FinOpsPanel({
  project,
  onGoSandbox,
  onGoAdvisor,
  onPlanApplied,
}: FinOpsPanelProps) {
  const [report, setReport] = useState<FinopsReportResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [applyingRightsizing, setApplyingRightsizing] = useState(false);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [costCenter, setCostCenter] = useState("aios-platform");
  const [environment, setEnvironment] = useState("production");
  const [yamlTab, setYamlTab] = useState<GuardYamlTab>("pdb");
  const [copiedYaml, setCopiedYaml] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const loadReport = useCallback(async () => {
    setLoading(true);
    try {
      const resp = await fetch(apiUrl(`/api/v1/finops/projects/${project.id}/report`));
      if (resp.ok) {
        const data: FinopsReportResponse = await resp.json();
        setReport(data);
        setCostCenter(data.cost_center);
        setEnvironment(data.environment);
      }
    } finally {
      setLoading(false);
    }
  }, [project.id]);

  useEffect(() => {
    setNotice(null);
    void loadReport();
  }, [loadReport]);

  const handleApplyRightsizing = async () => {
    setApplyingRightsizing(true);
    setNotice(null);
    try {
      const resp = await fetch(
        apiUrl(`/api/v1/finops/projects/${project.id}/apply-rightsizing`),
        { method: "POST" }
      );
      if (resp.ok) {
        const updated: FinopsReportResponse = await resp.json();
        setReport(updated);
        await onPlanApplied();
        setNotice(
          `Saved "${updated.plan_tier}" as your active plan. Re-run Kubernetes Sandbox to verify it!`
        );
      }
    } finally {
      setApplyingRightsizing(false);
    }
  };

  const handleUpdatePolicy = async (nextHardened: boolean, nextKeda: boolean) => {
    setSavingPolicy(true);
    setNotice(null);
    try {
      const resp = await fetch(apiUrl(`/api/v1/finops/projects/${project.id}/harden`), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          hardened: nextHardened,
          keda_enabled: nextKeda,
          cost_center: costCenter.trim() || "aios-platform",
          environment: environment.trim() || "production",
        }),
      });
      if (resp.ok) {
        const updated: FinopsReportResponse = await resp.json();
        setReport(updated);
        setNotice(
          nextHardened
            ? `Production Guardrails hardened (${updated.readiness_score}/100 readiness).`
            : "Guardrail policy updated."
        );
      }
    } finally {
      setSavingPolicy(false);
    }
  };

  if (loading && !report) {
    return (
      <div className="bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-lg text-center font-body text-body-md text-on-surface-variant">
        Calculating Node Bin-Packing, Unit Economics &amp; Security Audit...
      </div>
    );
  }

  if (!report) {
    return null;
  }

  const activeYaml =
    yamlTab === "pdb"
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
    rs.current_cpu_millicores === rs.recommended_cpu_millicores &&
    rs.current_memory_mb === rs.recommended_memory_mb &&
    rs.current_max_replicas === rs.recommended_max_replicas;

  return (
    <div className="flex flex-col gap-gutter-md">
      {/* 1. Header Strip */}
      <div className="bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-md flex flex-wrap items-center justify-between gap-gutter-sm">
        <div className="flex items-center gap-gutter-sm">
          <span className="material-symbols-outlined text-title-lg text-primary">policy</span>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-headline text-title-lg text-on-surface">
                FinOps &amp; Production Guardrails — {report.project_name}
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

        <div className="flex items-center gap-2">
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
        <div className="rounded-md border border-secondary/40 bg-secondary-container/25 px-3.5 py-2.5 font-body text-body-sm text-on-surface">
          {notice}
        </div>
      )}

      {/* 2. Executive Unit Economics Strip */}
      <section className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="bg-surface-container-lowest border border-outline-variant rounded-md p-3">
          <div className="flex items-center gap-1">
            <span className="font-body text-[11px] text-on-surface-variant">
              Cost / 1M Requests
            </span>
            <InfoTooltip
              title="Cloud Cost per Million Requests"
              align="left"
              description={`At ${report.base_rps} RPS (~${report.unit_economics.monthly_requests_millions}M requests/month), this is your pod compute cost for every 1 million API requests.`}
            />
          </div>
          <strong className="font-mono text-title-lg text-secondary block mt-0.5">
            ${report.unit_economics.plan_cost_per_million_usd.toFixed(3)}
          </strong>
          <span className="font-mono text-[10px] text-on-surface-variant block">
            Baseline: ${report.unit_economics.baseline_cost_per_million_usd.toFixed(3)}
          </span>
        </div>

        <div className="bg-surface-container-lowest border border-outline-variant rounded-md p-3">
          <div className="flex items-center gap-1">
            <span className="font-body text-[11px] text-on-surface-variant">
              Monthly Traffic Volume
            </span>
            <InfoTooltip
              title="Total Monthly Requests"
              description={`Calculated from your ${report.base_rps} Base RPS running 24/7 over a 30-day month (${report.base_rps} × 2.59M seconds).`}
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
              Annual Savings vs Baseline
            </span>
            <InfoTooltip
              title="Projected Yearly Savings"
              description="12-month cost difference between your unoptimized starting configuration and this optimized plan."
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
            Pod waste cut: {report.unit_economics.waste_reduction_pct}%
          </span>
        </div>

        <div className="bg-surface-container-lowest border border-outline-variant rounded-md p-3">
          <div className="flex items-center gap-1">
            <span className="font-body text-[11px] text-on-surface-variant">
              VM Cost / 1M Req
            </span>
            <InfoTooltip
              title="True Whole-VM Unit Cost"
              align="right"
              description="Real cost per 1M requests when paying for full cloud Virtual Machines (using the recommended VM node tier below)."
            />
          </div>
          <strong className="font-mono text-title-lg text-on-surface block mt-0.5">
            ${report.unit_economics.vm_node_cost_per_million_usd.toFixed(3)}
          </strong>
          <span className="font-mono text-[10px] text-on-surface-variant block">
            Includes full VM bin-packing
          </span>
        </div>
      </section>

      {/* 3. Sandbox-Measured Rightsizing Diff */}
      <section className="bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-md flex flex-col gap-gutter-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <span className="material-symbols-outlined text-title-md text-secondary">tune</span>
            <h2 className="font-headline text-title-md text-on-surface">
              Sandbox-Measured Rightsizing Diff
            </h2>
            <InfoTooltip
              title="Rightsizing From Real Test Usage"
              align="left"
              description="Uses your latest Kubernetes Sandbox run (real CPU %, memory used in MiB, and response latency) to trim unused pod allocation while keeping a 2x memory safety buffer."
            />
          </div>
          {rs.has_sandbox_telemetry && (
            <span className="px-2 py-0.5 rounded-full bg-secondary-container text-on-secondary-container font-mono text-[11px]">
              Grounded in Run #{rs.source_run_id} ({rs.source_run_driver})
            </span>
          )}
        </div>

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
          <div className="flex flex-col gap-3">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 font-mono text-xs">
              <div className="rounded border border-outline-variant bg-surface-container-low/50 p-3">
                <span className="text-[10px] uppercase text-on-surface-variant block">
                  CURRENT ALLOCATED SPEC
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
                  REAL SANDBOX PEAK MEASURED
                </span>
                <div className="mt-1 text-on-surface font-semibold">
                  {rs.measured_cpu_pct}% CPU • {rs.measured_ram_mb}Mi RAM
                </div>
                <div className="text-on-surface-variant text-[11px] mt-0.5">
                  Measured p95: {rs.measured_p95_ms}ms • RAM Slack: {rs.ram_slack_pct}%
                </div>
              </div>

              <div className="rounded border-2 border-primary bg-primary/5 p-3">
                <span className="text-[10px] uppercase text-primary block font-semibold">
                  RECOMMENDED RIGHTSIZE (2X SAFE)
                </span>
                <div className="mt-1 text-on-surface font-semibold">
                  {rs.recommended_cpu_millicores}m CPU • {rs.recommended_memory_mb}Mi RAM
                </div>
                <div className="text-emerald-700 text-[11px] font-semibold mt-0.5">
                  ${rs.recommended_monthly_cost_usd.toFixed(2)}/mo (
                  {rs.monthly_savings_usd >= 0 ? `Saves $${rs.monthly_savings_usd}/mo` : `+$${Math.abs(rs.monthly_savings_usd)}/mo for SLA`})
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-body text-body-sm text-on-surface-variant">{rs.summary}</p>
              <button
                type="button"
                onClick={handleApplyRightsizing}
                disabled={applyingRightsizing || specUnchanged}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-sm bg-primary text-on-primary hover:bg-primary-container font-body text-label-md disabled:opacity-50"
              >
                <span className="material-symbols-outlined text-[16px]">auto_fix_high</span>
                <span>
                  {applyingRightsizing
                    ? "Saving..."
                    : specUnchanged
                    ? "Already Rightsized"
                    : "Apply Rightsized Plan"}
                </span>
              </button>
            </div>
          </div>
        )}
      </section>

      {/* 4. Worker Node Bin-Packing (Cast AI / Karpenter Style) */}
      <section className="bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-md flex flex-col gap-gutter-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <span className="material-symbols-outlined text-title-md text-primary">dns</span>
            <h2 className="font-headline text-title-md text-on-surface">
              Real Worker Node Bin-Packing ({report.cloud_provider.toUpperCase()} VMs)
            </h2>
            <InfoTooltip
              title="Why Worker Node Packing Matters"
              align="left"
              description="Clouds bill for whole Virtual Machine nodes, not individual pod slices. This packs your pods onto real provider VMs (reserving ~10% CPU / 160Mi for Kubernetes kubelet) to show your true node bill."
            />
          </div>
          <span className="font-mono text-[11px] text-secondary">{report.pricing_source}</span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse font-mono text-[11px]">
            <thead>
              <tr className="border-b border-outline-variant text-on-surface-variant bg-surface-container-low">
                <th className="py-2 px-2.5">Cloud VM Node</th>
                <th className="py-2 px-2.5">Node Cost</th>
                <th className="py-2 px-2.5">Pods / VM</th>
                <th className="py-2 px-2.5">Nodes (Min–Peak)</th>
                <th className="py-2 px-2.5">Bin-Pack Density</th>
                <th className="py-2 px-2.5">True VM Bill</th>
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
                          BEST HA FIT
                        </span>
                      )}
                    </div>
                    <span className="text-[10px] text-on-surface-variant">
                      {opt.vcpu} vCPU • {opt.memory_gb} GiB
                    </span>
                    {opt.ha_warning && (
                      <span className="block text-[10px] text-primary">{opt.ha_warning}</span>
                    )}
                  </td>
                  <td className="py-2 px-2.5">${opt.monthly_node_cost_usd.toFixed(2)}/mo</td>
                  <td className="py-2 px-2.5">{opt.pods_per_node} pods</td>
                  <td className="py-2 px-2.5">
                    {opt.nodes_needed_min}–{opt.nodes_needed_peak} VMs
                  </td>
                  <td className="py-2 px-2.5">
                    <div>CPU {opt.cpu_pack_pct}% • RAM {opt.ram_pack_pct}%</div>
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

      {/* 5. Production Security, HA Guardrails & KEDA Scale-to-Zero */}
      <section className="bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-md flex flex-col gap-gutter-md">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <span className="material-symbols-outlined text-title-md text-secondary">security</span>
            <h2 className="font-headline text-title-md text-on-surface">
              Production Guardrails &amp; KEDA Autoscaling ({report.readiness_score}/100)
            </h2>
            <InfoTooltip
              title="Production Readiness Audit"
              align="left"
              description="Checks your Kubernetes YAML for zero-downtime protection (PodDisruptionBudget), non-root container security, spending ResourceQuotas, and cost-tracking labels."
            />
          </div>

          <button
            type="button"
            onClick={() => void handleUpdatePolicy(!report.hardened, report.keda.enabled)}
            disabled={savingPolicy}
            className={`px-3.5 py-1.5 rounded-sm font-body text-label-md transition-colors ${
              report.hardened
                ? "bg-emerald-700 text-white hover:opacity-90"
                : "bg-primary text-on-primary hover:bg-primary-container"
            }`}
          >
            {savingPolicy
              ? "Updating..."
              : report.hardened
              ? "Hardened ✓ (100/100)"
              : "1-Click Harden Manifests"}
          </button>
        </div>

        {/* FinOps Governance Inputs & KEDA Toggle */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end rounded bg-surface-container-low/60 border border-outline-variant p-3">
          <div>
            <label className="font-body text-[11px] text-on-surface-variant block mb-1">
              FinOps Cost Center Label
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
              Environment Label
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
              onChange={(e) => void handleUpdatePolicy(report.hardened, e.target.checked)}
              disabled={savingPolicy}
              className="accent-secondary h-4 w-4"
            />
            <span>
              Enable KEDA Scale-to-Zero (~${report.keda.keda_offpeak_monthly_usd.toFixed(0)}/mo
              off-peak, -{report.keda.estimated_offpeak_savings_pct}%)
            </span>
          </label>
        </div>

        {/* 8-Rule Audit Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {report.guardrails.map((g) => (
            <div
              key={g.id}
              className={`rounded border p-2.5 flex items-start justify-between gap-2 text-xs ${
                g.passed
                  ? "border-emerald-200 bg-emerald-50/40"
                  : "border-amber-200 bg-amber-50/50"
              }`}
            >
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
          ))}
        </div>

        {/* Hardened Policy YAML Viewer */}
        <div className="pt-2 border-t border-outline-variant flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: "pdb", label: "pdb.yaml" },
                  { id: "quota", label: "resourcequota.yaml" },
                  { id: "karpenter", label: "karpenter-nodepool.yaml" },
                  { id: "keda", label: "keda-scaledobject.yaml" },
                ] as { id: GuardYamlTab; label: string }[]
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
            <button
              type="button"
              onClick={handleCopyYaml}
              className="px-2.5 py-1 rounded-sm border border-outline-variant bg-surface-container-lowest font-mono text-[11px] text-on-surface hover:bg-surface-container-low"
            >
              {copiedYaml ? "Copied ✓" : "Copy YAML"}
            </button>
          </div>
          <pre className="rounded border border-outline-variant bg-surface-container-low p-3 font-mono text-[11px] text-on-surface overflow-x-auto leading-relaxed">
            {activeYaml}
          </pre>
        </div>
      </section>
    </div>
  );
}
