"use client";

import { Suspense, useEffect, useState, useCallback, useMemo } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { AppShellHeader } from "@/components/AppShellHeader";
import { CopilotPanel } from "@/components/CopilotPanel";
import { FinOpsPanel } from "@/components/FinOpsPanel";
import { ForecastChart } from "@/components/ForecastChart";
import { InfoTooltip } from "@/components/InfoTooltip";
import { SandboxPanel, type SandboxAutoRunTrigger } from "@/components/SandboxPanel";
import { ValidateExportPanel } from "@/components/ValidateExportPanel";
import { apiUrl } from "@/lib/api";
import {
  computeSelectedPlanBreakpoints,
  simulateSelectedPlanAtMultiplier,
} from "@/lib/simulator";
import type {
  AdvisorAnalyzeResponse,
  CloudProvider,
  CopilotActionCard,
  FinopsReportResponse,
  OptimizationPlan,
  ProjectRecord,
  SandboxRunRecord,
  SavedPlanRecord,
} from "@/lib/types";

const CLOUD_PROVIDERS: { id: CloudProvider; label: string }[] = [
  { id: "aws", label: "AWS" },
  { id: "gcp", label: "GCP" },
  { id: "azure", label: "Azure" },
  { id: "digitalocean", label: "DigitalOcean" },
];

const PROVIDER_LABELS: Record<CloudProvider, string> = {
  aws: "AWS (EKS)",
  gcp: "GCP (GKE)",
  azure: "Azure (AKS)",
  digitalocean: "DigitalOcean (DOKS)",
};

function DashboardContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const initialProjectId = searchParams.get("project");

  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [selectedProject, setSelectedProject] = useState<ProjectRecord | null>(null);
  const [fixedAnalysis, setFixedAnalysis] = useState<AdvisorAnalyzeResponse | null>(null);
  const [loadingProjects, setLoadingProjects] = useState(true);
  const [loadingAnalysis, setLoadingAnalysis] = useState(false);

  // Base parameters (only update fixed plans on explicit "Recalculate Plans")
  const [baseRpsInput, setBaseRpsInput] = useState<string>("100");
  const [budgetOverride, setBudgetOverride] = useState<string>("40");

  // What-If Simulator state (only tests the Selected Plan across 1x–5x; never mutates fixed plans)
  const [multiplier, setMultiplier] = useState<number>(1.0);
  const [selectedTier, setSelectedTier] = useState<string>("Balanced");
  const [importedPlan, setImportedPlan] = useState<OptimizationPlan | null>(null);
  const [cloudProvider, setCloudProvider] = useState<CloudProvider>("aws");
  const [inspectedPlan, setInspectedPlan] = useState<OptimizationPlan | null>(null);
  const [copilotQueuedPrompt, setCopilotQueuedPrompt] = useState<{
    id: number;
    text: string;
  } | null>(null);
  const [activeSavedPlan, setActiveSavedPlan] = useState<SavedPlanRecord | null>(null);
  const [savingPlan, setSavingPlan] = useState(false);
  const [savingPlanNotice, setSavingPlanNotice] = useState<string | null>(null);

  const [uploadingMetrics, setUploadingMetrics] = useState(false);
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [activeMode, setActiveMode] = useState<"advisor" | "sandbox" | "autopilot" | "export">(
    "advisor"
  );
  const [finopsReport, setFinopsReport] = useState<FinopsReportResponse | null>(null);
  const [sandboxAutoRunTrigger, setSandboxAutoRunTrigger] =
    useState<SandboxAutoRunTrigger | null>(null);
  const [copilotPushedNotification, setCopilotPushedNotification] = useState<{
    id: number;
    content: string;
  } | null>(null);

  const fetchFixedPlans = useCallback(
    async (
      projectId: string,
      baseRpsVal: string,
      budgetVal: string,
      providerVal: CloudProvider = "aws"
    ) => {
      setLoadingAnalysis(true);
      try {
        const budgetNum = Number(budgetVal);
        const rpsNum = Number(baseRpsVal);
        const resp = await fetch(apiUrl(`/api/v1/advisor/projects/${projectId}/what-if`), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            traffic_multiplier: 1.0,
            base_rps_override: !Number.isNaN(rpsNum) && rpsNum > 0 ? rpsNum : null,
            budget_override_usd: !Number.isNaN(budgetNum) && budgetNum > 0 ? budgetNum : null,
            cloud_provider: providerVal,
            use_spot: false,
            include_control_plane: false,
          }),
        });
        if (resp.ok) {
          const data: AdvisorAnalyzeResponse = await resp.json();
          setFixedAnalysis(data);
        }
      } finally {
        setLoadingAnalysis(false);
      }
    },
    []
  );

  const loadProjectWorkspace = useCallback(
    async (proj: ProjectRecord) => {
      setSelectedProject(proj);
      setMultiplier(1.0);
      setUploadNotice(null);
      setSavingPlanNotice(null);

      let activeSaved: SavedPlanRecord | null = null;
      try {
        const savedResp = await fetch(
          apiUrl(`/api/v1/advisor/projects/${proj.id}/saved-plans`)
        );
        if (savedResp.ok) {
          const savedList: SavedPlanRecord[] = await savedResp.json();
          activeSaved = savedList.find((s) => s.is_active) || savedList[0] || null;
        }
      } catch {
        activeSaved = null;
      }

      setActiveSavedPlan(activeSaved);
      const initProvider: CloudProvider = activeSaved?.cloud_provider || "aws";
      const initBudget = String(
        activeSaved?.budget_cap_usd || proj.sla?.monthly_budget_usd || 40
      );
      const initRps = String(
        activeSaved?.base_rps || proj.workload?.requests_per_second || 100
      );

      setCloudProvider(initProvider);
      setBudgetOverride(initBudget);
      setBaseRpsInput(initRps);

      const isStandardTier =
        activeSaved?.plan?.tier === "Economy" ||
        activeSaved?.plan?.tier === "Balanced" ||
        activeSaved?.plan?.tier === "Performance";
      if (
        activeSaved?.plan &&
        (activeSaved.source === "copilot_import" || !isStandardTier)
      ) {
        setImportedPlan(activeSaved.plan);
        setSelectedTier(activeSaved.plan.tier || "Balanced");
      } else {
        setImportedPlan(null);
        setSelectedTier(activeSaved?.plan?.tier || "Balanced");
      }

      await Promise.all([
        fetchFixedPlans(proj.id, initRps, initBudget, initProvider),
        fetch(apiUrl(`/api/v1/finops/projects/${proj.id}/report`))
          .then((r) => (r.ok ? r.json() : null))
          .then((data) => {
            if (data) setFinopsReport(data as FinopsReportResponse);
          })
          .catch(() => null),
      ]);
    },
    [fetchFixedPlans]
  );

  const loadProjects = useCallback(async () => {
    setLoadingProjects(true);
    try {
      const resp = await fetch(apiUrl("/api/v1/projects"));
      const list: ProjectRecord[] = resp.ok ? await resp.json() : [];
      setProjects(list);

      if (list.length > 0) {
        const target =
          (initialProjectId && list.find((p) => p.id === initialProjectId)) || list[0];
        await loadProjectWorkspace(target);
      } else {
        setSelectedProject(null);
        setFixedAnalysis(null);
        setActiveSavedPlan(null);
      }
    } finally {
      setLoadingProjects(false);
    }
  }, [initialProjectId, loadProjectWorkspace]);

  useEffect(() => {
    loadProjects();
  }, [loadProjects]);

  const handleSelectProject = async (proj: ProjectRecord) => {
    await loadProjectWorkspace(proj);
  };

  const handleDeleteProject = async (e: React.MouseEvent, projId: string, projName: string) => {
    e.stopPropagation();
    if (!window.confirm(`Delete project "${projName}"?`)) return;
    setDeletingId(projId);
    try {
      const resp = await fetch(apiUrl(`/api/v1/projects/${projId}`), { method: "DELETE" });
      if (resp.ok) {
        const remaining = projects.filter((p) => p.id !== projId);
        setProjects(remaining);
        if (selectedProject?.id === projId) {
          if (remaining.length > 0) {
            await handleSelectProject(remaining[0]);
          } else {
            setSelectedProject(null);
            setFixedAnalysis(null);
          }
        }
      }
    } finally {
      setDeletingId(null);
    }
  };

  const handleRecalculatePlans = async () => {
    if (!selectedProject) return;
    setImportedPlan(null);
    await fetchFixedPlans(selectedProject.id, baseRpsInput, budgetOverride, cloudProvider);
  };

  const handleProviderChange = async (provider: CloudProvider) => {
    setCloudProvider(provider);
    setImportedPlan(null);
    if (selectedProject) {
      await fetchFixedPlans(selectedProject.id, baseRpsInput, budgetOverride, provider);
    }
  };

  const handleMetricsUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !selectedProject) return;
    setUploadingMetrics(true);
    setUploadNotice(null);

    try {
      const formData = new FormData();
      formData.append("file", file);
      const resp = await fetch(
        apiUrl(`/api/v1/advisor/projects/${selectedProject.id}/upload-metrics`),
        {
          method: "POST",
          body: formData,
        }
      );
      if (!resp.ok) {
        throw new Error(await resp.text());
      }
      const result = await resp.json();
      setFixedAnalysis(result.analysis);
      setBaseRpsInput(String(result.analysis.base_rps));
      setMultiplier(1.0);
      setImportedPlan(null);
      setUploadNotice(
        `Evaluated ${result.rows_parsed} rows (${file.name}) • Avg CPU ${result.avg_cpu_utilization}% • Peak ${result.peak_rps} RPS`
      );
    } catch (err) {
      setUploadNotice(
        err instanceof Error ? `Upload error: ${err.message}` : "Failed to parse metrics."
      );
    } finally {
      setUploadingMetrics(false);
      e.target.value = "";
    }
  };

  const planBadgeStyle = (plan: OptimizationPlan) => {
    if (!plan.viable) return "bg-error-container text-on-error-container";
    if (!plan.within_budget) return "bg-warning-container text-on-warning-container";
    if (plan.tier === "Balanced") return "bg-secondary-container text-on-secondary-container";
    return "bg-success-container text-on-success-container";
  };

  // Determine active selected plan (either imported from AI Copilot or one of the 3 fixed plans)
  const activeSelectedPlan: OptimizationPlan | null = useMemo(() => {
    if (importedPlan) return importedPlan;
    if (!fixedAnalysis || fixedAnalysis.plans.length === 0) return null;
    return (
      fixedAnalysis.plans.find((p) => p.tier === selectedTier) || fixedAnalysis.plans[0]
    );
  }, [importedPlan, fixedAnalysis, selectedTier]);

  const effectiveBudget =
    Number(budgetOverride) || fixedAnalysis?.monthly_budget_usd || selectedProject?.sla?.monthly_budget_usd || 40;
  const fixedBaseRps = fixedAnalysis?.base_rps || Number(baseRpsInput) || 100;
  const slaTargetMs = fixedAnalysis?.sla_target_ms || selectedProject?.sla?.max_p95_latency_ms || 250;
  const controlPlaneCost = importedPlan ? 0 : fixedAnalysis?.control_plane_cost_usd || 0;

  // Deterministic selected-plan What-If results (never mutates top fixed plans!)
  const baselinePoint = useMemo(() => {
    if (!activeSelectedPlan) return null;
    return simulateSelectedPlanAtMultiplier(
      activeSelectedPlan,
      fixedBaseRps,
      1.0,
      effectiveBudget,
      slaTargetMs,
      controlPlaneCost
    );
  }, [activeSelectedPlan, fixedBaseRps, effectiveBudget, slaTargetMs, controlPlaneCost]);

  const simulatedPoint = useMemo(() => {
    if (!activeSelectedPlan) return null;
    return simulateSelectedPlanAtMultiplier(
      activeSelectedPlan,
      fixedBaseRps,
      multiplier,
      effectiveBudget,
      slaTargetMs,
      controlPlaneCost
    );
  }, [activeSelectedPlan, fixedBaseRps, multiplier, effectiveBudget, slaTargetMs, controlPlaneCost]);

  const chartSeries = useMemo(() => {
    if (!activeSelectedPlan) return [];
    return [1.0, 1.5, 2.0, 3.0, 5.0].map((m) =>
      simulateSelectedPlanAtMultiplier(
        activeSelectedPlan,
        fixedBaseRps,
        m,
        effectiveBudget,
        slaTargetMs,
        controlPlaneCost
      )
    );
  }, [activeSelectedPlan, fixedBaseRps, effectiveBudget, slaTargetMs, controlPlaneCost]);

  const breakpoints = useMemo(() => {
    if (!activeSelectedPlan) return null;
    return computeSelectedPlanBreakpoints(
      activeSelectedPlan,
      fixedBaseRps,
      effectiveBudget,
      controlPlaneCost
    );
  }, [activeSelectedPlan, fixedBaseRps, effectiveBudget, controlPlaneCost]);

  const persistPlanToDb = useCallback(
    async (
      plan: OptimizationPlan,
      source: "advisor" | "copilot_import",
      provider: CloudProvider = cloudProvider
    ) => {
      if (!selectedProject) return;
      setSavingPlan(true);
      try {
        const resp = await fetch(
          apiUrl(`/api/v1/advisor/projects/${selectedProject.id}/saved-plans`),
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              cloud_provider: provider,
              source,
              base_rps: fixedBaseRps,
              budget_cap_usd: effectiveBudget,
              plan,
            }),
          }
        );
        if (resp.ok) {
          const saved: SavedPlanRecord = await resp.json();
          setActiveSavedPlan(saved);
          setSavingPlanNotice(
            `Saved ${plan.tier} (${PROVIDER_LABELS[provider]})`
          );
        }
      } catch {
        setSavingPlanNotice("Could not save plan selection");
      } finally {
        setSavingPlan(false);
      }
    },
    [selectedProject, cloudProvider, fixedBaseRps, effectiveBudget]
  );

  const handleDownloadPlanReport = () => {
    if (!selectedProject || !activeSelectedPlan) return;
    const providerLabel = PROVIDER_LABELS[cloudProvider];
    const slug = selectedProject.name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
    const tierSlug = activeSelectedPlan.tier.toLowerCase().replace(/[^a-z0-9]+/g, "-");
    const stackList = (fixedAnalysis?.detected_stack || []).join(", ") || "FastAPI / Generic";
    const rowsHtml = chartSeries
      .map(
        (pt) => `
        <tr>
          <td><strong>${pt.label}</strong></td>
          <td>${Math.round(pt.demandRps)} RPS</td>
          <td>${pt.podsActive}/${activeSelectedPlan.max_replicas} pods</td>
          <td>$${pt.monthlyCostUsd.toFixed(0)}/mo</td>
          <td>${pt.estP95Ms.toFixed(1)} ms</td>
          <td>${
            pt.exceedsCapacity
              ? '<span class="pill danger">Capacity Exceeded</span>'
              : pt.overBudget
              ? '<span class="pill warn">Over Budget</span>'
              : '<span class="pill ok">Safe & Within Cap</span>'
          }</td>
        </tr>`
      )
      .join("");

    const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>StrataKube AI Plan Report - ${selectedProject.name}</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; padding: 32px; background: #F8F9FA; color: #1A1C1E; font-family: "Work Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; line-height: 1.5; }
  .sheet { max-width: 880px; margin: 0 auto; background: #FFFFFF; border: 1px solid #D1D5DB; border-radius: 12px; overflow: hidden; }
  .header { padding: 24px 28px; border-bottom: 1px solid #D1D5DB; display: flex; justify-content: space-between; align-items: center; background: #FFFFFF; }
  .brand { display: flex; align-items: center; gap: 12px; }
  .badge-mark { width: 34px; height: 34px; border-radius: 8px; background: #95002A; color: #FFFFFF; display: grid; place-items: center; font-weight: 700; font-size: 14px; }
  .title { font-size: 18px; font-weight: 700; margin: 0; }
  .sub { font-size: 12px; color: #5C626B; margin: 2px 0 0; }
  .meta { text-align: right; font-size: 12px; color: #5C626B; font-family: ui-monospace, SFMono-Regular, monospace; }
  .section { padding: 22px 28px; border-bottom: 1px solid #ECEEF0; }
  .section:last-child { border-bottom: none; }
  h2 { font-size: 14px; text-transform: uppercase; letter-spacing: 0.05em; color: #5C626B; margin: 0 0 12px; }
  .kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; }
  .kpi { background: #F3F4F5; border: 1px solid #E5E7EB; border-radius: 8px; padding: 12px; }
  .kpi .label { font-size: 11px; color: #5C626B; display: block; }
  .kpi .val { font-size: 18px; font-weight: 700; font-family: ui-monospace, monospace; margin-top: 4px; color: #1A1C1E; }
  .plan-box { background: #FFFFFF; border: 2px solid #95002A; border-radius: 10px; padding: 16px; display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
  .mono { font-family: ui-monospace, SFMono-Regular, monospace; font-size: 12px; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { text-align: left; padding: 10px 12px; border-bottom: 1px solid #E5E7EB; }
  th { background: #F3F4F5; font-size: 11px; text-transform: uppercase; color: #5C626B; }
  .pill { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 600; }
  .pill.ok { background: #D1FAE5; color: #065F46; }
  .pill.warn { background: #FEF3C7; color: #92400E; }
  .pill.danger { background: #FFE4E6; color: #95002A; }
  .note { background: #F3F4F5; border-left: 3px solid #006A63; padding: 10px 12px; font-size: 12px; margin-top: 8px; border-radius: 4px; }
  @media print { body { background: #FFFFFF; padding: 0; } .sheet { border: none; } }
</style>
</head>
<body>
  <div class="sheet">
    <div class="header">
      <div class="brand">
        <div class="badge-mark">SK</div>
        <div>
          <p class="title">StrataKube AI — Cloud Optimization Report</p>
          <p class="sub">${selectedProject.name} • Stack: ${stackList}</p>
        </div>
      </div>
      <div class="meta">
        <div>${providerLabel} • On-Demand</div>
        <div>${new Date().toISOString().slice(0, 10)}</div>
      </div>
    </div>
    <div class="section">
      <h2>Workload Baseline &amp; Targets</h2>
      <div class="kpis">
        <div class="kpi"><span class="label">Base Active Load</span><div class="val">${fixedBaseRps} RPS</div></div>
        <div class="kpi"><span class="label">Monthly Budget Cap</span><div class="val">$${effectiveBudget}/mo</div></div>
        <div class="kpi"><span class="label">SLA Target</span><div class="val">&lt; ${slaTargetMs} ms</div></div>
        <div class="kpi"><span class="label">Unoptimized Baseline</span><div class="val">$${(fixedAnalysis?.baseline_monthly_cost_usd || 0).toFixed(0)}/mo</div></div>
      </div>
    </div>
    <div class="section">
      <h2>Selected Plan (${activeSelectedPlan.tier})</h2>
      <div class="plan-box">
        <div>
          <div style="font-size:22px;font-weight:700;color:#95002A;">$${activeSelectedPlan.estimated_monthly_cost_usd.toFixed(0)}/mo</div>
          <div class="mono" style="color:#006A63;margin-top:4px;">Max Capacity: ${Math.round(activeSelectedPlan.max_supported_rps)} RPS</div>
          <div style="font-size:12px;color:#5C626B;margin-top:8px;">Source: ${importedPlan ? "AI Copilot Custom Plan" : "Fixed Advisor Plan"}</div>
        </div>
        <div class="mono">
          <div>Replicas: ${activeSelectedPlan.min_replicas}–${activeSelectedPlan.max_replicas} pods</div>
          <div>Compute: ${(activeSelectedPlan.cpu_millicores / 1000).toFixed(2)} vCPU • ${(activeSelectedPlan.memory_mb / 1024).toFixed(2)} GiB</div>
          <div>Est. p95 Latency: ${activeSelectedPlan.estimated_p95_latency_ms} ms</div>
          <div>Target SKU: ${activeSelectedPlan.cloud_sku}</div>
        </div>
      </div>
      ${
        breakpoints
          ? `<div class="note"><strong>Budget Limit:</strong> ${breakpoints.budgetBreakText}<br/><strong>Capacity Limit:</strong> ${breakpoints.capacityBreakText}</div>`
          : ""
      }
    </div>
    <div class="section">
      <h2>What-If Surge Simulation Matrix (1.0x – 5.0x)</h2>
      <table>
        <thead>
          <tr><th>Multiplier</th><th>Demand</th><th>Autoscaled Pods</th><th>Est. Cost</th><th>Est. p95</th><th>Verdict</th></tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </div>
  </div>
</body>
</html>`;

    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${slug}-${tierSlug}-plan-report.html`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleCopilotExecuteAction = async (act: CopilotActionCard) => {
    if (!selectedProject) return;
    if (act.action === "launch_sandbox") {
      setActiveMode("sandbox");
      setSandboxAutoRunTrigger({
        id: Date.now(),
        surge: act.surge ?? 2.0,
        profile: act.profile ?? "burst",
        driver: act.driver ?? "auto",
      });
    } else if (act.action === "apply_tuned_plan") {
      const resp = await fetch(
        apiUrl(`/api/v1/finops/projects/${selectedProject.id}/apply-rightsizing`),
        { method: "POST" }
      );
      if (resp.ok) {
        const updated: FinopsReportResponse = await resp.json();
        setFinopsReport(updated);
        await loadProjectWorkspace(selectedProject);
        setCopilotPushedNotification({
          id: Date.now(),
          content: `**Applied FinOps Tuned Plan:** \`${updated.plan_tier}\` is now active (${updated.rightsizing.current_cpu_millicores}m CPU, ${updated.rightsizing.current_memory_mb}Mi RAM, $${updated.rightsizing.current_monthly_cost_usd.toFixed(2)}/mo).`,
        });
      }
      setActiveMode("autopilot");
    } else if (act.action === "fix_finops_all" || act.action === "fix_finops_rule") {
      const ruleId = act.rule_id || "all";
      const resp = await fetch(
        apiUrl(`/api/v1/finops/projects/${selectedProject.id}/fix-check`),
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ rule_id: ruleId, enable: true }),
        }
      );
      if (resp.ok) {
        const updated: FinopsReportResponse = await resp.json();
        setFinopsReport(updated);
        setCopilotPushedNotification({
          id: Date.now(),
          content: `**FinOps Security & Cost Fixes Applied (${updated.readiness_score}/100):** Updated \`deployment.yaml\`, \`pdb.yaml\`, \`resourcequota.yaml\`, and your downloadable ZIP bundle.`,
        });
      }
      setActiveMode("autopilot");
    } else if (act.action === "enable_greenops") {
      const resp = await fetch(
        apiUrl(`/api/v1/export/projects/${selectedProject.id}/greenops`),
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ enabled: true, region_code: "" }),
        }
      );
      if (resp.ok) {
        const exp = await resp.json();
        setCopilotPushedNotification({
          id: Date.now(),
          content: `**GreenOps Enabled:** Switched export bundle region to \`${exp.greenops.selected_region}\` (-${exp.greenops.co2_reduction_pct}% CO₂).`,
        });
      }
      setActiveMode("export");
    } else if (act.action === "open_architecture") {
      router.push(`/architecture?project=${encodeURIComponent(selectedProject.id)}`);
    } else if (act.action === "open_export") {
      setActiveMode("export");
    }
  };

  const handleSandboxRunCompleted = useCallback(
    (run: SandboxRunRecord, triggeredByCopilot: boolean) => {
      if (!selectedProject) return;
      void fetch(apiUrl(`/api/v1/finops/projects/${selectedProject.id}/report`))
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (data) setFinopsReport(data as FinopsReportResponse);
        })
        .catch(() => null);

      if (triggeredByCopilot) {
        const emoji = run.verdict === "KEEP" ? "PASSED (KEEP)" : "ROLLED BACK (SAFETY GATE)";
        setCopilotPushedNotification({
          id: Date.now(),
          content:
            `### Automated Sandbox Report — #${run.id} (${emoji})\n` +
            `- **Plan & Load:** \`${run.plan_tier}\` • \`${run.driver_mode}\` • **${run.surge_multiplier}x ${run.traffic_profile}**\n` +
            `- **Response Speed (p95):** \`${run.actual_p95_ms} ms\` (SLA target: \`< ${run.sla_target_ms} ms\`)\n` +
            `- **Handled Traffic:** \`${run.achieved_rps} RPS\` • **Error Rate:** \`${run.error_rate_pct}%\` • **OOMs:** \`${run.oom_kills}\`\n` +
            `- **Peak Pods:** \`${run.pods_peak}\` • **Summary:** ${run.verdict_reason || "Completed."}\n\n` +
            `Ask me to **tune specs**, **fix FinOps checks**, or **open Architecture Flow Studio** next.`,
        });
      }
    },
    [selectedProject]
  );

  return (
    <div className="min-h-screen flex flex-col bg-surface text-on-surface">
      <AppShellHeader activeMode={activeMode} onModeChange={setActiveMode} />

      <main className="flex-1 max-w-[1440px] w-full mx-auto px-page-margin py-gutter-lg grid grid-cols-1 lg:grid-cols-12 gap-gutter-lg items-start">
        {/* Left Rail: Projects + Input Basis */}
        <aside className="lg:col-span-3 xl:col-span-2 flex flex-col gap-gutter-md">
          <section className="bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-md flex flex-col gap-gutter-sm">
            <div className="flex items-center justify-between gap-gutter-xs">
              <div>
                <h2 className="font-body text-title-md text-on-surface">Projects</h2>
                <span className="font-mono text-[11px] text-outline">
                  {projects.length} saved
                </span>
              </div>
              <Link
                href="/import"
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-sm bg-primary text-on-primary hover:bg-primary-container font-body text-label-md transition-colors duration-state-change"
                title="Register or import a new project"
              >
                <span className="material-symbols-outlined text-[15px]">add</span>
                <span>New</span>
              </Link>
            </div>

            <div className="flex flex-col gap-gutter-xs">
              {loadingProjects && (
                <p className="font-body text-body-sm text-on-surface-variant py-2">
                  Loading projects...
                </p>
              )}

              {!loadingProjects && projects.length === 0 && (
                <div className="bg-surface-container-low border border-outline-variant rounded p-gutter-sm flex flex-col gap-gutter-xs">
                  <p className="font-body text-body-sm text-on-surface-variant">
                    No projects yet.
                  </p>
                  <Link
                    href="/import"
                    className="font-body text-label-md text-primary hover:underline"
                  >
                    + Import first project
                  </Link>
                </div>
              )}

              {projects.map((p) => {
                const isSelected = selectedProject?.id === p.id;
                const fw = p.context_data?.detected_frameworks?.[0] || p.source_type;
                return (
                  <div
                    key={p.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => handleSelectProject(p)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") handleSelectProject(p);
                    }}
                    className={`group text-left bg-surface-container-lowest rounded p-gutter-sm flex flex-col gap-1 hover:bg-surface-container-low transition-colors duration-state-change cursor-pointer ${
                      isSelected ? "border-2 border-primary" : "border border-outline-variant"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-body text-label-lg text-on-surface truncate">
                        {p.name}
                      </span>
                      <div className="flex items-center gap-1 shrink-0">
                        {isSelected && (
                          <span
                            aria-label="Selected project"
                            className="inline-block w-2 h-2 rounded-full bg-primary"
                          />
                        )}
                        <button
                          type="button"
                          disabled={deletingId === p.id}
                          onClick={(e) => handleDeleteProject(e, p.id, p.name)}
                          title={`Delete ${p.name}`}
                          className="opacity-60 group-hover:opacity-100 p-0.5 rounded text-on-surface-variant hover:text-error transition-opacity"
                        >
                          <span className="material-symbols-outlined text-[15px]">delete</span>
                        </button>
                      </div>
                    </div>
                    <p className="font-body text-[11px] text-on-surface-variant truncate">{fw}</p>
                    <p className="font-mono text-[11px] text-secondary tabular-nums">
                      ${p.sla?.monthly_budget_usd || 40}/mo • {p.workload?.requests_per_second || 100} RPS
                    </p>
                  </div>
                );
              })}
            </div>
          </section>

          {fixedAnalysis && (
            <section className="bg-surface-container-low border border-outline-variant rounded-md p-gutter-md flex flex-col gap-gutter-xs">
              <div className="flex items-center justify-between">
                <span className="font-body text-label-md text-on-surface">Input Basis</span>
                <InfoTooltip
                  title="Fixed Baseline vs. What-If"
                  align="left"
                  description="Top plans are fixed for your Base Peak RPS & Budget Cap. Select any plan to stress-test it across 1x–5x traffic surges in the What-If Simulator below."
                />
              </div>
              <span
                className={`inline-flex w-fit items-center gap-1 px-2 py-0.5 rounded-full font-body text-[11px] ${
                  fixedAnalysis.metrics_source === "uploaded-metrics"
                    ? "bg-success-container text-on-success-container"
                    : "bg-secondary-container text-on-secondary-container"
                }`}
              >
                {fixedAnalysis.metrics_source === "uploaded-metrics"
                  ? "Uploaded Logs (94%)"
                  : "User RPS + Stack (88%)"}
              </span>
              <p className="font-body text-[11px] text-on-surface-variant">
                Fixed at <strong>{fixedBaseRps} RPS</strong>
              </p>
            </section>
          )}
        </aside>

        {/* Center Workspace */}
        <section className="lg:col-span-5 xl:col-span-6 flex flex-col gap-gutter-lg">
          {!selectedProject && !loadingProjects ? (
            <div className="bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-xl text-center flex flex-col items-center gap-gutter-md">
              <span className="material-symbols-outlined text-display-lg text-primary">
                cloud_upload
              </span>
              <h1 className="font-headline text-headline-md text-on-surface">
                Import a project to start AI Cloud Advisor
              </h1>
              <p className="font-body text-body-md text-on-surface-variant max-w-md">
                Enter your expected traffic (RPS), budget cap, and GitHub link or zip archive to get
                budget-fitted cloud plans.
              </p>
              <Link
                href="/import"
                className="inline-flex items-center gap-gutter-xs px-gutter-lg py-gutter-sm rounded-sm bg-primary text-on-primary hover:bg-primary-container transition-colors"
              >
                <span className="material-symbols-outlined text-title-md">upload_file</span>
                <span className="font-body text-label-lg">Import Project &amp; Traffic</span>
              </Link>
            </div>
          ) : activeMode === "sandbox" && selectedProject && activeSelectedPlan ? (
            <SandboxPanel
              project={selectedProject}
              selectedPlan={activeSelectedPlan}
              cloudProvider={cloudProvider}
              baseRps={fixedBaseRps}
              slaTargetMs={slaTargetMs}
              autoRunTrigger={sandboxAutoRunTrigger}
              onRunCompleted={handleSandboxRunCompleted}
              onBackToAdvisor={() => setActiveMode("advisor")}
              onAskCopilot={(promptText) =>
                setCopilotQueuedPrompt({ id: Date.now(), text: promptText })
              }
            />
          ) : activeMode === "autopilot" && selectedProject ? (
            <FinOpsPanel
              project={selectedProject}
              onGoSandbox={() => setActiveMode("sandbox")}
              onGoAdvisor={() => setActiveMode("advisor")}
              onPlanApplied={async () => {
                await loadProjectWorkspace(selectedProject);
              }}
              onReportLoaded={setFinopsReport}
              onAskCopilot={(promptText) =>
                setCopilotQueuedPrompt({ id: Date.now(), text: promptText })
              }
            />
          ) : activeMode === "export" && selectedProject ? (
            <ValidateExportPanel
              project={selectedProject}
              onGoSandbox={() => setActiveMode("sandbox")}
              onGoFinOps={() => setActiveMode("autopilot")}
              onAskCopilot={(promptText) =>
                setCopilotQueuedPrompt({ id: Date.now(), text: promptText })
              }
            />
          ) : (
            <>
              {/* 1. Fixed Project Header & Baseline KPIs */}
              <div className="bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-md flex flex-col gap-gutter-md">
                <div className="flex flex-wrap items-start justify-between gap-gutter-sm">
                  <div>
                    <div className="flex flex-wrap items-center gap-gutter-sm">
                      <h1 className="font-headline text-headline-lg text-on-surface">
                        {selectedProject?.name || "Loading..."}
                      </h1>
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-secondary-container text-on-secondary-container font-mono text-[11px]">
                        Budget Cap: ${effectiveBudget}/mo
                      </span>
                    </div>
                    <p className="font-mono text-mono-sm text-on-surface-variant mt-gutter-xs break-all">
                      {selectedProject?.project_url ||
                        selectedProject?.docker_image ||
                        selectedProject?.archive_filename ||
                        "Registered workspace"}
                    </p>
                  </div>
                </div>

                {fixedAnalysis && fixedAnalysis.detected_stack.length > 0 && (
                  <div className="flex flex-wrap gap-gutter-xs">
                    {fixedAnalysis.detected_stack.map((tag) => (
                      <span
                        key={tag}
                        className="font-mono text-[11px] px-2 py-0.5 rounded-sm bg-surface-container-low border border-outline-variant text-on-surface-variant"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-gutter-md pt-gutter-sm border-t border-outline-variant">
                  <div>
                    <div className="flex items-center gap-1.5">
                      <span className="font-body text-label-md text-on-surface-variant">
                        Unoptimized Cost
                      </span>
                      <InfoTooltip
                        title="Unoptimized Baseline Spend"
                        align="left"
                        description="What default oversized pods would cost monthly before applying budget-aware rightsizing."
                      />
                    </div>
                    <span className="font-headline text-headline-md text-primary font-mono tabular-nums block mt-0.5 font-semibold">
                      ${fixedAnalysis ? fixedAnalysis.baseline_monthly_cost_usd.toFixed(0) : "--"}/mo
                    </span>
                  </div>

                  <div>
                    <div className="flex items-center gap-1.5">
                      <span className="font-body text-label-md text-on-surface-variant">
                        Base Active Load
                      </span>
                      <InfoTooltip
                        title="Fixed Application Base RPS"
                        description="Your application's expected baseline Requests Per Second (1.0x). This stays fixed while you test traffic surges in the What-If Simulator below."
                      />
                    </div>
                    <span className="font-headline text-headline-md text-on-surface font-mono tabular-nums block mt-0.5">
                      {fixedBaseRps} RPS
                    </span>
                  </div>

                  <div>
                    <div className="flex items-center gap-1.5">
                      <span className="font-body text-label-md text-on-surface-variant">
                        SLA Target
                      </span>
                      <InfoTooltip
                        title="p95 Latency (ms = milliseconds)"
                        align="right"
                        description="95% of user requests must complete faster than this limit."
                      />
                    </div>
                    <span className="font-headline text-headline-md text-secondary font-mono tabular-nums block mt-0.5">
                      p95 &lt; {slaTargetMs}ms
                    </span>
                  </div>
                </div>
              </div>

              {/* 2. Fixed Cloud Plans (Never mutate when moving What-If slider!) */}
              <div className="flex flex-col gap-gutter-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <h2 className="font-headline text-title-lg text-on-surface">
                      Cloud Plans (Fixed for {fixedBaseRps} RPS • ${effectiveBudget}/mo Cap)
                    </h2>
                    <InfoTooltip
                      title="Fixed Baseline Cloud Plans"
                      description="These 3 plans stay fixed for your Base RPS, Budget Cap, and Cloud Provider. Click 'Select' on any plan to stress-test it inside the What-If Simulator below."
                    />
                  </div>
                  <span className="font-body text-body-sm text-on-surface-variant">
                    {loadingAnalysis ? "Recalculating..." : "Click card for full specs"}
                  </span>
                </div>

                {/* Multi-Cloud Provider Selector */}
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-outline-variant bg-surface-container-lowest px-gutter-sm py-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-body text-[11px] font-medium text-on-surface-variant mr-1">
                      Cloud Provider:
                    </span>
                    {CLOUD_PROVIDERS.map((p) => {
                      const active = cloudProvider === p.id;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => handleProviderChange(p.id)}
                          disabled={loadingAnalysis}
                          className={`px-2.5 py-1 rounded-sm font-mono text-[11px] font-medium transition-colors ${
                            active
                              ? "bg-primary text-on-primary"
                              : "bg-surface-container-low text-on-surface hover:bg-surface-container-high border border-outline-variant"
                          }`}
                        >
                          {p.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {fixedAnalysis?.provider_note && (
                  <p className="font-mono text-[11px] text-on-surface-variant px-1">
                    {fixedAnalysis.provider_note}
                  </p>
                )}

                <div className="grid grid-cols-1 md:grid-cols-3 gap-gutter-md items-stretch">
                  {(fixedAnalysis?.plans || []).map((plan) => {
                    const isPicked = !importedPlan && selectedTier === plan.tier;
                    const borderStyle = isPicked
                      ? "border-2 border-primary bg-surface-container-lowest shadow-sm"
                      : !plan.viable
                      ? "border border-error/50 bg-error-container/10"
                      : plan.tier === "Balanced" && plan.within_budget
                      ? "border-2 border-secondary bg-surface-container-lowest"
                      : "border border-outline-variant bg-surface-container-lowest";

                    return (
                      <article
                        key={plan.tier}
                        onClick={() => setInspectedPlan(plan)}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            setInspectedPlan(plan);
                          }
                        }}
                        className={`h-full rounded p-gutter-md flex flex-col justify-between gap-gutter-sm transition-all cursor-pointer hover:shadow-md ${borderStyle}`}
                      >
                        <div className="flex flex-col gap-gutter-xs">
                          <header className="flex items-center justify-between gap-1">
                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded-full font-body text-[11px] font-medium ${planBadgeStyle(
                                plan
                              )}`}
                            >
                              {plan.status_label}
                            </span>
                            <span className="font-mono text-[11px] text-outline">
                              Score {plan.score}
                            </span>
                          </header>

                          <div className="flex items-center justify-between gap-1 mt-1">
                            <h3 className="font-headline text-title-lg text-on-surface">
                              {plan.tier}
                            </h3>
                            <span className="inline-flex items-center gap-0.5 font-body text-[11px] text-secondary font-medium">
                              <span>Specs</span>
                              <span className="material-symbols-outlined text-[13px]">
                                open_in_new
                              </span>
                            </span>
                          </div>

                          <div>
                            <span className="font-headline text-headline-md text-on-surface font-mono tabular-nums">
                              ${plan.estimated_monthly_cost_usd.toFixed(0)}/mo
                            </span>
                            <span className="font-mono text-[11px] text-secondary block">
                              Max Capacity: {Math.round(plan.max_supported_rps)} RPS
                            </span>
                          </div>

                          <ul className="flex flex-col gap-1 pt-2 border-t border-outline-variant font-mono text-[12px] text-on-surface-variant">
                            <li>
                              {plan.min_replicas}–{plan.max_replicas} pods
                            </li>
                            <li>
                              {(plan.cpu_millicores / 1000).toFixed(2)} vCPU •{" "}
                              {(plan.memory_mb / 1024).toFixed(2)} GiB
                            </li>
                            <li>Est. p95: {plan.estimated_p95_latency_ms}ms</li>
                            <li className="text-[11px] text-secondary break-words leading-snug">
                              {plan.cloud_sku}
                            </li>
                          </ul>

                          {plan.rejection_reason && (
                            <p className="mt-1 p-1.5 rounded bg-surface-container-low border border-outline-variant font-body text-[11px] text-on-surface leading-snug">
                              {plan.rejection_reason}
                            </p>
                          )}
                        </div>

                        <footer className="pt-2 border-t border-outline-variant flex flex-col gap-1.5">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setImportedPlan(null);
                              setSelectedTier(plan.tier);
                              void persistPlanToDb(plan, "advisor");
                            }}
                            className={`w-full inline-flex items-center justify-center px-gutter-sm py-1.5 rounded-sm transition-colors duration-state-change ${
                              isPicked
                                ? "bg-primary text-on-primary hover:bg-primary-container"
                                : "bg-surface-container-lowest text-on-surface border border-outline-variant hover:bg-surface-container-low"
                            }`}
                          >
                            <span className="font-body text-label-md">
                              {isPicked ? "Selected for What-If" : `Select ${plan.tier}`}
                            </span>
                          </button>
                        </footer>
                      </article>
                    );
                  })}
                </div>
              </div>

              {/* 3. Selected-Plan Interactive What-If Simulator */}
              {activeSelectedPlan && baselinePoint && simulatedPoint && (
                <article className="bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-md flex flex-col gap-gutter-md">
                  <header className="flex flex-wrap items-center justify-between gap-gutter-sm">
                    <div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <h2 className="font-headline text-title-lg text-on-surface">
                          Interactive What-If Simulator
                        </h2>
                        <span className="px-2 py-0.5 rounded-full bg-primary/10 text-primary font-mono text-[11px] font-semibold">
                          Testing: {activeSelectedPlan.tier}
                          {importedPlan ? " (Imported from AI)" : ""}
                        </span>
                        <InfoTooltip
                          title="Single-Plan Stress Simulator"
                          description="Simulates 1x–5x traffic surges on ONLY your currently selected plan without changing the fixed plan cards above. Shows when autoscaling breaks your monthly budget or max RPS capacity."
                        />
                      </div>
                      <p className="font-mono text-[12px] text-on-surface-variant mt-0.5">
                        {activeSelectedPlan.tier} •{" "}
                        {(activeSelectedPlan.cpu_millicores / 1000).toFixed(2)} vCPU •{" "}
                        {activeSelectedPlan.min_replicas}–{activeSelectedPlan.max_replicas} pods •
                        Max {Math.round(activeSelectedPlan.max_supported_rps)} RPS
                      </p>
                    </div>

                    <div className="flex items-center gap-gutter-xs">
                      {importedPlan && (
                        <button
                          type="button"
                          onClick={() => setImportedPlan(null)}
                          className="px-2 py-1 rounded-sm bg-surface-container-low border border-outline-variant font-body text-[11px] text-on-surface-variant hover:text-on-surface"
                        >
                          Reset to {selectedTier}
                        </button>
                      )}
                      <label className="inline-flex items-center gap-gutter-xs px-gutter-sm py-1 rounded-sm bg-surface-container-lowest text-on-surface border border-outline-variant hover:bg-surface-container-low cursor-pointer transition-colors duration-state-change">
                        <span className="material-symbols-outlined text-title-md text-secondary">
                          upload_file
                        </span>
                        <span className="font-body text-label-md">
                          {uploadingMetrics ? "Evaluating..." : "Upload CSV/JSON"}
                        </span>
                        <input
                          type="file"
                          accept=".csv,.json"
                          onChange={handleMetricsUpload}
                          className="hidden"
                        />
                      </label>
                    </div>
                  </header>

                  {/* Base Parameters + Surge Multiplier Controls */}
                  <div className="flex flex-col gap-gutter-sm bg-surface-container-low border border-outline-variant rounded p-gutter-sm">
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-gutter-sm items-end">
                      <div className="sm:col-span-4">
                        <label
                          htmlFor="base-rps-input"
                          className="font-body text-label-sm text-on-surface-variant block mb-0.5"
                        >
                          Base Peak (RPS)
                        </label>
                        <input
                          id="base-rps-input"
                          type="number"
                          min={1}
                          step={10}
                          value={baseRpsInput}
                          onChange={(e) => setBaseRpsInput(e.target.value)}
                          className="w-full rounded-sm border border-outline-variant bg-surface-container-lowest px-2 py-1 font-mono text-mono-sm text-on-surface focus:border-primary focus:outline-none"
                        />
                      </div>

                      <div className="sm:col-span-4">
                        <label
                          htmlFor="budget-override"
                          className="font-body text-label-sm text-on-surface-variant block mb-0.5"
                        >
                          Monthly Budget ($ USD)
                        </label>
                        <input
                          id="budget-override"
                          type="number"
                          min={5}
                          step={5}
                          value={budgetOverride}
                          onChange={(e) => setBudgetOverride(e.target.value)}
                          className="w-full rounded-sm border border-outline-variant bg-surface-container-lowest px-2 py-1 font-mono text-mono-sm text-on-surface focus:border-primary focus:outline-none"
                        />
                      </div>

                      <div className="sm:col-span-4">
                        <button
                          type="button"
                          onClick={handleRecalculatePlans}
                          className="w-full px-gutter-sm py-1.5 rounded-sm bg-secondary text-on-secondary hover:bg-tertiary font-body text-label-md transition-colors"
                        >
                          Recalculate Plans
                        </button>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-gutter-sm pt-2 border-t border-outline-variant">
                      <div className="flex items-center gap-gutter-sm flex-1 min-w-[200px]">
                        <span className="font-body text-label-md text-on-surface shrink-0">
                          Test Surge:
                        </span>
                        <input
                          id="traffic-slider"
                          type="range"
                          min={1}
                          max={5}
                          step={0.5}
                          value={multiplier}
                          onChange={(e) => setMultiplier(parseFloat(e.target.value))}
                          className="w-full accent-primary cursor-pointer"
                        />
                        <span className="font-mono text-mono-sm text-primary font-semibold shrink-0 w-24 text-right">
                          {multiplier.toFixed(1)}x ({Math.round(fixedBaseRps * multiplier)} RPS)
                        </span>
                      </div>

                      <div
                        className="inline-flex items-center gap-1 p-1 rounded bg-surface-container-lowest border border-outline-variant"
                        role="group"
                        aria-label="What-If traffic multiplier"
                      >
                        {[1.0, 1.5, 2.0, 3.0, 5.0].map((m) => (
                          <button
                            key={m}
                            type="button"
                            onClick={() => setMultiplier(m)}
                            className={`px-2 py-0.5 rounded-sm font-mono text-[11px] transition-colors duration-state-change ${
                              multiplier === m
                                ? "bg-primary text-on-primary font-semibold"
                                : "text-on-surface-variant hover:text-on-surface"
                            }`}
                          >
                            {m.toFixed(1)}x
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* Selected Plan: Baseline (1.0x) vs Simulated (X.Xx) */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-gutter-sm">
                    <div className="p-gutter-sm rounded border border-outline-variant bg-surface-container-lowest">
                      <span className="font-body text-[11px] text-outline uppercase tracking-wide block">
                        Selected Baseline (1.0x • {Math.round(baselinePoint.demandRps)} RPS)
                      </span>
                      <div className="font-mono text-mono-sm text-on-surface mt-1">
                        {activeSelectedPlan.tier}:{" "}
                        <strong>${baselinePoint.monthlyCostUsd}/mo</strong> •{" "}
                        {baselinePoint.podsActive} pods • {baselinePoint.estP95Ms}ms
                      </div>
                      <span className="font-body text-[11px] text-secondary block mt-0.5">
                        {baselinePoint.overBudget
                          ? `Exceeds $${effectiveBudget} cap by $${baselinePoint.monthlyCostUsd - effectiveBudget}/mo`
                          : `Within $${effectiveBudget}/mo budget`}
                      </span>
                    </div>

                    <div
                      className={`p-gutter-sm rounded border ${
                        simulatedPoint.exceedsSla
                          ? "border-error/50 bg-error-container/25"
                          : simulatedPoint.overBudget
                          ? "border-warning/50 bg-warning-container/30"
                          : "border-secondary/40 bg-secondary-container/25"
                      }`}
                    >
                      <span className="font-body text-[11px] text-on-surface-variant uppercase tracking-wide block">
                        Simulated ({multiplier.toFixed(1)}x • {Math.round(simulatedPoint.demandRps)} RPS)
                      </span>
                      <div className="font-mono text-mono-sm text-on-surface mt-1">
                        {activeSelectedPlan.tier}:{" "}
                        <strong>${simulatedPoint.monthlyCostUsd}/mo</strong> •{" "}
                        {simulatedPoint.podsActive}/{activeSelectedPlan.max_replicas} pods •{" "}
                        {simulatedPoint.estP95Ms}ms
                      </div>
                      <span className="font-body text-[11px] text-on-surface block mt-0.5">
                        {simulatedPoint.exceedsCapacity
                          ? `Capacity exceeded! Needs > ${activeSelectedPlan.max_replicas} pods or higher tier.`
                          : simulatedPoint.overBudget
                          ? `Scales safely, but costs $${simulatedPoint.monthlyCostUsd - effectiveBudget}/mo above your $${effectiveBudget} cap.`
                          : `Handles ${Math.round(simulatedPoint.demandRps)} RPS smoothly within $${effectiveBudget} cap.`}
                      </span>
                    </div>
                  </div>

                  {/* Exact Breakpoints Box */}
                  {breakpoints && (
                    <div className="bg-surface-container-low border border-outline-variant rounded p-gutter-sm flex flex-col gap-1 text-[12px] font-body">
                      <div className="flex items-start gap-2">
                        <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-warning-container text-on-warning-container shrink-0">
                          Budget Limit
                        </span>
                        <span className="text-on-surface">{breakpoints.budgetBreakText}</span>
                      </div>
                      <div className="flex items-start gap-2">
                        <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-error-container text-on-error-container shrink-0">
                          Capacity Limit
                        </span>
                        <span className="text-on-surface">{breakpoints.capacityBreakText}</span>
                      </div>
                    </div>
                  )}

                  {uploadNotice && (
                    <div className="px-gutter-sm py-gutter-xs rounded bg-secondary-container text-on-secondary-container font-mono text-mono-sm">
                      {uploadNotice}
                    </div>
                  )}

                  <ForecastChart
                    points={chartSeries}
                    selectedPlan={activeSelectedPlan}
                    activeMultiplier={multiplier}
                    budgetCap={effectiveBudget}
                    slaTargetMs={slaTargetMs}
                  />

                  {/* Plan Persistence, Report Download, and Sandbox Handoff */}
                  <div className="flex flex-wrap items-center justify-between gap-gutter-sm pt-gutter-sm border-t border-outline-variant">
                    <div className="flex items-center gap-2 font-mono text-[11px] text-on-surface-variant">
                      <span className="inline-block h-2 w-2 rounded-full bg-secondary" />
                      <span>
                        {savingPlan
                          ? "Saving selection..."
                          : savingPlanNotice
                          ? savingPlanNotice
                          : activeSavedPlan
                          ? `Saved: ${activeSavedPlan.plan.tier} (${PROVIDER_LABELS[activeSavedPlan.cloud_provider]})`
                          : "Select or import a plan to save it"}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-gutter-xs">
                      <button
                        type="button"
                        onClick={handleDownloadPlanReport}
                        className="inline-flex items-center gap-1.5 px-gutter-md py-1.5 rounded-sm bg-surface-container-lowest text-on-surface border border-outline-variant hover:bg-surface-container-low font-body text-label-md transition-colors"
                      >
                        <span className="material-symbols-outlined text-title-md text-secondary">
                          download
                        </span>
                        <span>Download Plan Report</span>
                      </button>

                      <button
                        type="button"
                        onClick={async () => {
                          if (activeSelectedPlan) {
                            await persistPlanToDb(
                              activeSelectedPlan,
                              importedPlan ? "copilot_import" : "advisor"
                            );
                          }
                          setActiveMode("sandbox");
                        }}
                        className="inline-flex items-center gap-1.5 px-gutter-md py-1.5 rounded-sm bg-primary text-on-primary hover:bg-primary-container font-body text-label-md transition-colors"
                      >
                        <span>Test in Kubernetes Sandbox</span>
                        <span className="material-symbols-outlined text-title-md">
                          arrow_forward
                        </span>
                      </button>
                    </div>
                  </div>
                </article>
              )}
            </>
          )}
        </section>

        {/* Right Docked Panel: Spacious Markdown + Importable Plan Cards */}
        <CopilotPanel
          project={selectedProject}
          analysis={fixedAnalysis}
          selectedPlan={activeSelectedPlan}
          multiplier={multiplier}
          budgetCap={effectiveBudget}
          finopsReport={finopsReport}
          queuedPrompt={copilotQueuedPrompt}
          pushedNotification={copilotPushedNotification}
          onExecuteAction={handleCopilotExecuteAction}
          onImportPlan={(plan) => {
            setImportedPlan(plan);
            setMultiplier(1.0);
            void persistPlanToDb(plan, "copilot_import");
          }}
        />
      </main>

      {/* Full Plan Details Modal (No Truncation + Direct AI Copilot Chat Action) */}
      {inspectedPlan && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
          onClick={() => setInspectedPlan(null)}
        >
          <div
            className="w-full max-w-2xl rounded-lg border border-outline-variant bg-surface-container-lowest shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
            onClick={(e) => e.stopPropagation()}
          >
            <header className="px-6 py-4 border-b border-outline-variant flex items-center justify-between gap-3 bg-surface">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-headline text-headline-md text-on-surface">
                  {inspectedPlan.tier} Plan Architecture
                </h3>
                <span
                  className={`inline-flex items-center px-2.5 py-0.5 rounded-full font-body text-[11px] font-medium ${planBadgeStyle(
                    inspectedPlan
                  )}`}
                >
                  {inspectedPlan.status_label}
                </span>
                <span className="font-mono text-xs text-on-surface-variant">
                  Score {inspectedPlan.score}/100
                </span>
              </div>
              <button
                type="button"
                onClick={() => setInspectedPlan(null)}
                className="p-1 rounded-sm text-on-surface-variant hover:text-on-surface hover:bg-surface-container-low"
                aria-label="Close plan details"
              >
                <span className="material-symbols-outlined">close</span>
              </button>
            </header>

            <div className="p-6 overflow-y-auto flex flex-col gap-5">
              {/* Top Cost & Capacity Strip */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="rounded-md border border-outline-variant bg-surface-container-low/50 p-3">
                  <span className="font-body text-[11px] text-on-surface-variant block">
                    Monthly Spend ({PROVIDER_LABELS[cloudProvider]})
                  </span>
                  <span className="font-headline text-headline-md font-mono text-on-surface font-semibold">
                    ${inspectedPlan.estimated_monthly_cost_usd.toFixed(2)}/mo
                  </span>
                  {fixedAnalysis && (
                    <span className="font-mono text-[11px] text-secondary block mt-0.5">
                      vs{" "}
                      <span className="text-primary">
                        ${fixedAnalysis.baseline_monthly_cost_usd.toFixed(0)}/mo
                      </span>{" "}
                      unoptimized
                    </span>
                  )}
                </div>

                <div className="rounded-md border border-outline-variant bg-surface-container-low/50 p-3">
                  <span className="font-body text-[11px] text-on-surface-variant block">
                    Max Throughput Ceiling
                  </span>
                  <span className="font-headline text-headline-md font-mono text-secondary font-semibold">
                    {Math.round(inspectedPlan.max_supported_rps)} RPS
                  </span>
                  <span className="font-mono text-[11px] text-on-surface-variant block mt-0.5">
                    {(inspectedPlan.max_supported_rps / Math.max(fixedBaseRps, 1)).toFixed(2)}x
                    base ({fixedBaseRps} RPS)
                  </span>
                </div>

                <div className="rounded-md border border-outline-variant bg-surface-container-low/50 p-3">
                  <span className="font-body text-[11px] text-on-surface-variant block">
                    Latency &amp; SLA Risk
                  </span>
                  <span className="font-headline text-headline-md font-mono text-on-surface font-semibold">
                    {inspectedPlan.estimated_p95_latency_ms}ms
                  </span>
                  <span className="font-mono text-[11px] text-on-surface-variant block mt-0.5">
                    Target &lt; {slaTargetMs}ms • {inspectedPlan.sla_risk} Risk
                  </span>
                </div>
              </div>

              {/* Full Kubernetes & Cloud Instance Specs (Un-truncated) */}
              <div className="rounded-md border border-outline-variant p-4 flex flex-col gap-3">
                <h4 className="font-headline text-title-md text-on-surface">
                  Resource Allocation &amp; Instance Mapping
                </h4>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 font-mono text-xs">
                  <div>
                    <span className="text-on-surface-variant text-[10px] block">PER-POD CPU</span>
                    <strong>{(inspectedPlan.cpu_millicores / 1000).toFixed(2)} vCPU</strong> (
                    {inspectedPlan.cpu_millicores}m)
                  </div>
                  <div>
                    <span className="text-on-surface-variant text-[10px] block">PER-POD RAM</span>
                    <strong>{(inspectedPlan.memory_mb / 1024).toFixed(2)} GiB</strong> (
                    {inspectedPlan.memory_mb} Mi)
                  </div>
                  <div>
                    <span className="text-on-surface-variant text-[10px] block">HPA REPLICAS</span>
                    <strong>
                      {inspectedPlan.min_replicas}–{inspectedPlan.max_replicas} pods
                    </strong>
                  </div>
                  <div>
                    <span className="text-on-surface-variant text-[10px] block">PEAK CLUSTER</span>
                    <strong>
                      {(
                        (inspectedPlan.cpu_millicores * inspectedPlan.max_replicas) /
                        1000
                      ).toFixed(2)}{" "}
                      vCPU •{" "}
                      {(
                        (inspectedPlan.memory_mb * inspectedPlan.max_replicas) /
                        1024
                      ).toFixed(2)}{" "}
                      GiB
                    </strong>
                  </div>
                </div>

                <div className="pt-2 border-t border-outline-variant font-mono text-xs flex flex-wrap items-center justify-between gap-2">
                  <span className="text-on-surface-variant">Target Cloud Instance SKU:</span>
                  <span className="text-secondary font-semibold">{inspectedPlan.cloud_sku}</span>
                </div>
              </div>

              {/* Architecture Rationale & Breakpoint Warnings */}
              <div className="rounded-md bg-surface-container-low border border-outline-variant p-3.5 flex flex-col gap-2">
                <p className="font-body text-body-sm text-on-surface leading-relaxed">
                  <strong>Why this configuration:</strong> {inspectedPlan.rationale}
                </p>
                {inspectedPlan.rejection_reason && (
                  <p className="font-body text-body-sm text-primary leading-relaxed">
                    <strong>Constraint note:</strong> {inspectedPlan.rejection_reason}
                  </p>
                )}
              </div>
            </div>

            <footer className="px-6 py-3.5 border-t border-outline-variant bg-surface flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => {
                  const plan = inspectedPlan;
                  setImportedPlan(null);
                  setSelectedTier(plan.tier);
                  void persistPlanToDb(plan, "advisor");
                  setInspectedPlan(null);
                  setCopilotQueuedPrompt({
                    id: Date.now(),
                    text: `Explain the ${plan.tier} plan ($${plan.estimated_monthly_cost_usd.toFixed(0)}/mo, ${(plan.cpu_millicores / 1000).toFixed(2)} vCPU, ${plan.min_replicas}-${plan.max_replicas} pods, ${plan.cloud_sku}) for ${selectedProject?.name || "this app"} and how it handles traffic surges within my $${effectiveBudget}/mo budget.`,
                  });
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-sm bg-secondary text-white hover:opacity-90 font-body text-label-md transition-opacity"
              >
                <span className="material-symbols-outlined text-[17px]">smart_toy</span>
                <span>Ask AI Copilot about {inspectedPlan.tier}</span>
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setInspectedPlan(null)}
                  className="px-3 py-2 rounded-sm border border-outline-variant bg-surface-container-lowest text-on-surface font-body text-label-md hover:bg-surface-container-low"
                >
                  Close
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const plan = inspectedPlan;
                    setImportedPlan(null);
                    setSelectedTier(plan.tier);
                    void persistPlanToDb(plan, "advisor");
                    setInspectedPlan(null);
                  }}
                  className="px-4 py-2 rounded-sm bg-primary text-on-primary hover:bg-primary-container font-body text-label-md transition-colors"
                >
                  Select {inspectedPlan.tier} for What-If
                </button>
              </div>
            </footer>
          </div>
        </div>
      )}
    </div>
  );
}

export default function DashboardPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-surface flex items-center justify-center font-body text-body-md text-on-surface-variant">
          Loading AIOS Dashboard...
        </div>
      }
    >
      <DashboardContent />
    </Suspense>
  );
}
