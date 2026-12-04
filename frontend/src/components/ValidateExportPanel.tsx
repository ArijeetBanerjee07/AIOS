"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { InfoTooltip } from "@/components/InfoTooltip";
import { apiUrl } from "@/lib/api";
import type { ExportFileItem, ExportReportResponse, ProjectRecord } from "@/lib/types";

interface ValidateExportPanelProps {
  project: ProjectRecord;
  onGoSandbox: () => void;
  onGoFinOps: () => void;
  onAskCopilot: (promptText: string) => void;
}

type CategoryFilter = "all" | "k8s" | "helm" | "ci" | "docker" | "docs";

export function ValidateExportPanel({
  project,
  onGoSandbox,
  onGoFinOps,
  onAskCopilot,
}: ValidateExportPanelProps) {
  const [report, setReport] = useState<ExportReportResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [validating, setValidating] = useState(false);
  const [savingGreenops, setSavingGreenops] = useState(false);
  const [category, setCategory] = useState<CategoryFilter>("all");
  const [selectedPath, setSelectedPath] = useState<string>("");
  const [copiedFile, setCopiedFile] = useState(false);

  const handleToggleGreenops = async (enabled: boolean, regionCode?: string) => {
    setSavingGreenops(true);
    try {
      const resp = await fetch(apiUrl(`/api/v1/export/projects/${project.id}/greenops`), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          enabled,
          region_code: regionCode || report?.greenops.selected_region || "",
        }),
      });
      if (resp.ok) {
        const updated: ExportReportResponse = await resp.json();
        setReport(updated);
      }
    } finally {
      setSavingGreenops(false);
    }
  };

  const runValidation = useCallback(
    async (explicitTrigger = false) => {
      if (explicitTrigger) setValidating(true);
      else setLoading(true);
      try {
        const endpoint = explicitTrigger
          ? `/api/v1/export/projects/${project.id}/validate`
          : `/api/v1/export/projects/${project.id}/report`;
        const resp = await fetch(apiUrl(endpoint), {
          method: explicitTrigger ? "POST" : "GET",
        });
        if (resp.ok) {
          const data: ExportReportResponse = await resp.json();
          setReport(data);
          if (data.export_files.length > 0) {
            setSelectedPath((prev) =>
              data.export_files.some((f) => f.path === prev)
                ? prev
                : data.export_files[0].path
            );
          }
        }
      } finally {
        setLoading(false);
        setValidating(false);
      }
    },
    [project.id]
  );

  useEffect(() => {
    void runValidation(false);
  }, [runValidation]);

  const filteredFiles: ExportFileItem[] = useMemo(() => {
    if (!report) return [];
    if (category === "all") return report.export_files;
    return report.export_files.filter((f) => f.category === category);
  }, [report, category]);

  useEffect(() => {
    if (filteredFiles.length > 0 && !filteredFiles.some((f) => f.path === selectedPath)) {
      setSelectedPath(filteredFiles[0].path);
    }
  }, [filteredFiles, selectedPath]);

  const activeFile = useMemo(
    () => filteredFiles.find((f) => f.path === selectedPath) || filteredFiles[0] || null,
    [filteredFiles, selectedPath]
  );

  const handleCopy = async () => {
    if (!activeFile) return;
    await navigator.clipboard.writeText(activeFile.content);
    setCopiedFile(true);
    window.setTimeout(() => setCopiedFile(false), 1800);
  };

  const handlePrintCertificate = () => {
    window.open(apiUrl(`/api/v1/export/projects/${project.id}/audit-report.html`), "_blank");
  };

  const handleDraftPrSummary = () => {
    if (!report) return;
    const warnings = [...report.gate_checks, ...report.dockerfile_checks]
      .filter((c) => c.status !== "pass")
      .map((c) => `${c.title}: ${c.summary}`)
      .join(" | ");
    onAskCopilot(
      `Write a concise, clean GitHub Pull Request / Team Release Sign-Off note for "${report.project_name}":\n` +
        `- Active Plan: ${report.plan_tier} on ${report.cloud_provider.toUpperCase()}\n` +
        `- Overall Release Gate: ${report.overall_status.toUpperCase()} (${report.pass_count} passed, ${report.warning_count} warnings, ${report.fail_count} failed)\n` +
        `- Kubernetes Dry-Run: ${report.k8s_dry_run.mode} (${report.k8s_dry_run.passed ? "PASSED" : "FAILED"})\n` +
        `- FinOps Score: ${report.readiness_score}/100\n` +
        `- Warnings/Exceptions: ${warnings || "None"}\n` +
        `Include cost benefit, Sandbox verification status, and clear deployment steps.`
    );
  };

  if (loading && !report) {
    return (
      <div className="bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-lg text-center font-body text-body-md text-on-surface-variant">
        Running Live Kubernetes Dry-Run, Dockerfile Safety Scan &amp; Packaging Release Kit...
      </div>
    );
  }

  if (!report) {
    return null;
  }

  const badgeStyle =
    report.overall_status === "ready"
      ? "bg-emerald-100 text-emerald-800 border border-emerald-200"
      : report.overall_status === "warnings"
      ? "bg-amber-100 text-amber-800 border border-amber-200"
      : "bg-red-100 text-red-800 border border-red-200";

  const badgeLabel =
    report.overall_status === "ready"
      ? "READY TO SHIP"
      : report.overall_status === "warnings"
      ? "READY WITH WARNINGS"
      : "ACTION NEEDED";

  return (
    <div className="flex flex-col gap-gutter-md">
      {/* 1. Release Gate Header Strip */}
      <div className="bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-md flex flex-wrap items-center justify-between gap-gutter-sm">
        <div className="flex items-center gap-gutter-sm">
          <span className="material-symbols-outlined text-title-lg text-secondary">verified</span>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-headline text-title-lg text-on-surface">
                Validate &amp; Export — {report.project_name}
              </h1>
              <span className={`px-2.5 py-0.5 rounded-full font-mono text-[11px] font-semibold ${badgeStyle}`}>
                {badgeLabel}
              </span>
            </div>
            <p className="font-mono text-[12px] text-on-surface-variant">
              Plan: <strong className="text-on-surface">{report.plan_tier}</strong> (
              {report.cloud_provider.toUpperCase()}) • Checked {report.validated_at}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void runValidation(true)}
            disabled={validating}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-sm border border-outline-variant bg-surface-container-low text-on-surface hover:bg-surface-container-high font-body text-label-md disabled:opacity-50"
          >
            <span className="material-symbols-outlined text-[16px]">refresh</span>
            <span>{validating ? "Validating..." : "Re-Run Validation"}</span>
          </button>
          <button
            type="button"
            onClick={handlePrintCertificate}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-sm border border-outline-variant bg-surface-container-low text-on-surface hover:bg-surface-container-high font-body text-label-md"
          >
            <span className="material-symbols-outlined text-[16px]">print</span>
            <span>Print / PDF Certificate</span>
          </button>
          <a
            href={apiUrl(`/api/v1/export/projects/${project.id}/bundle.zip`)}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-sm bg-secondary text-white hover:opacity-90 font-body text-label-md"
          >
            <span className="material-symbols-outlined text-[16px]">download</span>
            <span>Download Full Release Kit (.zip)</span>
          </a>
        </div>
      </div>

      {/* 2. Summary Score Cards */}
      <section className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="bg-surface-container-lowest border border-outline-variant rounded-md p-3">
          <span className="font-body text-[11px] text-on-surface-variant block">
            Checks Passed
          </span>
          <strong className="font-mono text-title-lg text-emerald-700 block mt-0.5">
            {report.pass_count}
          </strong>
          <span className="font-mono text-[10px] text-on-surface-variant">
            {report.warning_count} warnings • {report.fail_count} failed
          </span>
        </div>

        <div className="bg-surface-container-lowest border border-outline-variant rounded-md p-3">
          <span className="font-body text-[11px] text-on-surface-variant block">
            Kubernetes Dry-Run
          </span>
          <strong
            className={`font-mono text-title-lg block mt-0.5 ${
              report.k8s_dry_run.passed ? "text-secondary" : "text-error"
            }`}
          >
            {report.k8s_dry_run.passed ? "ACCEPTED" : "FAILED"}
          </strong>
          <span className="font-mono text-[10px] text-on-surface-variant">
            {report.k8s_dry_run.mode}
          </span>
        </div>

        <div className="bg-surface-container-lowest border border-outline-variant rounded-md p-3">
          <span className="font-body text-[11px] text-on-surface-variant block">
            Security &amp; Cost Score
          </span>
          <strong className="font-mono text-title-lg text-on-surface block mt-0.5">
            {report.readiness_score}/100
          </strong>
          <span className="font-mono text-[10px] text-on-surface-variant">
            From FinOps checks
          </span>
        </div>

        <div className="bg-surface-container-lowest border border-outline-variant rounded-md p-3">
          <span className="font-body text-[11px] text-on-surface-variant block">
            Packaged Files Ready
          </span>
          <strong className="font-mono text-title-lg text-on-surface block mt-0.5">
            {report.export_files.length + 1} files
          </strong>
          <span className="font-mono text-[10px] text-on-surface-variant">
            K8s + Helm + CI + Report
          </span>
        </div>
      </section>

      {/* 2.5 GreenOps Carbon & Clean-Region Export Switcher */}
      <section className="bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-md flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <span className="material-symbols-outlined text-title-md text-emerald-700">eco</span>
            <h2 className="font-headline text-title-md text-on-surface">
              GreenOps Carbon &amp; Region Switcher
            </h2>
            <InfoTooltip
              title="Why Low-Carbon Region Switching Matters"
              align="left"
              description="Running the exact same app and cloud budget in a clean-energy region (hydro/nuclear/wind like eu-north-1 or ca-central-1 instead of coal/gas-heavy default regions) cuts cloud CO2 emissions by 70–95%. Turning this ON bakes the selected region directly into deployment.yaml, helm values.yaml, and DEPLOY_GUIDE.md."
            />
          </div>

          <div className="flex items-center gap-3">
            <label className="inline-flex items-center gap-1.5 cursor-pointer font-mono text-xs">
              <input
                type="radio"
                name={`greenops-mode-${project.id}`}
                checked={!report.greenops.enabled}
                disabled={savingGreenops}
                onChange={() => void handleToggleGreenops(false)}
                className="accent-secondary"
              />
              <span className="text-on-surface-variant">Standard Region</span>
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer font-mono text-xs font-semibold">
              <input
                type="radio"
                name={`greenops-mode-${project.id}`}
                checked={report.greenops.enabled}
                disabled={savingGreenops}
                onChange={() => void handleToggleGreenops(true)}
                className="accent-emerald-700"
              />
              <span className="text-emerald-800">Turn ON GreenOps Build</span>
            </label>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-center rounded bg-surface-container-low/50 border border-outline-variant p-3 text-xs">
          <div>
            <span className="font-mono text-[10px] uppercase text-on-surface-variant block">
              Target Cloud Region for Export ZIP
            </span>
            <select
              aria-label="GreenOps target region"
              value={report.greenops.selected_region}
              disabled={!report.greenops.enabled || savingGreenops}
              onChange={(e) => void handleToggleGreenops(true, e.target.value)}
              className="mt-1 w-full rounded-sm border border-outline-variant bg-surface-container-lowest px-2.5 py-1.5 font-mono text-xs text-on-surface disabled:opacity-60"
            >
              {report.greenops.available_regions.map((r) => (
                <option key={r.region_code} value={r.region_code}>
                  {r.region_code} — {r.carbon_gco2_per_kwh} gCO2/kWh ({r.energy_source})
                </option>
              ))}
            </select>
          </div>

          <div className="font-mono">
            <span className="text-[10px] uppercase text-on-surface-variant block">
              Estimated Carbon Footprint
            </span>
            <strong className="text-sm text-on-surface block mt-0.5">
              {report.greenops.monthly_co2_kg_selected} kg CO2/mo
            </strong>
            <span className="text-[10px] text-on-surface-variant">
              Baseline ({report.greenops.baseline_region}): {report.greenops.monthly_co2_kg_baseline} kg/mo • ~
              {report.greenops.monthly_kwh_est} kWh/mo
            </span>
          </div>

          <div className="font-mono">
            <span className="text-[10px] uppercase text-on-surface-variant block">
              Export Package Impact
            </span>
            {report.greenops.enabled ? (
              <>
                <strong className="text-sm text-emerald-700 block mt-0.5">
                  -{report.greenops.co2_reduction_pct}% CO2 ({report.greenops.annual_co2_saved_kg} kg/yr saved)
                </strong>
                <span className="text-[10px] text-emerald-800 block">
                  Baked into k8s/, helm/ &amp; DEPLOY_GUIDE.md ✓
                </span>
              </>
            ) : (
              <span className="text-[11px] text-on-surface-variant block mt-0.5">
                Turn ON to switch export files &amp; cluster commands to a clean-energy grid.
              </span>
            )}
          </div>
        </div>
      </section>

      {/* 3. Cross-Stage Release Gate & Drift Detection */}
      <section className="bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-md flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <span className="material-symbols-outlined text-title-md text-primary">
              fact_check
            </span>
            <h2 className="font-headline text-title-md text-on-surface">
              Cross-Stage Release Gate &amp; Drift Check
            </h2>
            <InfoTooltip
              title="Prevents Stale Tests & Missed Fixes"
              align="left"
              description="Verifies that your active plan fits budget, passed Kubernetes Sandbox without OOMs, hasn't drifted since your last load test, and carries your FinOps safety protections."
            />
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onGoSandbox}
              className="px-2.5 py-1 rounded-sm border border-outline-variant bg-surface-container-low font-mono text-[11px] text-on-surface hover:bg-surface-container-high"
            >
              ← Sandbox
            </button>
            <button
              type="button"
              onClick={onGoFinOps}
              className="px-2.5 py-1 rounded-sm border border-outline-variant bg-surface-container-low font-mono text-[11px] text-on-surface hover:bg-surface-container-high"
            >
              ← FinOps
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
          {report.gate_checks.map((c) => {
            const cardTone =
              c.status === "pass"
                ? "border-emerald-200 bg-emerald-50/40"
                : c.status === "warning"
                ? "border-amber-200 bg-amber-50/50"
                : "border-red-200 bg-red-50/50";
            const pillTone =
              c.status === "pass"
                ? "bg-emerald-700 text-white"
                : c.status === "warning"
                ? "bg-amber-600 text-white"
                : "bg-red-700 text-white";

            return (
              <div key={c.id} className={`rounded border p-3 flex flex-col justify-between gap-2 text-xs ${cardTone}`}>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <strong className="font-body text-on-surface block">{c.title}</strong>
                    <span className="font-mono text-[11px] text-on-surface font-medium block mt-0.5">
                      {c.summary}
                    </span>
                    <span className="font-body text-[11px] text-on-surface-variant block mt-0.5">
                      {c.detail}
                    </span>
                  </div>
                  <span className={`px-2 py-0.5 rounded-full font-mono text-[10px] font-semibold shrink-0 uppercase ${pillTone}`}>
                    {c.status}
                  </span>
                </div>
                {c.ai_fix_prompt && (
                  <div className="pt-1 border-t border-outline-variant/40 flex justify-end">
                    <button
                      type="button"
                      onClick={() => onAskCopilot(c.ai_fix_prompt!)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-sm bg-primary text-on-primary hover:bg-primary-container font-mono text-[10px]"
                    >
                      <span className="material-symbols-outlined text-[13px]">smart_toy</span>
                      <span>Ask AI Copilot to Fix</span>
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* 4. Live Kubernetes API Schema Check (kubectl --dry-run) */}
      <section className="bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-md flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <span className="material-symbols-outlined text-title-md text-secondary">terminal</span>
            <h2 className="font-headline text-title-md text-on-surface">
              Live Kubernetes API Schema Check
            </h2>
            <InfoTooltip
              title="Real kubectl Dry-Run Validation"
              align="left"
              description="Submits every compiled Kubernetes YAML file to kubectl in dry-run mode (without creating live pods) to prove Kubernetes accepts every field cleanly."
            />
          </div>
          <span
            className={`px-2.5 py-0.5 rounded-full font-mono text-[11px] font-semibold ${
              report.k8s_dry_run.passed
                ? "bg-emerald-100 text-emerald-800"
                : "bg-red-100 text-red-800"
            }`}
          >
            {report.k8s_dry_run.cluster_reachable ? "Cluster Connected" : "Local Schema Mode"} •{" "}
            {report.k8s_dry_run.mode}
          </span>
        </div>

        <div className="overflow-x-auto rounded border border-outline-variant">
          <table className="w-full text-left border-collapse font-mono text-[11px]">
            <thead>
              <tr className="border-b border-outline-variant bg-surface-container-low text-on-surface-variant">
                <th className="py-2 px-3">Manifest File</th>
                <th className="py-2 px-3">Kubernetes Kind</th>
                <th className="py-2 px-3">Resource Name</th>
                <th className="py-2 px-3">Result</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-outline-variant/60">
              {report.k8s_dry_run.manifests.map((m, idx) => (
                <tr key={`${m.filename}-${idx}`}>
                  <td className="py-2 px-3 font-semibold text-on-surface">{m.filename}</td>
                  <td className="py-2 px-3 text-on-surface-variant">{m.kind}</td>
                  <td className="py-2 px-3 text-on-surface">{m.resource_name}</td>
                  <td className="py-2 px-3">
                    <span
                      className={`font-semibold ${
                        m.status === "valid"
                          ? "text-emerald-700"
                          : m.status === "warning"
                          ? "text-amber-700"
                          : "text-red-700"
                      }`}
                    >
                      {m.message}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="rounded border border-outline-variant bg-surface-container-low p-3 font-mono text-[11px]">
          <div className="text-on-surface-variant mb-1">$ {report.k8s_dry_run.command}</div>
          <pre className="text-on-surface whitespace-pre-wrap overflow-x-auto leading-relaxed">
            {report.k8s_dry_run.raw_output}
          </pre>
        </div>

        {!report.k8s_dry_run.passed && (
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() =>
                onAskCopilot(
                  `My Kubernetes dry-run failed with command "${report.k8s_dry_run.command}" and output:\n${report.k8s_dry_run.raw_output}\nExplain what is invalid and how to fix it.`
                )
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-sm bg-primary text-on-primary font-body text-label-md"
            >
              <span className="material-symbols-outlined text-[16px]">smart_toy</span>
              <span>Ask AI Copilot to Fix YAML Error</span>
            </button>
          </div>
        )}
      </section>

      {/* 5. Dockerfile & Secret Safety Scan */}
      <section className="bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-md flex flex-col gap-3">
        <div className="flex items-center gap-1.5">
          <span className="material-symbols-outlined text-title-md text-primary">shield</span>
          <h2 className="font-headline text-title-md text-on-surface">
            Dockerfile &amp; Secret Leak Scan
          </h2>
          <InfoTooltip
            title="Container Build Hygiene"
            align="left"
            description="Inspects your Dockerfile and project files to catch missing .dockerignore secret protection, floating :latest tags, root execution, or port mismatches."
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {report.dockerfile_checks.map((c) => (
            <div
              key={c.id}
              className={`rounded border p-3 flex flex-col justify-between gap-2 text-xs ${
                c.status === "pass"
                  ? "border-emerald-200 bg-emerald-50/40"
                  : "border-amber-200 bg-amber-50/50"
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <strong className="font-body text-on-surface block">{c.title}</strong>
                  <span className="font-mono text-[11px] text-on-surface block mt-0.5">
                    {c.summary}
                  </span>
                  <span className="font-body text-[11px] text-on-surface-variant block mt-0.5">
                    {c.detail}
                  </span>
                </div>
                <span
                  className={`px-2 py-0.5 rounded-full font-mono text-[10px] font-semibold uppercase shrink-0 ${
                    c.status === "pass" ? "bg-emerald-700 text-white" : "bg-amber-600 text-white"
                  }`}
                >
                  {c.status}
                </span>
              </div>
              {c.ai_fix_prompt && (
                <div className="pt-1 border-t border-outline-variant/40 flex justify-end">
                  <button
                    type="button"
                    onClick={() => onAskCopilot(c.ai_fix_prompt!)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-sm bg-primary text-on-primary font-mono text-[10px]"
                  >
                    <span className="material-symbols-outlined text-[13px]">smart_toy</span>
                    <span>Ask AI to Fix</span>
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      </section>

      {/* 6. Complete Multi-Format Release Kit Explorer */}
      <section className="bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-md flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <span className="material-symbols-outlined text-title-md text-secondary">
              inventory_2
            </span>
            <h2 className="font-headline text-title-md text-on-surface">
              Production Export Package (Kubernetes, Helm, GitHub CI &amp; Runbook)
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleDraftPrSummary}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-sm border border-outline-variant bg-surface-container-low text-on-surface hover:bg-surface-container-high font-body text-label-md"
            >
              <span className="material-symbols-outlined text-[15px]">description</span>
              <span>Draft AI PR Sign-Off</span>
            </button>
            <a
              href={apiUrl(`/api/v1/export/projects/${project.id}/bundle.zip`)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-sm bg-secondary text-white hover:opacity-90 font-body text-label-md"
            >
              <span className="material-symbols-outlined text-[15px]">download</span>
              <span>Download ZIP</span>
            </a>
          </div>
        </div>

        {/* Category Filter Tabs */}
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: "all", label: "All Files" },
              { id: "k8s", label: "Kubernetes (k8s/)" },
              { id: "helm", label: "Helm Chart (helm/)" },
              { id: "ci", label: "GitHub Actions CI" },
              { id: "docker", label: "Dockerfile" },
              { id: "docs", label: "Runbook & Report" },
            ] as { id: CategoryFilter; label: string }[]
          ).map((cat) => (
            <button
              key={cat.id}
              type="button"
              onClick={() => setCategory(cat.id)}
              className={`px-2.5 py-1 rounded-full font-body text-[11px] border transition-colors ${
                category === cat.id
                  ? "bg-secondary text-white border-secondary"
                  : "bg-surface-container-low text-on-surface-variant border-outline-variant hover:text-on-surface"
              }`}
            >
              {cat.label}
            </button>
          ))}
        </div>

        {/* File Selector + Content */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-outline-variant">
          <div className="flex flex-wrap items-center gap-1.5">
            {filteredFiles.map((f) => (
              <button
                key={f.path}
                type="button"
                onClick={() => setSelectedPath(f.path)}
                className={`px-2.5 py-1 rounded-sm font-mono text-[11px] border ${
                  activeFile?.path === f.path
                    ? "bg-primary text-on-primary border-primary"
                    : "bg-surface-container-low text-on-surface border-outline-variant"
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
          {activeFile && (
            <button
              type="button"
              onClick={handleCopy}
              className="px-2.5 py-1 rounded-sm border border-outline-variant bg-surface-container-lowest font-mono text-[11px] text-on-surface hover:bg-surface-container-low"
            >
              {copiedFile ? "Copied ✓" : "Copy File"}
            </button>
          )}
        </div>

        {activeFile && (
          <pre className="rounded border border-outline-variant bg-surface-container-low p-3 font-mono text-[11px] text-on-surface overflow-x-auto leading-relaxed max-h-[420px]">
            {activeFile.content}
          </pre>
        )}
      </section>

      {/* 7. Honest External Handoff Checklist */}
      <section className="bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-md flex flex-col gap-3">
        <div className="flex items-center gap-1.5">
          <span className="material-symbols-outlined text-title-md text-primary">checklist</span>
          <h2 className="font-headline text-title-md text-on-surface">
            What You Still Supply When Deploying to Production
          </h2>
        </div>
        <p className="font-body text-body-sm text-on-surface-variant">
          StrataKube AI validates and packages your app files cleanly, while these 4 environment
          credentials stay safely on your side:
        </p>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
          {report.handoff_checklist.map((item) => (
            <div
              key={item.id}
              className="rounded border border-outline-variant bg-surface-container-low/50 p-3 flex flex-col gap-1"
            >
              <strong className="font-body text-on-surface">{item.title}</strong>
              <p className="font-body text-[11px] text-on-surface-variant">{item.description}</p>
              <code className="font-mono text-[10px] bg-surface-container-lowest border border-outline-variant rounded px-2 py-1 text-primary block mt-1 overflow-x-auto">
                {item.example}
              </code>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
