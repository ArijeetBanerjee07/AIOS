"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { AppShellHeader } from "@/components/AppShellHeader";
import { InfoTooltip } from "@/components/InfoTooltip";
import { apiUrl } from "@/lib/api";
import type { ProjectRecord } from "@/lib/types";

export default function ImportProjectPage() {
  const router = useRouter();
  const [recentProjects, setRecentProjects] = useState<ProjectRecord[]>([]);
  const [name, setName] = useState("");
  const [projectUrl, setProjectUrl] = useState("");
  const [dockerImage, setDockerImage] = useState("");
  const [description, setDescription] = useState("");
  const [budget, setBudget] = useState("40");
  const [expectedRps, setExpectedRps] = useState("100");
  const [projectFiles, setProjectFiles] = useState<FileList | null>(null);
  const [metricsFile, setMetricsFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    fetch(apiUrl("/api/v1/projects"))
      .then((r) => (r.ok ? r.json() : []))
      .then((data) => setRecentProjects(Array.isArray(data) ? data : []))
      .catch(() => setRecentProjects([]));
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSubmitting(true);
    setErrorMsg(null);

    try {
      const formData = new FormData();
      formData.append("name", name.trim());
      if (projectUrl.trim()) formData.append("project_url", projectUrl.trim());
      if (dockerImage.trim()) formData.append("docker_image", dockerImage.trim());
      if (description.trim()) formData.append("description", description.trim());
      formData.append("monthly_budget_usd", budget || "40");
      formData.append("expected_peak_rps", expectedRps || "100");

      if (projectFiles && projectFiles.length > 0) {
        for (let i = 0; i < projectFiles.length; i++) {
          formData.append("files", projectFiles[i]);
        }
      }

      const intakeResp = await fetch(apiUrl("/api/v1/projects/intake"), {
        method: "POST",
        body: formData,
      });
      if (!intakeResp.ok) {
        throw new Error(await intakeResp.text());
      }
      const created: ProjectRecord = await intakeResp.json();

      // Optional historical CSV/JSON metrics upload
      if (metricsFile) {
        const mForm = new FormData();
        mForm.append("file", metricsFile);
        const mResp = await fetch(
          apiUrl(`/api/v1/advisor/projects/${created.id}/upload-metrics`),
          {
            method: "POST",
            body: mForm,
          }
        );
        if (!mResp.ok) {
          throw new Error(await mResp.text());
        }
      }

      router.push(`/dashboard?project=${created.id}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to import project.");
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-surface text-on-surface">
      <AppShellHeader />

      <main className="flex-1 max-w-7xl w-full mx-auto px-page-margin py-gutter-lg grid grid-cols-1 lg:grid-cols-12 gap-gutter-lg items-start">
        {/* Left Sidebar */}
        <aside className="lg:col-span-3 flex flex-col gap-gutter-md">
          <section className="bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-md flex flex-col gap-gutter-sm">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-gutter-xs">
                <span className="material-symbols-outlined text-title-md text-primary">history</span>
                <h2 className="font-body text-title-md text-on-surface">Recent Projects</h2>
              </div>
              <span className="font-mono text-mono-sm text-on-surface-variant">
                {recentProjects.length} saved
              </span>
            </div>

            <div className="flex flex-col gap-gutter-xs">
              {recentProjects.slice(0, 4).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => router.push(`/dashboard?project=${p.id}`)}
                  className="text-left bg-surface-container-lowest border border-outline-variant rounded p-gutter-sm flex flex-col gap-gutter-xs hover:bg-surface-container-low transition-colors duration-state-change"
                >
                  <div className="flex items-center justify-between gap-gutter-xs">
                    <span className="font-body text-title-md text-on-surface truncate">
                      {p.name}
                    </span>
                    <span className="font-mono text-mono-sm text-secondary">{p.id}</span>
                  </div>
                  <p className="font-body text-body-sm text-on-surface-variant truncate">
                    Budget ${p.sla?.monthly_budget_usd || 100}/mo
                  </p>
                </button>
              ))}
              {recentProjects.length === 0 && (
                <p className="font-body text-body-sm text-on-surface-variant">
                  No projects registered yet.
                </p>
              )}
            </div>
          </section>

          <section className="bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-md flex flex-col gap-gutter-sm">
            <h2 className="font-body text-title-md text-on-surface">Intake Checklist</h2>
            <ul className="flex flex-col gap-gutter-xs font-body text-body-sm text-on-surface-variant">
              <li className="flex items-center gap-gutter-xs">
                <span className="material-symbols-outlined text-title-md text-secondary">
                  check_circle
                </span>
                GitHub URL, zip, or Docker image
              </li>
              <li className="flex items-center gap-gutter-xs">
                <span className="material-symbols-outlined text-title-md text-secondary">
                  check_circle
                </span>
                Project PDFs or K8s YAML manifests
              </li>
              <li className="flex items-center gap-gutter-xs">
                <span className="material-symbols-outlined text-title-md text-secondary">
                  check_circle
                </span>
                Optional CSV/JSON workload history
              </li>
              <li className="flex items-center gap-gutter-xs">
                <span className="material-symbols-outlined text-title-md text-secondary">
                  check_circle
                </span>
                Monthly budget cap in USD
              </li>
            </ul>
          </section>
        </aside>

        {/* Center 6 Cols: Create / Import Form */}
        <section className="lg:col-span-6 bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-lg flex flex-col gap-gutter-lg">
          <header>
            <h1 className="font-headline text-headline-lg text-on-surface">
              Create or Import Project
            </h1>
            <p className="font-body text-body-md text-on-surface-variant mt-gutter-xs">
              Import a GitHub repository, source zip, or architecture docs. Optionally attach
              historical CSV/JSON telemetry for scikit-learn forecasting.
            </p>
          </header>

          {errorMsg && (
            <div className="p-gutter-sm rounded bg-error-container text-on-error-container font-body text-body-sm">
              {errorMsg}
            </div>
          )}

          <form onSubmit={handleSubmit} className="flex flex-col gap-gutter-md">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-gutter-md">
              <div className="flex flex-col gap-gutter-xs">
                <label htmlFor="svc-name" className="font-body text-label-lg text-on-surface">
                  Service / Project Name *
                </label>
                <input
                  id="svc-name"
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. checkout-api-prod"
                  className="rounded-sm border border-outline-variant bg-surface-container-lowest px-gutter-sm py-gutter-sm font-mono text-mono-sm text-on-surface focus:border-primary focus:outline-none"
                />
              </div>

              <div className="flex flex-col gap-gutter-xs">
                <div className="flex items-center gap-1">
                  <label htmlFor="expected-rps" className="font-body text-label-lg text-on-surface">
                    Expected Peak (RPS)
                  </label>
                  <InfoTooltip
                    title="Requests Per Second (RPS)"
                    description="How many user/API requests per second do you expect at peak? Use 25 for a new app, 100 for growing traffic, or 300+ for high load."
                  />
                </div>
                <input
                  id="expected-rps"
                  type="number"
                  min={1}
                  step={10}
                  value={expectedRps}
                  onChange={(e) => setExpectedRps(e.target.value)}
                  className="rounded-sm border border-outline-variant bg-surface-container-lowest px-gutter-sm py-gutter-sm font-mono text-mono-sm text-on-surface focus:border-primary focus:outline-none"
                />
                <div className="flex gap-1">
                  {[25, 100, 300].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setExpectedRps(String(preset))}
                      className="px-1.5 py-0.5 rounded-sm bg-surface-container-low border border-outline-variant font-mono text-[10px] text-on-surface-variant hover:text-on-surface"
                    >
                      {preset}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-col gap-gutter-xs">
                <label htmlFor="budget-cap" className="font-body text-label-lg text-on-surface">
                  Monthly Budget ($ USD)
                </label>
                <input
                  id="budget-cap"
                  type="number"
                  min={10}
                  step={10}
                  value={budget}
                  onChange={(e) => setBudget(e.target.value)}
                  className="rounded-sm border border-outline-variant bg-surface-container-lowest px-gutter-sm py-gutter-sm font-mono text-mono-sm text-on-surface focus:border-primary focus:outline-none"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-gutter-md">
              <div className="flex flex-col gap-gutter-xs">
                <label htmlFor="repo-url" className="font-body text-label-lg text-on-surface">
                  GitHub Repository URL <span className="text-outline font-normal">(optional)</span>
                </label>
                <input
                  id="repo-url"
                  type="url"
                  value={projectUrl}
                  onChange={(e) => setProjectUrl(e.target.value)}
                  placeholder="https://github.com/owner/repo"
                  className="rounded-sm border border-outline-variant bg-surface-container-lowest px-gutter-sm py-gutter-sm font-mono text-mono-sm text-on-surface focus:border-primary focus:outline-none"
                />
              </div>

              <div className="flex flex-col gap-gutter-xs">
                <label htmlFor="docker-uri" className="font-body text-label-lg text-on-surface">
                  Docker Image URI <span className="text-outline font-normal">(optional)</span>
                </label>
                <input
                  id="docker-uri"
                  type="text"
                  value={dockerImage}
                  onChange={(e) => setDockerImage(e.target.value)}
                  placeholder="ghcr.io/org/service:v1.0"
                  className="rounded-sm border border-outline-variant bg-surface-container-lowest px-gutter-sm py-gutter-sm font-mono text-mono-sm text-on-surface focus:border-primary focus:outline-none"
                />
              </div>
            </div>

            <div className="flex flex-col gap-gutter-xs">
              <label htmlFor="proj-desc" className="font-body text-label-lg text-on-surface">
                Project Goal / Description <span className="text-outline font-normal">(optional)</span>
              </label>
              <textarea
                id="proj-desc"
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Briefly describe what this application does..."
                className="rounded-sm border border-outline-variant bg-surface-container-lowest px-gutter-sm py-gutter-sm font-body text-body-md text-on-surface focus:border-primary focus:outline-none"
              />
            </div>

            {/* Dual Upload Dropzones matching Stitch */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-gutter-md">
              <label className="bg-surface-container-low border border-outline-variant rounded p-gutter-md flex flex-col items-center text-center gap-gutter-xs cursor-pointer hover:bg-surface-container transition-colors">
                <span className="material-symbols-outlined text-headline-md text-primary">
                  description
                </span>
                <span className="font-body text-title-md text-on-surface">
                  Code Zip / Docs / YAML
                </span>
                <span className="font-body text-body-sm text-on-surface-variant">
                  {projectFiles && projectFiles.length > 0
                    ? `${projectFiles.length} file(s) selected`
                    : ".zip, .pdf, .yaml, .md (multiple)"}
                </span>
                <input
                  type="file"
                  multiple
                  accept=".zip,.pdf,.yaml,.yml,.json,.md,.txt"
                  onChange={(e) => setProjectFiles(e.target.files)}
                  className="hidden"
                />
              </label>

              <label className="bg-surface-container-low border border-outline-variant rounded p-gutter-md flex flex-col items-center text-center gap-gutter-xs cursor-pointer hover:bg-surface-container transition-colors">
                <span className="material-symbols-outlined text-headline-md text-secondary">
                  query_stats
                </span>
                <span className="font-body text-title-md text-on-surface">
                  Workload History (Optional)
                </span>
                <span className="font-body text-body-sm text-on-surface-variant">
                  {metricsFile ? metricsFile.name : "CSV or JSON (CPU, RAM, RPS)"}
                </span>
                <input
                  type="file"
                  accept=".csv,.json"
                  onChange={(e) => setMetricsFile(e.target.files?.[0] || null)}
                  className="hidden"
                />
              </label>
            </div>

            <div className="flex items-center justify-end gap-gutter-sm pt-gutter-md border-t border-outline-variant">
              <button
                type="button"
                onClick={() => router.push("/dashboard")}
                className="inline-flex items-center justify-center px-gutter-md py-gutter-sm rounded-sm bg-surface-container-lowest text-on-surface border border-outline-variant hover:bg-surface-container-low transition-colors duration-state-change"
              >
                <span className="font-body text-label-lg">Cancel</span>
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex items-center justify-center px-gutter-md py-gutter-sm rounded-sm bg-primary text-on-primary hover:bg-primary-container transition-colors duration-state-change disabled:opacity-60"
              >
                <span className="font-body text-label-lg">
                  {submitting ? "Scanning & Analyzing..." : "Analyze & Forecast"}
                </span>
              </button>
            </div>
          </form>
        </section>

        {/* Right 3 Cols: Intake Explainer */}
        <aside className="lg:col-span-3 bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-md flex flex-col gap-gutter-md">
          <header className="flex items-center justify-between pb-gutter-sm border-b border-outline-variant">
            <div className="flex items-center gap-gutter-xs">
              <span className="material-symbols-outlined text-title-lg text-primary">smart_toy</span>
              <h2 className="font-headline text-title-lg text-on-surface">AI Advisor</h2>
            </div>
            <span className="font-body text-label-md text-secondary">Intake Mode</span>
          </header>

          <div className="bg-surface-container-low border border-outline-variant rounded p-gutter-sm flex flex-col gap-gutter-xs">
            <span className="font-body text-label-md text-secondary">No Metrics? No Problem</span>
            <p className="font-body text-body-sm text-on-surface text-pretty">
              Even without a CSV traffic log, AIOS inspects your repository dependencies and
              generates stack-aware Economy, Balanced, and Performance plans automatically.
            </p>
          </div>

          <div className="bg-surface-container-low border border-outline-variant rounded p-gutter-sm flex flex-col gap-gutter-xs">
            <span className="font-body text-label-md text-on-surface">CSV Format Example</span>
            <pre className="font-mono text-[11px] text-on-surface-variant overflow-x-auto">
{`timestamp,cpu_pct,memory_pct,rps,latency_ms
00:00,28,42,110,95
12:00,64,58,420,145`}
            </pre>
          </div>
        </aside>
      </main>
    </div>
  );
}
