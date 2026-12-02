"use client";

import { Suspense, useEffect, useState, useCallback } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { AppShellHeader } from "@/components/AppShellHeader";
import { CopilotPanel } from "@/components/CopilotPanel";
import { ForecastChart } from "@/components/ForecastChart";
import type { AdvisorAnalyzeResponse, ProjectRecord } from "@/lib/types";

function DashboardContent() {
  const searchParams = useSearchParams();
  const initialProjectId = searchParams.get("project");

  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [selectedProject, setSelectedProject] = useState<ProjectRecord | null>(null);
  const [analysis, setAnalysis] = useState<AdvisorAnalyzeResponse | null>(null);
  const [loadingProjects, setLoadingProjects] = useState(true);
  const [loadingAnalysis, setLoadingAnalysis] = useState(false);

  // Interactive What-If state
  const [multiplier, setMultiplier] = useState<number>(1.0);
  const [budgetOverride, setBudgetOverride] = useState<string>("");
  const [selectedTier, setSelectedTier] = useState<string>("Balanced");
  const [uploadingMetrics, setUploadingMetrics] = useState(false);
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);
  const [activeMode, setActiveMode] = useState<"advisor" | "sandbox" | "autopilot" | "export">("advisor");

  const runAnalysis = useCallback(async (projectId: string, mult: number, budgetVal: string) => {
    setLoadingAnalysis(true);
    try {
      const budgetNum = Number(budgetVal);
      if (mult === 1.0 && (!budgetVal || Number.isNaN(budgetNum) || budgetNum <= 0)) {
        const resp = await fetch(`/api/v1/advisor/projects/${projectId}/analyze`);
        if (resp.ok) {
          setAnalysis(await resp.json());
        }
      } else {
        const resp = await fetch(`/api/v1/advisor/projects/${projectId}/what-if`, {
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
  }, []);

  const loadProjects = useCallback(async () => {
    setLoadingProjects(true);
    try {
      const resp = await fetch("/api/v1/projects");
      const list: ProjectRecord[] = resp.ok ? await resp.json() : [];
      setProjects(list);

      if (list.length > 0) {
        const target =
          (initialProjectId && list.find((p) => p.id === initialProjectId)) || list[0];
        setSelectedProject(target);
        setBudgetOverride(String(target.sla?.monthly_budget_usd || 100));
        await runAnalysis(target.id, 1.0, "");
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
    await runAnalysis(proj.id, 1.0, "");
  };

  const handleMultiplierChange = async (newMult: number) => {
    setMultiplier(newMult);
    if (selectedProject) {
      await runAnalysis(selectedProject.id, newMult, budgetOverride);
    }
  };

  const handleBudgetApply = async () => {
    if (selectedProject) {
      await runAnalysis(selectedProject.id, multiplier, budgetOverride);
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
      const resp = await fetch(`/api/v1/advisor/projects/${selectedProject.id}/upload-metrics`, {
        method: "POST",
        body: formData,
      });
      if (!resp.ok) {
        throw new Error(await resp.text());
      }
      const result = await resp.json();
      setAnalysis(result.analysis);
      setMultiplier(1.0);
      setUploadNotice(
        `Loaded ${result.rows_parsed} rows (${file.name}) • Avg CPU ${result.avg_cpu_utilization}% • Peak ${result.peak_rps} RPS`
      );
    } catch (err) {
      setUploadNotice(err instanceof Error ? `Upload error: ${err.message}` : "Failed to parse metrics.");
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

  return (
    <div className="min-h-screen flex flex-col bg-surface text-on-surface">
      <AppShellHeader activeMode={activeMode} onModeChange={setActiveMode} />

      <main className="flex-1 max-w-7xl w-full mx-auto px-page-margin py-gutter-lg grid grid-cols-1 lg:grid-cols-12 gap-gutter-lg items-start">
        {/* Left Rail: Services, Journey & Guardrails */}
        <aside className="lg:col-span-3 flex flex-col gap-gutter-md">
          <section className="bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-md flex flex-col gap-gutter-sm">
            <div className="flex items-center justify-between">
              <h2 className="font-body text-title-md text-on-surface">Project Services</h2>
              <span className="font-mono text-mono-sm text-outline">
                {projects.length} active
              </span>
            </div>

            <div className="flex flex-col gap-gutter-xs">
              {loadingProjects && (
                <p className="font-body text-body-sm text-on-surface-variant py-2">
                  Loading projects from Neon DB...
                </p>
              )}

              {!loadingProjects && projects.length === 0 && (
                <div className="bg-surface-container-low border border-outline-variant rounded p-gutter-sm flex flex-col gap-gutter-xs">
                  <p className="font-body text-body-sm text-on-surface-variant">
                    No services registered yet.
                  </p>
                  <Link
                    href="/import"
                    className="font-body text-label-md text-primary hover:underline"
                  >
                    + Import your first project
                  </Link>
                </div>
              )}

              {projects.map((p) => {
                const isSelected = selectedProject?.id === p.id;
                const fw = p.context_data?.detected_frameworks?.[0] || p.source_type;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => handleSelectProject(p)}
                    className={`text-left bg-surface-container-lowest rounded p-gutter-sm flex flex-col gap-gutter-xs hover:bg-surface-container-low transition-colors duration-state-change ${
                      isSelected
                        ? "border-2 border-primary"
                        : "border border-outline-variant"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-gutter-xs">
                      <span className="font-body text-title-md text-on-surface truncate">
                        {p.name}
                      </span>
                      {isSelected && (
                        <span
                          role="status"
                          aria-label="Selected service"
                          className="inline-block w-2 h-2 rounded-full bg-primary shrink-0"
                        />
                      )}
                    </div>
                    <p className="font-body text-body-sm text-on-surface-variant truncate">
                      {fw} • {p.workload?.replicas || 2} pods
                    </p>
                    <p className="font-mono text-mono-sm text-secondary tabular-nums">
                      Budget ${p.sla?.monthly_budget_usd || 100}/mo
                    </p>
                  </button>
                );
              })}
            </div>
          </section>

          {/* 6-Step Orchestration Journey */}
          <section className="bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-md flex flex-col gap-gutter-sm">
            <h2 className="font-body text-title-md text-on-surface">Orchestration Pipeline</h2>
            <ol className="flex flex-col gap-gutter-sm">
              <li className="flex items-center gap-gutter-sm">
                <span className="material-symbols-outlined text-title-md text-success">
                  check_circle
                </span>
                <span className="font-body text-body-md text-on-surface-variant">
                  1. Project &amp; Codebase Intake
                </span>
              </li>
              <li className="flex items-center gap-gutter-sm">
                <span className="material-symbols-outlined text-title-md text-success">
                  check_circle
                </span>
                <span className="font-body text-body-md text-on-surface-variant">
                  2. Analyze &amp; Forecast
                </span>
              </li>
              <li className="flex items-center gap-gutter-sm">
                <span className="material-symbols-outlined text-title-md text-primary">
                  radio_button_checked
                </span>
                <span className="font-body text-label-lg text-primary">
                  3. Multi-Plan &amp; What-If
                </span>
              </li>
              <li className="flex items-center gap-gutter-sm">
                <span className="material-symbols-outlined text-title-md text-outline">
                  radio_button_unchecked
                </span>
                <span className="font-body text-body-md text-outline">
                  4. Config / YAML Generator
                </span>
              </li>
              <li className="flex items-center gap-gutter-sm">
                <span className="material-symbols-outlined text-title-md text-outline">
                  radio_button_unchecked
                </span>
                <span className="font-body text-body-md text-outline">
                  5. Sandbox Load Test
                </span>
              </li>
              <li className="flex items-center gap-gutter-sm">
                <span className="material-symbols-outlined text-title-md text-outline">
                  radio_button_unchecked
                </span>
                <span className="font-body text-body-md text-outline">
                  6. Validate &amp; Rollback
                </span>
              </li>
            </ol>
          </section>

          {/* Safety Guardrails */}
          <section className="bg-surface-container-low border border-outline-variant rounded-md p-gutter-md flex flex-col gap-gutter-sm">
            <div className="flex items-center gap-gutter-xs">
              <span className="material-symbols-outlined text-title-md text-secondary">shield</span>
              <h2 className="font-body text-title-md text-on-surface">Safety &amp; Policy Gate</h2>
            </div>
            <div className="flex flex-col gap-gutter-xs">
              <div className="flex items-center justify-between">
                <span className="font-body text-body-sm text-on-surface-variant">Max Replicas</span>
                <span className="font-mono text-mono-sm text-on-surface tabular-nums">12 pods</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="font-body text-body-sm text-on-surface-variant">SLA Ceiling</span>
                <span className="font-mono text-mono-sm text-on-surface tabular-nums">
                  p95 &lt; {selectedProject?.sla?.max_p95_latency_ms || 250}ms
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="font-body text-body-sm text-on-surface-variant">LLM Execution</span>
                <span className="font-mono text-mono-sm text-secondary">Read-only</span>
              </div>
            </div>
          </section>
        </aside>

        {/* Center 6 Cols: Service Header, Forecast + What-If, Multi-Plan Matrix */}
        <section className="lg:col-span-6 flex flex-col gap-gutter-lg">
          {activeMode !== "advisor" && (
            <div className="bg-warning-container text-on-warning-container border border-outline-variant rounded-md p-gutter-md flex items-center justify-between gap-gutter-md">
              <div className="flex items-center gap-gutter-sm">
                <span className="material-symbols-outlined text-title-lg">construction</span>
                <div>
                  <p className="font-body text-title-md">
                    {activeMode === "export"
                      ? "Config & YAML Export is scheduled for the next step."
                      : "Kubernetes Sandbox & Autopilot come in Step 3."}
                  </p>
                  <p className="font-body text-body-sm">
                    Right now we are testing the Stack-Aware Multi-Plan Advisor, What-If Simulator,
                    and Metric Upload.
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
                Import a service to run AI Cloud Advisor
              </h1>
              <p className="font-body text-body-md text-on-surface-variant max-w-md">
                Register any GitHub repo, zip archive, or workload history CSV/JSON to inspect
                Economy, Balanced, and Performance cloud plans.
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
              {/* Service Header & Key Telemetry */}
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
                              ? `Over-provisioned ${Math.round(analysis.over_provisioned_pct)}%`
                              : "Balanced Utilization"}
                          </span>
                        </span>
                      )}
                    </div>
                    <p className="font-mono text-mono-sm text-on-surface-variant mt-gutter-xs">
                      {selectedProject?.project_url ||
                        selectedProject?.docker_image ||
                        selectedProject?.archive_filename ||
                        "Uploaded workspace"}{" "}
                      • ns: {selectedProject?.namespace || "default"}
                    </p>
                  </div>
                </div>

                {/* Stack Tags */}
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

                {/* 3-Metric Summary Grid */}
                <div className="grid grid-cols-3 gap-gutter-md pt-gutter-sm border-t border-outline-variant">
                  <div>
                    <span className="font-body text-label-md text-on-surface-variant block">
                      Baseline Spend
                    </span>
                    <span className="font-headline text-headline-md text-on-surface font-mono tabular-nums">
                      ${analysis ? analysis.baseline_monthly_cost_usd.toFixed(0) : "--"}/mo
                    </span>
                  </div>
                  <div>
                    <span className="font-body text-label-md text-on-surface-variant block">
                      Predicted Peak
                    </span>
                    <span className="font-headline text-headline-md text-on-surface font-mono tabular-nums">
                      {analysis ? `${analysis.predicted_peak_rps} RPS` : "--"}
                    </span>
                  </div>
                  <div>
                    <span className="font-body text-label-md text-on-surface-variant block">
                      SLA Target
                    </span>
                    <span className="font-headline text-headline-md text-secondary font-mono tabular-nums">
                      p95 &lt; {analysis ? `${analysis.sla_target_ms}ms` : "--"}
                    </span>
                  </div>
                </div>
              </div>

              {/* Workload Forecast & Interactive What-If Simulation + Optional Metric Upload */}
              <article className="bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-md flex flex-col gap-gutter-md">
                <header className="flex flex-wrap items-center justify-between gap-gutter-sm">
                  <div>
                    <h2 className="font-headline text-title-lg text-on-surface">
                      Workload Forecast &amp; What-If Simulation
                    </h2>
                    <p className="font-body text-body-sm text-on-surface-variant">
                      {analysis?.metrics_source === "uploaded-metrics"
                        ? `scikit-learn trend fit from uploaded CSV/JSON (${analysis.forecast_confidence}% confidence)`
                        : `Stack-inferred 24h demand curve (${analysis?.forecast_confidence || 86}% confidence)`}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-gutter-xs">
                    {/* Optional CSV/JSON Metric Upload Button */}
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

                    {/* Multiplier Pills */}
                    <div
                      className="inline-flex items-center gap-gutter-xs p-gutter-xs rounded bg-surface-container-low border border-outline-variant"
                      role="group"
                      aria-label="What-If traffic multiplier"
                    >
                      {[1.0, 1.5, 2.0, 3.0, 5.0].map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => handleMultiplierChange(m)}
                          className={`px-gutter-sm py-gutter-xs rounded-sm font-mono text-mono-sm transition-colors duration-state-change ${
                            multiplier === m
                              ? "bg-surface-container-lowest text-primary border border-outline-variant font-semibold"
                              : "text-on-surface-variant hover:text-on-surface"
                          }`}
                        >
                          {m.toFixed(1)}x
                        </button>
                      ))}
                    </div>
                  </div>
                </header>

                {/* Custom What-If Slider + Budget Override */}
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-gutter-md items-center bg-surface-container-low border border-outline-variant rounded p-gutter-sm">
                  <div className="sm:col-span-7 flex flex-col gap-gutter-xs">
                    <div className="flex items-center justify-between">
                      <label htmlFor="traffic-slider" className="font-body text-label-md text-on-surface">
                        Traffic Surge Multiplier
                      </label>
                      <span className="font-mono text-mono-sm text-primary font-semibold">
                        {multiplier.toFixed(1)}x load
                      </span>
                    </div>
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
                  </div>

                  <div className="sm:col-span-5 flex items-end gap-gutter-xs">
                    <div className="flex-1">
                      <label htmlFor="budget-override" className="font-body text-label-sm text-on-surface-variant block mb-0.5">
                        Budget Cap ($/mo)
                      </label>
                      <input
                        id="budget-override"
                        type="number"
                        min={10}
                        step={10}
                        value={budgetOverride}
                        onChange={(e) => setBudgetOverride(e.target.value)}
                        className="w-full rounded-sm border border-outline-variant bg-surface-container-lowest px-gutter-sm py-1 font-mono text-mono-sm text-on-surface focus:border-primary focus:outline-none"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={handleBudgetApply}
                      className="px-gutter-sm py-1.5 rounded-sm bg-secondary text-on-secondary hover:bg-tertiary font-body text-label-md transition-colors"
                    >
                      Simulate
                    </button>
                  </div>
                </div>

                {uploadNotice && (
                  <div className="px-gutter-sm py-gutter-xs rounded bg-secondary-container text-on-secondary-container font-mono text-mono-sm">
                    {uploadNotice}
                  </div>
                )}

                <ForecastChart
                  series={analysis?.forecast_series || []}
                  multiplier={multiplier}
                  metricsSource={analysis?.metrics_source || "stack-inferred"}
                  slaCeilingRps={(selectedProject?.workload?.requests_per_second || 180) * 2.5}
                />
              </article>

              {/* Multi-Plan Optimization Candidates (3 Equal-Height Cards) */}
              <div className="flex flex-col gap-gutter-sm">
                <div className="flex items-center justify-between">
                  <h2 className="font-headline text-title-lg text-on-surface">
                    Multi-Plan Optimization Candidates
                  </h2>
                  <span className="font-body text-body-sm text-on-surface-variant">
                    {loadingAnalysis ? "Recalculating..." : "Ranked by cost, SLA & headroom"}
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-gutter-md items-stretch">
                  {(analysis?.plans || []).map((plan) => {
                    const isBalanced = plan.tier === "Balanced";
                    const isPicked = selectedTier === plan.tier;
                    const deltaLabel =
                      plan.savings_pct <= 0
                        ? `${plan.savings_pct}% vs baseline`
                        : `+${plan.savings_pct}% vs baseline`;

                    return (
                      <article
                        key={plan.tier}
                        className={`h-full bg-surface-container-lowest rounded p-gutter-md flex flex-col justify-between gap-gutter-md transition-colors ${
                          isBalanced
                            ? "border-2 border-secondary"
                            : isPicked
                            ? "border-2 border-primary"
                            : "border border-outline-variant"
                        }`}
                      >
                        <div className="flex flex-col gap-gutter-sm">
                          <header className="flex items-center justify-between gap-gutter-xs">
                            <span
                              className={`inline-flex items-center gap-gutter-xs px-gutter-sm py-gutter-xs rounded-full font-body text-label-sm ${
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

                          <h3 className="font-headline text-title-lg text-on-surface">{plan.tier}</h3>

                          <div>
                            <span className="font-headline text-headline-lg text-on-surface font-mono tabular-nums">
                              ${plan.estimated_monthly_cost_usd.toFixed(0)}/mo
                            </span>
                            <span
                              className={`font-mono text-mono-sm block ${
                                plan.savings_pct <= 0 ? "text-secondary" : "text-on-surface-variant"
                              }`}
                            >
                              {deltaLabel}
                            </span>
                          </div>

                          <ul className="flex flex-col gap-gutter-xs pt-gutter-xs border-t border-outline-variant font-mono text-mono-sm text-on-surface-variant">
                            <li>
                              {plan.min_replicas}–{plan.max_replicas} replicas
                            </li>
                            <li>
                              {(plan.cpu_millicores / 1000).toFixed(2)} vCPU •{" "}
                              {(plan.memory_mb / 1024).toFixed(1)} GiB
                            </li>
                            <li>Est. p95: {plan.estimated_p95_latency_ms}ms</li>
                            <li className="text-[11px] text-secondary truncate" title={plan.cloud_sku}>
                              {plan.cloud_sku}
                            </li>
                          </ul>
                        </div>

                        <footer className="pt-gutter-sm border-t border-outline-variant">
                          <button
                            type="button"
                            onClick={() => setSelectedTier(plan.tier)}
                            className={`w-full inline-flex items-center justify-center px-gutter-md py-gutter-sm rounded-sm transition-colors duration-state-change ${
                              isPicked
                                ? "bg-primary text-on-primary hover:bg-primary-container"
                                : "bg-surface-container-lowest text-on-surface border border-outline-variant hover:bg-surface-container-low"
                            }`}
                          >
                            <span className="font-body text-label-lg">
                              {isPicked ? "Selected Plan" : `Select ${plan.tier}`}
                            </span>
                          </button>
                        </footer>
                      </article>
                    );
                  })}
                </div>
              </div>

              {/* Advisor Findings */}
              {analysis && analysis.findings.length > 0 && (
                <section className="bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-md flex flex-col gap-gutter-xs">
                  <h2 className="font-headline text-title-md text-on-surface">
                    Advisor Findings &amp; Sizing Notes
                  </h2>
                  <ul className="list-disc list-inside space-y-1 font-body text-body-sm text-on-surface-variant">
                    {analysis.findings.map((f, idx) => (
                      <li key={idx}>{f}</li>
                    ))}
                  </ul>
                </section>
              )}
            </>
          )}
        </section>

        {/* Right Docked Panel: AI Copilot */}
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
