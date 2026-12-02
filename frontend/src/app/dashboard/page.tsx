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
  const [baseRpsInput, setBaseRpsInput] = useState<string>("100");
  const [multiplier, setMultiplier] = useState<number>(1.0);
  const [budgetOverride, setBudgetOverride] = useState<string>("40");
  const [selectedTier, setSelectedTier] = useState<string>("Balanced");
  const [uploadingMetrics, setUploadingMetrics] = useState(false);
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [activeMode, setActiveMode] = useState<"advisor" | "sandbox" | "autopilot" | "export">(
    "advisor"
  );

  const runAnalysis = useCallback(
    async (
      projectId: string,
      mult: number,
      baseRpsVal: string,
      budgetVal: string,
      saveAsBaseline = false
    ) => {
      setLoadingAnalysis(true);
      try {
        const budgetNum = Number(budgetVal);
        const rpsNum = Number(baseRpsVal);
        if (
          mult === 1.0 &&
          (!budgetVal || Number.isNaN(budgetNum) || budgetNum <= 0) &&
          (!baseRpsVal || Number.isNaN(rpsNum) || rpsNum <= 0)
        ) {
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
              base_rps_override: !Number.isNaN(rpsNum) && rpsNum > 0 ? rpsNum : null,
              budget_override_usd: !Number.isNaN(budgetNum) && budgetNum > 0 ? budgetNum : null,
            }),
          });
          if (resp.ok) {
            const data: AdvisorAnalyzeResponse = await resp.json();
            setAnalysis(data);
            if (saveAsBaseline) setBaselineAnalysis(data);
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
        const initBudget = String(target.sla?.monthly_budget_usd || 40);
        const initRps = String(target.workload?.requests_per_second || 100);
        setBudgetOverride(initBudget);
        setBaseRpsInput(initRps);
        await runAnalysis(target.id, 1.0, initRps, initBudget, true);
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
    const b = String(proj.sla?.monthly_budget_usd || 40);
    const r = String(proj.workload?.requests_per_second || 100);
    setBudgetOverride(b);
    setBaseRpsInput(r);
    setUploadNotice(null);
    await runAnalysis(proj.id, 1.0, r, b, true);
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
      await runAnalysis(selectedProject.id, newMult, baseRpsInput, budgetOverride, false);
    }
  };

  const handleApplyControls = async () => {
    if (selectedProject) {
      await runAnalysis(selectedProject.id, multiplier, baseRpsInput, budgetOverride, multiplier === 1.0);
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
      setBaseRpsInput(String(result.analysis.base_rps));
      setMultiplier(1.0);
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

  const planBadgeStyle = (plan: AdvisorAnalyzeResponse["plans"][number]) => {
    if (!plan.viable) return "bg-error-container text-on-error-container";
    if (!plan.within_budget) return "bg-warning-container text-on-warning-container";
    if (plan.tier === "Balanced") return "bg-secondary-container text-on-secondary-container";
    return "bg-success-container text-on-success-container";
  };

  const baseBest = baselineAnalysis?.plans.find((p) => p.viable) || baselineAnalysis?.plans[0];
  const simBalanced = analysis?.plans.find((p) => p.tier === "Balanced");
  const effectiveBudget = Number(budgetOverride) || selectedProject?.sla?.monthly_budget_usd || 40;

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

          {/* Transparent Data Source Card */}
          {analysis && (
            <section className="bg-surface-container-low border border-outline-variant rounded-md p-gutter-md flex flex-col gap-gutter-xs">
              <div className="flex items-center justify-between">
                <span className="font-body text-label-md text-on-surface">Input Basis</span>
                <InfoTooltip
                  title="How Calculations Work"
                  align="left"
                  description="RPS comes from your expected traffic input (or uploaded CSV/JSON logs). Pod CPU/RAM is sized around your budget cap and codebase stack."
                />
              </div>
              <span
                className={`inline-flex w-fit items-center gap-1 px-2 py-0.5 rounded-full font-body text-[11px] ${
                  analysis.metrics_source === "uploaded-metrics"
                    ? "bg-success-container text-on-success-container"
                    : "bg-secondary-container text-on-secondary-container"
                }`}
              >
                {analysis.metrics_source === "uploaded-metrics"
                  ? "Uploaded Logs (94%)"
                  : "User RPS + Stack (88%)"}
              </span>
              <p className="font-body text-[11px] text-on-surface-variant leading-relaxed">
                {analysis.metrics_source === "uploaded-metrics"
                  ? "Evaluated directly from your uploaded telemetry rows."
                  : "Using your expected RPS & budget cap. Edit both anytime in What-If."}
              </p>
            </section>
          )}
        </aside>

        {/* Center Workspace */}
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
                    Currently focused on the Budget-Aware Advisor and What-If Simulator.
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
                        Unoptimized Cost
                      </span>
                      <InfoTooltip
                        title="Unoptimized Baseline Spend"
                        align="left"
                        description="What default oversized pods would cost monthly before applying budget-aware rightsizing."
                      />
                    </div>
                    <span className="font-headline text-headline-md text-on-surface font-mono tabular-nums block mt-0.5">
                      ${analysis ? analysis.baseline_monthly_cost_usd.toFixed(0) : "--"}/mo
                    </span>
                  </div>

                  <div>
                    <div className="flex items-center gap-1.5">
                      <span className="font-body text-label-md text-on-surface-variant">
                        Active Load
                      </span>
                      <InfoTooltip
                        title="Requests Per Second (RPS)"
                        description="Calculated directly from your Base RPS × Traffic Multiplier (or uploaded telemetry). Edit Base RPS below in What-If anytime."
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
                        description="95% of user requests must complete faster than this limit. Any plan exceeding this under your simulated RPS is marked Rejected."
                      />
                    </div>
                    <span className="font-headline text-headline-md text-secondary font-mono tabular-nums block mt-0.5">
                      p95 &lt; {analysis ? `${analysis.sla_target_ms}ms` : "--"}
                    </span>
                  </div>
                </div>

                {/* Key Takeaways & Rejection Reasons Upfront */}
                {analysis && analysis.findings.length > 0 && (
                  <div className="bg-surface-container-low border border-outline-variant rounded p-gutter-sm">
                    <span className="font-body text-label-md text-on-surface block mb-1">
                      Advisor Summary &amp; Capacity Decisions
                    </span>
                    <ul className="list-disc list-inside space-y-0.5 font-body text-body-sm text-on-surface-variant">
                      {analysis.findings.map((f, idx) => (
                        <li key={idx}>{f}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>

              {/* 2. Budget-Aware 3-Plan Matrix */}
              <div className="flex flex-col gap-gutter-sm">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <h2 className="font-headline text-title-lg text-on-surface">
                      Cloud Plans (Capped Around ${effectiveBudget}/mo)
                    </h2>
                    <InfoTooltip
                      title="Budget-Aware Multi-Plan Optimizer"
                      description="Economy & Balanced scale pod CPU/RAM to stay around your budget cap. If your simulated RPS exceeds what that budget can handle safely, the card clearly marks Rejected and shows why."
                    />
                  </div>
                  <span className="font-body text-body-sm text-on-surface-variant">
                    {loadingAnalysis ? "Recalculating..." : `Load: ${analysis?.predicted_peak_rps || 0} RPS`}
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-gutter-md items-stretch">
                  {(analysis?.plans || []).map((plan) => {
                    const isPicked = selectedTier === plan.tier;
                    const borderStyle = !plan.viable
                      ? "border-2 border-error/50 bg-error-container/10"
                      : plan.tier === "Balanced" && plan.within_budget
                      ? "border-2 border-secondary bg-surface-container-lowest"
                      : isPicked
                      ? "border-2 border-primary bg-surface-container-lowest"
                      : "border border-outline-variant bg-surface-container-lowest";

                    return (
                      <article
                        key={plan.tier}
                        className={`h-full rounded p-gutter-md flex flex-col justify-between gap-gutter-sm transition-colors ${borderStyle}`}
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

                          <h3 className="font-headline text-title-lg text-on-surface mt-1">
                            {plan.tier}
                          </h3>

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
                            <li
                              className="text-[11px] text-secondary truncate"
                              title={plan.cloud_sku}
                            >
                              {plan.cloud_sku}
                            </li>
                          </ul>

                          {plan.rejection_reason && (
                            <p className="mt-1 p-1.5 rounded bg-surface-container-low border border-outline-variant font-body text-[11px] text-on-surface leading-snug">
                              {plan.rejection_reason}
                            </p>
                          )}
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

              {/* 3. Interactive What-If Simulator (User Base RPS + Multiplier + Budget Cap + Load vs Capacity Chart) */}
              <article className="bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-md flex flex-col gap-gutter-md">
                <header className="flex flex-wrap items-center justify-between gap-gutter-sm">
                  <div>
                    <div className="flex items-center gap-1.5">
                      <h2 className="font-headline text-title-lg text-on-surface">
                        Interactive What-If Simulator
                      </h2>
                      <InfoTooltip
                        title="What-If Load & Budget Simulator"
                        description="Set your expected Base Peak RPS, adjust the Traffic Multiplier (1x to 5x), and set your Budget Cap. The chart shows the exact point where Economy or Balanced plans hit their max capacity."
                      />
                    </div>
                    <p className="font-body text-body-sm text-on-surface-variant">
                      Set your Base RPS, multiply traffic, and test which plans survive within budget
                    </p>
                  </div>

                  <div className="flex items-center gap-gutter-xs">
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
                    <InfoTooltip
                      title="Optional Server Logs (CSV/JSON)"
                      align="right"
                      description="If you already have real production logs (timestamp, cpu_pct, memory_pct, rps, latency_ms), upload them here so AIOS evaluates your actual peak RPS instead of your manual input."
                    />
                  </div>
                </header>

                {/* Controls: Base RPS + Multiplier Pills + Slider + Budget Cap */}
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
                        onClick={handleApplyControls}
                        className="w-full px-gutter-sm py-1.5 rounded-sm bg-secondary text-on-secondary hover:bg-tertiary font-body text-label-md transition-colors"
                      >
                        Recalculate Plans
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-gutter-sm pt-2 border-t border-outline-variant">
                    <div className="flex items-center gap-gutter-sm flex-1 min-w-[200px]">
                      <span className="font-body text-label-md text-on-surface shrink-0">
                        Surge:
                      </span>
                      <input
                        id="traffic-slider"
                        type="range"
                        min={0.5}
                        max={5}
                        step={0.5}
                        value={multiplier}
                        onChange={(e) => handleMultiplierChange(parseFloat(e.target.value))}
                        className="w-full accent-primary cursor-pointer"
                      />
                      <span className="font-mono text-mono-sm text-primary font-semibold shrink-0 w-24 text-right">
                        {multiplier.toFixed(1)}x ({Math.round((Number(baseRpsInput) || 100) * multiplier)} RPS)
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
                          onClick={() => handleMultiplierChange(m)}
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

                {/* Before vs. After Simulation Impact Strip */}
                {baseBest && simBalanced && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-gutter-sm">
                    <div className="p-gutter-sm rounded border border-outline-variant bg-surface-container-lowest">
                      <span className="font-body text-[11px] text-outline uppercase tracking-wide block">
                        Baseline (1.0x • {baselineAnalysis?.predicted_peak_rps} RPS)
                      </span>
                      <div className="font-mono text-mono-sm text-on-surface mt-1">
                        {baseBest.tier}: <strong>${baseBest.estimated_monthly_cost_usd.toFixed(0)}/mo</strong>{" "}
                        • {baseBest.min_replicas}–{baseBest.max_replicas} pods •{" "}
                        {baseBest.estimated_p95_latency_ms}ms
                      </div>
                    </div>

                    <div
                      className={`p-gutter-sm rounded border ${
                        !simBalanced.viable || !simBalanced.within_budget
                          ? "border-primary/40 bg-error-container/25"
                          : "border-secondary/40 bg-secondary-container/25"
                      }`}
                    >
                      <span className="font-body text-[11px] text-on-surface-variant uppercase tracking-wide block">
                        Simulated ({multiplier.toFixed(1)}x • {analysis?.predicted_peak_rps} RPS • ${effectiveBudget} Cap)
                      </span>
                      <div className="font-mono text-mono-sm text-on-surface mt-1">
                        Balanced: <strong>${simBalanced.estimated_monthly_cost_usd.toFixed(0)}/mo</strong>{" "}
                        • {simBalanced.status_label} • {simBalanced.estimated_p95_latency_ms}ms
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
                  activeMultiplier={multiplier}
                  metricsSource={analysis?.metrics_source || "user-input"}
                />
              </article>
            </>
          )}
        </section>

        {/* Right Docked Panel: Spacious Markdown + Plan Card AI Copilot */}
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
