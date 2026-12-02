"use client";

import { Suspense, useEffect, useState, useCallback } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { AppShellHeader } from "@/components/AppShellHeader";
import { CopilotPanel } from "@/components/CopilotPanel";
import { ForecastChart } from "@/components/ForecastChart";
import { InfoTooltip } from "@/components/InfoTooltip";
import { apiUrl } from "@/lib/api";
import type { AdvisorAnalyzeResponse, ProjectRecord } from "@/lib/types";

function DashboardContent() {
  const searchParams = useSearchParams();
  const initialProjectId = searchParams.get("project");

  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [selectedProject, setSelectedProject] = useState<ProjectRecord | null>(null);
  const [baselineAnalysis, setBaselineAnalysis] = useState<AdvisorAnalyzeResponse | null>(null);
  const [analysis, setAnalysis] = useState<AdvisorAnalyzeResponse | null>(null);
  const [loadingProjects, setLoadingProjects] = useState(true);
  const [loadingAnalysis, setLoadingAnalysis] = useState(false);

  // Interactive What-If state
  const [multiplier, setMultiplier] = useState<number>(1.0);
  const [budgetOverride, setBudgetOverride] = useState<string>("");
  const [selectedTier, setSelectedTier] = useState<string>("Balanced");
  const [uploadingMetrics, setUploadingMetrics] = useState(false);
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [activeMode, setActiveMode] = useState<"advisor" | "sandbox" | "autopilot" | "export">(
    "advisor"
  );

  const runAnalysis = useCallback(
    async (projectId: string, mult: number, budgetVal: string, saveAsBaseline = false) => {
      setLoadingAnalysis(true);
      try {
        const budgetNum = Number(budgetVal);
        if (mult === 1.0 && (!budgetVal || Number.isNaN(budgetNum) || budgetNum <= 0)) {
          const resp = await fetch(apiUrl(`/api/v1/advisor/projects/${projectId}/analyze`));
          if (resp.ok) {
            const data: AdvisorAnalyzeResponse = await resp.json();
            setAnalysis(data);
            if (saveAsBaseline) setBaselineAnalysis(data);
          }
        } else {
          const resp = await fetch(apiUrl(`/api/v1/advisor/projects/${projectId}/what-if`), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              traffic_multiplier: mult,
              budget_override_usd: !Number.isNaN(budgetNum) && budgetNum > 0 ? budgetNum : null,
            }),
          });
          if (resp.ok) {
            setAnalysis(await resp.json());
          }
        }
      } finally {
        setLoadingAnalysis(false);
      }
    },
    []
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
        setSelectedProject(target);
        setBudgetOverride(String(target.sla?.monthly_budget_usd || 100));
        await runAnalysis(target.id, 1.0, "", true);
      } else {
        setSelectedProject(null);
        setAnalysis(null);
        setBaselineAnalysis(null);
      }
    } finally {
      setLoadingProjects(false);
    }
  }, [initialProjectId, runAnalysis]);

  useEffect(() => {
    loadProjects();
  }, [loadProjects]);

  const handleSelectProject = async (proj: ProjectRecord) => {
    setSelectedProject(proj);
    setMultiplier(1.0);
    setBudgetOverride(String(proj.sla?.monthly_budget_usd || 100));
    setUploadNotice(null);
    await runAnalysis(proj.id, 1.0, "", true);
  };

  const handleDeleteProject = async (e: React.MouseEvent, projId: string, projName: string) => {
    e.stopPropagation();
    if (!window.confirm(`Delete "${projName}" from Neon DB?`)) return;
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
            setAnalysis(null);
            setBaselineAnalysis(null);
          }
        }
      }
    } finally {
      setDeletingId(null);
    }
  };

  const handleMultiplierChange = async (newMult: number) => {
    setMultiplier(newMult);
    if (selectedProject) {
      await runAnalysis(selectedProject.id, newMult, budgetOverride, false);
    }
  };

  const handleBudgetApply = async () => {
    if (selectedProject) {
      await runAnalysis(selectedProject.id, multiplier, budgetOverride, false);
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
      setAnalysis(result.analysis);
      setBaselineAnalysis(result.analysis);
      setMultiplier(1.0);
      setUploadNotice(
        `Loaded ${result.rows_parsed} rows (${file.name}) • Avg CPU ${result.avg_cpu_utilization}% • Peak ${result.peak_rps} RPS`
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

  const riskBadgeClass = (risk: "Low" | "Medium" | "High") => {
    if (risk === "Low") return "bg-success-container text-on-success-container";
    if (risk === "Medium") return "bg-warning-container text-on-warning-container";
    return "bg-error-container text-on-error-container";
  };

  const baseBalanced = baselineAnalysis?.plans.find((p) => p.tier === "Balanced");
  const simBalanced = analysis?.plans.find((p) => p.tier === "Balanced");
  const effectiveBudget = Number(budgetOverride) || selectedProject?.sla?.monthly_budget_usd || 100;
  const slaCeilingRps = (baselineAnalysis?.predicted_peak_rps || 350) * 1.35;

  return (
    <div className="min-h-screen flex flex-col bg-surface text-on-surface">
      <AppShellHeader activeMode={activeMode} onModeChange={setActiveMode} />

      <main className="flex-1 max-w-[1440px] w-full mx-auto px-page-margin py-gutter-lg grid grid-cols-1 lg:grid-cols-12 gap-gutter-lg items-start">
        {/* Left Rail: Clean Project Services + Data Transparency */}
        <aside className="lg:col-span-3 xl:col-span-2 flex flex-col gap-gutter-md">
          <section className="bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-md flex flex-col gap-gutter-sm">
            <div className="flex items-center justify-between gap-gutter-xs">
              <div>
                <h2 className="font-body text-title-md text-on-surface">Projects</h2>
                <span className="font-mono text-[11px] text-outline">
                  {projects.length} in Neon DB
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
                      ${p.sla?.monthly_budget_usd || 100}/mo cap
                    </p>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Transparent Data Source Card */}
          {analysis && (
            <section className="bg-surface-container-low border border-outline-variant rounded-md p-gutter-md flex flex-col gap-gutter-xs">
              <div className="flex items-center justify-between">
                <span className="font-body text-label-md text-on-surface">Data Basis</span>
                <InfoTooltip
                  title="How Numbers Are Estimated"
                  align="left"
                  description="When no CSV/JSON server logs are uploaded, AIOS infers baseline CPU, RAM, and RPS from your detected frameworks (e.g., Next.js, FastAPI, AI/RAG). Upload real traffic logs for 94% confidence ML forecasting."
                />
              </div>
              <span
                className={`inline-flex w-fit items-center gap-1 px-2 py-0.5 rounded-full font-body text-[11px] ${
                  analysis.metrics_source === "uploaded-metrics"
                    ? "bg-success-container text-on-success-container"
                    : "bg-warning-container text-on-warning-container"
                }`}
              >
                {analysis.metrics_source === "uploaded-metrics"
                  ? "Real Telemetry (94%)"
                  : "Codebase Estimate (86%)"}
              </span>
              <p className="font-body text-[11px] text-on-surface-variant leading-relaxed">
                {analysis.metrics_source === "uploaded-metrics"
                  ? "Forecast & costs are fitted to your uploaded workload metrics."
                  : "Sized from detected repo libraries. Upload CSV/JSON logs anytime for real data."}
              </p>
            </section>
          )}
        </aside>

        {/* Center Workspace: Key Points + 3-Plan Matrix Upfront, Interactive What-If Below */}
        <section className="lg:col-span-5 xl:col-span-6 flex flex-col gap-gutter-lg">
          {activeMode !== "advisor" && (
            <div className="bg-warning-container text-on-warning-container border border-outline-variant rounded-md p-gutter-md flex items-center justify-between gap-gutter-md">
              <div className="flex items-center gap-gutter-sm">
                <span className="material-symbols-outlined text-title-lg">construction</span>
                <div>
                  <p className="font-body text-title-md">
                    {activeMode === "export"
                      ? "Config & YAML Export comes in the next step."
                      : "Kubernetes Sandbox & Autopilot come in Step 3."}
                  </p>
                  <p className="font-body text-body-sm">
                    Currently focused on the Stack-Aware Advisor, What-If Simulator, and Metric
                    Upload.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setActiveMode("advisor")}
                className="px-gutter-md py-gutter-xs rounded-sm bg-surface-container-lowest text-on-surface border border-outline-variant font-body text-label-md shrink-0"
              >
                Back to Advisor
              </button>
            </div>
          )}

          {!selectedProject && !loadingProjects ? (
            <div className="bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-xl text-center flex flex-col items-center gap-gutter-md">
              <span className="material-symbols-outlined text-display-lg text-primary">
                cloud_upload
              </span>
              <h1 className="font-headline text-headline-md text-on-surface">
                Import a project to start AI Cloud Advisor
              </h1>
              <p className="font-body text-body-md text-on-surface-variant max-w-md">
                Add a GitHub link, `.zip` archive, or workload history CSV/JSON to inspect Economy,
                Balanced, and Performance cloud plans.
              </p>
              <Link
                href="/import"
                className="inline-flex items-center gap-gutter-xs px-gutter-lg py-gutter-sm rounded-sm bg-primary text-on-primary hover:bg-primary-container transition-colors"
              >
                <span className="material-symbols-outlined text-title-md">upload_file</span>
                <span className="font-body text-label-lg">Import Project &amp; Workload</span>
              </Link>
            </div>
          ) : (
            <>
              {/* 1. Executive Summary + Key Points + Info Tooltips */}
              <div className="bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-md flex flex-col gap-gutter-md">
                <div className="flex flex-wrap items-start justify-between gap-gutter-sm">
                  <div>
                    <div className="flex flex-wrap items-center gap-gutter-sm">
                      <h1 className="font-headline text-headline-lg text-on-surface">
                        {selectedProject?.name || "Loading..."}
                      </h1>
                      {analysis && (
                        <span
                          role="status"
                          className={`inline-flex items-center gap-gutter-xs px-gutter-sm py-gutter-xs rounded-full ${
                            analysis.over_provisioned
                              ? "bg-success-container text-on-success-container"
                              : "bg-secondary-container text-on-secondary-container"
                          }`}
                        >
                          <span className="material-symbols-outlined text-label-lg">
                            check_circle
                          </span>
                          <span className="font-body text-label-md">
                            {analysis.over_provisioned
                              ? `Save up to ${Math.round(analysis.over_provisioned_pct)}% waste`
                              : "Healthy Utilization"}
                          </span>
                        </span>
                      )}
                    </div>
                    <p className="font-mono text-mono-sm text-on-surface-variant mt-gutter-xs break-all">
                      {selectedProject?.project_url ||
                        selectedProject?.docker_image ||
                        selectedProject?.archive_filename ||
                        "Registered workspace"}
                    </p>
                  </div>
                </div>

                {/* Detected Stack Tags */}
                {analysis && analysis.detected_stack.length > 0 && (
                  <div className="flex flex-wrap gap-gutter-xs">
                    {analysis.detected_stack.map((tag) => (
                      <span
                        key={tag}
                        className="font-mono text-[11px] px-2 py-0.5 rounded-sm bg-surface-container-low border border-outline-variant text-on-surface-variant"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                )}

                {/* 3-Metric KPI Row with Plain-English Hover Tooltips */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-gutter-md pt-gutter-sm border-t border-outline-variant">
                  <div>
                    <div className="flex items-center gap-1.5">
                      <span className="font-body text-label-md text-on-surface-variant">
                        Baseline Spend
                      </span>
                      <InfoTooltip
                        title="Baseline Monthly Spend"
                        align="left"
                        description="Estimated monthly cloud compute cost before optimization: (vCPU × $24/mo + RAM GB × $4.50/mo) × pod replicas. Inferred from your stack until real logs are uploaded."
                      />
                    </div>
                    <span className="font-headline text-headline-md text-on-surface font-mono tabular-nums block mt-0.5">
                      ${analysis ? analysis.baseline_monthly_cost_usd.toFixed(0) : "--"}/mo
                    </span>
                  </div>

                  <div>
                    <div className="flex items-center gap-1.5">
                      <span className="font-body text-label-md text-on-surface-variant">
                        Predicted Peak
                      </span>
                      <InfoTooltip
                        title="RPS (Requests Per Second)"
                        description="Peak number of incoming user/API requests per second your app is expected to handle during busy hours. Derived from your stack profile or fitted from uploaded CSV/JSON traffic."
                      />
                    </div>
                    <span className="font-headline text-headline-md text-on-surface font-mono tabular-nums block mt-0.5">
                      {analysis ? `${analysis.predicted_peak_rps} RPS` : "--"}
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
                        description="p95 means 95% of user requests must finish faster than this limit (e.g., 250ms = 0.25 seconds). Plans exceeding this threshold are flagged as Medium/High SLA Risk."
                      />
                    </div>
                    <span className="font-headline text-headline-md text-secondary font-mono tabular-nums block mt-0.5">
                      p95 &lt; {analysis ? `${analysis.sla_target_ms}ms` : "--"}
                    </span>
                  </div>
                </div>

                {/* Key Takeaways Upfront */}
                {analysis && analysis.findings.length > 0 && (
                  <div className="bg-surface-container-low border border-outline-variant rounded p-gutter-sm">
                    <span className="font-body text-label-md text-on-surface block mb-1">
                      Key Takeaways
                    </span>
                    <ul className="list-disc list-inside space-y-0.5 font-body text-body-sm text-on-surface-variant">
                      {analysis.findings.slice(0, 3).map((f, idx) => (
                        <li key={idx}>{f}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>

              {/* 2. Multi-Plan Optimization Candidates (Visible Immediately Above the Fold!) */}
              <div className="flex flex-col gap-gutter-sm">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <h2 className="font-headline text-title-lg text-on-surface">
                      Recommended Cloud Plans
                    </h2>
                    <InfoTooltip
                      title="Multi-Plan Optimizer"
                      description="Generates 3 distinct infrastructure tiers (Economy, Balanced, Performance) mapped to AWS/GCP/DigitalOcean instance types, balancing cost savings against p95 latency risk."
                    />
                  </div>
                  <span className="font-body text-body-sm text-on-surface-variant">
                    {loadingAnalysis ? "Recalculating..." : `At ${multiplier.toFixed(1)}x traffic`}
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-gutter-md items-stretch">
                  {(analysis?.plans || []).map((plan) => {
                    const isBalanced = plan.tier === "Balanced";
                    const isPicked = selectedTier === plan.tier;
                    const overBudget = plan.estimated_monthly_cost_usd > effectiveBudget;
                    const deltaLabel =
                      plan.savings_pct <= 0
                        ? `${plan.savings_pct}% vs baseline`
                        : `+${plan.savings_pct}% vs baseline`;

                    return (
                      <article
                        key={plan.tier}
                        className={`h-full bg-surface-container-lowest rounded p-gutter-md flex flex-col justify-between gap-gutter-sm transition-colors ${
                          isBalanced
                            ? "border-2 border-secondary"
                            : isPicked
                            ? "border-2 border-primary"
                            : "border border-outline-variant"
                        }`}
                      >
                        <div className="flex flex-col gap-gutter-xs">
                          <header className="flex items-center justify-between gap-1">
                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded-full font-body text-[11px] ${
                                isBalanced
                                  ? "bg-secondary-container text-on-secondary-container"
                                  : riskBadgeClass(plan.sla_risk)
                              }`}
                            >
                              {isBalanced ? "Recommended" : `${plan.sla_risk} Risk`}
                            </span>
                            <span className="font-mono text-[11px] text-outline">
                              Score {plan.score}
                            </span>
                          </header>

                          <h3 className="font-headline text-title-lg text-on-surface mt-1">
                            {plan.tier}
                          </h3>

                          <div>
                            <span className="font-headline text-headline-md text-on-surface font-mono tabular-nums">
                              ${plan.estimated_monthly_cost_usd.toFixed(0)}/mo
                            </span>
                            <span
                              className={`font-mono text-[11px] block ${
                                overBudget
                                  ? "text-error font-semibold"
                                  : plan.savings_pct <= 0
                                  ? "text-secondary"
                                  : "text-on-surface-variant"
                              }`}
                            >
                              {overBudget
                                ? `Over $${effectiveBudget} budget`
                                : deltaLabel}
                            </span>
                          </div>

                          <ul className="flex flex-col gap-1 pt-2 border-t border-outline-variant font-mono text-[12px] text-on-surface-variant">
                            <li>
                              {plan.min_replicas}–{plan.max_replicas} pods
                            </li>
                            <li>
                              {(plan.cpu_millicores / 1000).toFixed(2)} vCPU •{" "}
                              {(plan.memory_mb / 1024).toFixed(1)} GiB
                            </li>
                            <li>Est. p95: {plan.estimated_p95_latency_ms}ms</li>
                            <li
                              className="text-[11px] text-secondary truncate"
                              title={plan.cloud_sku}
                            >
                              {plan.cloud_sku}
                            </li>
                          </ul>
                        </div>

                        <footer className="pt-2 border-t border-outline-variant">
                          <button
                            type="button"
                            onClick={() => setSelectedTier(plan.tier)}
                            className={`w-full inline-flex items-center justify-center px-gutter-sm py-1.5 rounded-sm transition-colors duration-state-change ${
                              isPicked
                                ? "bg-primary text-on-primary hover:bg-primary-container"
                                : "bg-surface-container-lowest text-on-surface border border-outline-variant hover:bg-surface-container-low"
                            }`}
                          >
                            <span className="font-body text-label-md">
                              {isPicked ? "Selected" : `Select ${plan.tier}`}
                            </span>
                          </button>
                        </footer>
                      </article>
                    );
                  })}
                </div>
              </div>

              {/* 3. Interactive What-If Simulator + Before/After + Optional Metric Upload */}
              <article className="bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-md flex flex-col gap-gutter-md">
                <header className="flex flex-wrap items-center justify-between gap-gutter-sm">
                  <div className="flex items-center gap-1.5">
                    <div>
                      <div className="flex items-center gap-1.5">
                        <h2 className="font-headline text-title-lg text-on-surface">
                          What-If Simulator &amp; Traffic Forecast
                        </h2>
                        <InfoTooltip
                          title="What-If Simulation"
                          description="Stress-test your app before deploying: simulate 2x–5x traffic spikes or tighter monthly budgets to see how pod counts, costs, and p95 latency change."
                        />
                      </div>
                      <p className="font-body text-body-sm text-on-surface-variant">
                        Test traffic surges or upload real CSV/JSON telemetry logs
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-gutter-xs">
                    {/* Optional CSV/JSON Metric Upload + Tooltip */}
                    <label className="inline-flex items-center gap-gutter-xs px-gutter-sm py-gutter-xs rounded-sm bg-surface-container-lowest text-on-surface border border-outline-variant hover:bg-surface-container-low cursor-pointer transition-colors duration-state-change">
                      <span className="material-symbols-outlined text-title-md text-secondary">
                        upload_file
                      </span>
                      <span className="font-body text-label-md">
                        {uploadingMetrics ? "Parsing..." : "Upload CSV/JSON"}
                      </span>
                      <input
                        type="file"
                        accept=".csv,.json"
                        onChange={handleMetricsUpload}
                        className="hidden"
                      />
                    </label>
                    <InfoTooltip
                      title="Upload Real Server Metrics (Optional)"
                      align="right"
                      description="Upload a CSV or JSON file with columns (timestamp, cpu_pct, memory_pct, rps, latency_ms). AIOS runs scikit-learn trend regression to replace codebase estimates with real traffic forecasts."
                    />
                  </div>
                </header>

                {/* Controls: Multiplier Pills + Slider + Budget Cap */}
                <div className="flex flex-col gap-gutter-sm bg-surface-container-low border border-outline-variant rounded p-gutter-sm">
                  <div className="flex flex-wrap items-center justify-between gap-gutter-sm">
                    <div className="flex items-center gap-1.5">
                      <span className="font-body text-label-md text-on-surface">
                        Traffic Multiplier
                      </span>
                      <InfoTooltip
                        title="Traffic Surge Multiplier"
                        align="left"
                        description="Multiplies incoming RPS (e.g., 2.0x = double the users), scales CPU demand, and recalculates latency and required pods."
                      />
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
                          onClick={() => handleMultiplierChange(m)}
                          className={`px-2 py-0.5 rounded-sm font-mono text-[12px] transition-colors duration-state-change ${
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

                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-gutter-md items-center pt-1">
                    <div className="sm:col-span-7 flex items-center gap-gutter-sm">
                      <input
                        id="traffic-slider"
                        type="range"
                        min={0.5}
                        max={10}
                        step={0.5}
                        value={multiplier}
                        onChange={(e) => handleMultiplierChange(parseFloat(e.target.value))}
                        className="w-full accent-primary cursor-pointer"
                      />
                      <span className="font-mono text-mono-sm text-primary font-semibold shrink-0 w-14 text-right">
                        {multiplier.toFixed(1)}x
                      </span>
                    </div>

                    <div className="sm:col-span-5 flex items-center gap-gutter-xs">
                      <div className="flex-1 flex items-center gap-1">
                        <span className="font-body text-label-sm text-on-surface-variant shrink-0">
                          Budget $
                        </span>
                        <input
                          id="budget-override"
                          type="number"
                          min={10}
                          step={10}
                          value={budgetOverride}
                          onChange={(e) => setBudgetOverride(e.target.value)}
                          className="w-full rounded-sm border border-outline-variant bg-surface-container-lowest px-2 py-1 font-mono text-mono-sm text-on-surface focus:border-primary focus:outline-none"
                        />
                      </div>
                      <button
                        type="button"
                        onClick={handleBudgetApply}
                        className="px-gutter-sm py-1 rounded-sm bg-secondary text-on-secondary hover:bg-tertiary font-body text-label-md transition-colors"
                      >
                        Apply
                      </button>
                    </div>
                  </div>
                </div>

                {/* Before vs. After Simulation Impact Strip */}
                {baseBalanced && simBalanced && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-gutter-sm">
                    <div className="p-gutter-sm rounded border border-outline-variant bg-surface-container-lowest">
                      <span className="font-body text-[11px] text-outline uppercase tracking-wide block">
                        Baseline (1.0x Traffic)
                      </span>
                      <div className="font-mono text-mono-sm text-on-surface mt-1">
                        Balanced: <strong>${baseBalanced.estimated_monthly_cost_usd.toFixed(0)}/mo</strong>{" "}
                        • {baseBalanced.min_replicas}–{baseBalanced.max_replicas} pods •{" "}
                        {baseBalanced.estimated_p95_latency_ms}ms
                      </div>
                    </div>

                    <div
                      className={`p-gutter-sm rounded border ${
                        simBalanced.sla_risk === "High" ||
                        simBalanced.estimated_monthly_cost_usd > effectiveBudget
                          ? "border-primary/40 bg-error-container/30"
                          : "border-secondary/40 bg-secondary-container/25"
                      }`}
                    >
                      <span className="font-body text-[11px] text-on-surface-variant uppercase tracking-wide block">
                        Simulated ({multiplier.toFixed(1)}x Traffic • ${effectiveBudget} Cap)
                      </span>
                      <div className="font-mono text-mono-sm text-on-surface mt-1">
                        Balanced: <strong>${simBalanced.estimated_monthly_cost_usd.toFixed(0)}/mo</strong>{" "}
                        • {simBalanced.min_replicas}–{simBalanced.max_replicas} pods •{" "}
                        {simBalanced.estimated_p95_latency_ms}ms ({simBalanced.sla_risk} Risk)
                      </div>
                    </div>
                  </div>
                )}

                {uploadNotice && (
                  <div className="px-gutter-sm py-gutter-xs rounded bg-secondary-container text-on-secondary-container font-mono text-mono-sm">
                    {uploadNotice}
                  </div>
                )}

                <ForecastChart
                  series={analysis?.forecast_series || []}
                  multiplier={multiplier}
                  metricsSource={analysis?.metrics_source || "stack-inferred"}
                  slaCeilingRps={slaCeilingRps}
                />
              </article>
            </>
          )}
        </section>

        {/* Right Docked Panel: Spacious Markdown-Enabled AI Copilot */}
        <CopilotPanel
          project={selectedProject}
          analysis={analysis}
          multiplier={multiplier}
        />
      </main>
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
