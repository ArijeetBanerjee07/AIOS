"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { InfoTooltip } from "@/components/InfoTooltip";
import { apiUrl } from "@/lib/api";
import type {
  CloudProvider,
  ContainerSource,
  DriverMode,
  OptimizationPlan,
  ProjectRecord,
  SandboxBundle,
  SandboxPreflight,
  SandboxRunRecord,
  TrafficProfile,
} from "@/lib/types";

export interface SandboxAutoRunTrigger {
  id: number;
  surge: number;
  profile: TrafficProfile;
  driver?: DriverMode | "auto";
}

interface SandboxPanelProps {
  project: ProjectRecord;
  selectedPlan: OptimizationPlan;
  cloudProvider: CloudProvider;
  baseRps: number;
  slaTargetMs: number;
  autoRunTrigger?: SandboxAutoRunTrigger | null;
  onRunCompleted?: (run: SandboxRunRecord, triggeredByCopilot: boolean) => void;
  onBackToAdvisor: () => void;
  onAskCopilot: (promptText: string) => void;
}

type BundleFileKey = "deployment" | "hpa" | "service" | "namespace" | "pdb" | "quota" | "keda" | "dockerfile";
type ResultTab = "telemetry" | "bundle";

const PIPELINE_STEPS = [
  { key: "Safety Gate", label: "1. Safety Gate", threshold: 5 },
  { key: "Container Build", label: "2. Prepare App", threshold: 15 },
  { key: "Deploying Pods", label: "3. Deploy K8s", threshold: 30 },
  { key: "Running Load Test", label: "4. Load Test", threshold: 50 },
  { key: "Verdict", label: "5. Verdict", threshold: 100 },
];

export function SandboxPanel({
  project,
  selectedPlan,
  cloudProvider,
  baseRps,
  slaTargetMs,
  autoRunTrigger,
  onRunCompleted,
  onBackToAdvisor,
  onAskCopilot,
}: SandboxPanelProps) {
  const [preflight, setPreflight] = useState<SandboxPreflight | null>(null);
  const [checkingPreflight, setCheckingPreflight] = useState(false);

  const [driverMode, setDriverMode] = useState<DriverMode>("simulator");
  const [containerSource, setContainerSource] = useState<ContainerSource>("workload_twin");
  const [trafficProfile, setTrafficProfile] = useState<TrafficProfile>("ramp");
  const [surgeMultiplier, setSurgeMultiplier] = useState<number>(1.0);
  const [durationSeconds, setDurationSeconds] = useState<number>(15);
  const [compareBaseline, setCompareBaseline] = useState<boolean>(true);
  const [keepAlive, setKeepAlive] = useState<boolean>(true);

  const [activeRun, setActiveRun] = useState<SandboxRunRecord | null>(null);
  const [history, setHistory] = useState<SandboxRunRecord[]>([]);
  const [bundle, setBundle] = useState<SandboxBundle | null>(null);
  const [activeTab, setActiveTab] = useState<ResultTab>("telemetry");
  const [bundleFile, setBundleFile] = useState<BundleFileKey>("deployment");
  const [copiedFile, setCopiedFile] = useState<boolean>(false);
  const [launching, setLaunching] = useState<boolean>(false);
  const [cleaningUp, setCleaningUp] = useState<boolean>(false);
  const [showLogs, setShowLogs] = useState<boolean>(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const lastAutoTriggerRef = useRef<number | null>(null);
  const automatedRunIdsRef = useRef<Set<string>>(new Set());
  const reportedRunIdsRef = useRef<Set<string>>(new Set());

  const loadPreflightAndData = useCallback(async () => {
    setCheckingPreflight(true);
    try {
      const [preResp, bundleResp, runsResp] = await Promise.all([
        fetch(apiUrl(`/api/v1/sandbox/projects/${project.id}/preflight`)),
        fetch(apiUrl(`/api/v1/sandbox/projects/${project.id}/bundle`)),
        fetch(apiUrl(`/api/v1/sandbox/projects/${project.id}/runs`)),
      ]);

      if (preResp.ok) {
        const pre: SandboxPreflight = await preResp.json();
        setPreflight(pre);
        setDriverMode(pre.recommended_driver);
        setContainerSource(pre.recommended_container_source);
      }
      if (bundleResp.ok) {
        setBundle(await bundleResp.json());
      }
      if (runsResp.ok) {
        const list: SandboxRunRecord[] = await runsResp.json();
        setHistory(list);
        if (list.length > 0) {
          setActiveRun(list[0]);
        } else {
          setActiveRun(null);
        }
      }
    } finally {
      setCheckingPreflight(false);
    }
  }, [project.id]);

  useEffect(() => {
    setErrorBanner(null);
    void loadPreflightAndData();
  }, [loadPreflightAndData, selectedPlan.tier, selectedPlan.cpu_millicores, selectedPlan.memory_mb]);

  // Poll live run telemetry every 1s while queued or running
  useEffect(() => {
    if (!activeRun || (activeRun.status !== "queued" && activeRun.status !== "running")) {
      return;
    }
    const timer = window.setInterval(async () => {
      try {
        const resp = await fetch(apiUrl(`/api/v1/sandbox/runs/${activeRun.id}`));
        if (resp.ok) {
          const updated: SandboxRunRecord = await resp.json();
          setActiveRun(updated);
          if (updated.status !== "queued" && updated.status !== "running") {
            const listResp = await fetch(apiUrl(`/api/v1/sandbox/projects/${project.id}/runs`));
            if (listResp.ok) {
              setHistory(await listResp.json());
            }
            if (!reportedRunIdsRef.current.has(updated.id)) {
              reportedRunIdsRef.current.add(updated.id);
              onRunCompleted?.(updated, automatedRunIdsRef.current.has(updated.id));
            }
          }
        }
      } catch {
        // Retry on next tick
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [activeRun, project.id, onRunCompleted]);

  const launchRunWithConfig = useCallback(
    async (
      cfg?: {
        driver_mode?: DriverMode;
        traffic_profile?: TrafficProfile;
        surge_multiplier?: number;
        fromCopilot?: boolean;
      }
    ) => {
      setErrorBanner(null);
      setLaunching(true);
      try {
        const useDriver = cfg?.driver_mode ?? driverMode;
        const useProfile = cfg?.traffic_profile ?? trafficProfile;
        const useSurge = cfg?.surge_multiplier ?? surgeMultiplier;
        const resp = await fetch(apiUrl(`/api/v1/sandbox/projects/${project.id}/runs`), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            driver_mode: useDriver,
            container_source: containerSource,
            traffic_profile: useProfile,
            surge_multiplier: useSurge,
            duration_seconds: durationSeconds,
            compare_baseline: compareBaseline,
            keep_alive: keepAlive,
          }),
        });
        if (!resp.ok) {
          const errData = await resp.json().catch(() => null);
          throw new Error(errData?.detail || "Failed to start Sandbox run");
        }
        const created: SandboxRunRecord = await resp.json();
        if (cfg?.fromCopilot) {
          automatedRunIdsRef.current.add(created.id);
        }
        setActiveRun(created);
        setActiveTab("telemetry");
      } catch (err) {
        setErrorBanner(err instanceof Error ? err.message : "Could not start Sandbox run");
      } finally {
        setLaunching(false);
      }
    },
    [
      project.id,
      driverMode,
      containerSource,
      trafficProfile,
      surgeMultiplier,
      durationSeconds,
      compareBaseline,
      keepAlive,
    ]
  );

  // Trigger automated execution when AI Copilot requests a run
  useEffect(() => {
    if (!autoRunTrigger || autoRunTrigger.id === lastAutoTriggerRef.current || !preflight) {
      return;
    }
    lastAutoTriggerRef.current = autoRunTrigger.id;
    const requestedDriver = autoRunTrigger.driver;
    let resolvedDriver: DriverMode = preflight.recommended_driver;
    if (requestedDriver === "kubernetes" && preflight.k8s_ready) resolvedDriver = "kubernetes";
    else if (requestedDriver === "docker" && preflight.docker_running) resolvedDriver = "docker";
    else if (requestedDriver === "simulator") resolvedDriver = "simulator";

    const resolvedSurge = Math.min(5.0, Math.max(0.5, Number(autoRunTrigger.surge) || 1.0));
    setDriverMode(resolvedDriver);
    setTrafficProfile(autoRunTrigger.profile || "burst");
    setSurgeMultiplier(resolvedSurge);
    void launchRunWithConfig({
      driver_mode: resolvedDriver,
      traffic_profile: autoRunTrigger.profile || "burst",
      surge_multiplier: resolvedSurge,
      fromCopilot: true,
    });
  }, [autoRunTrigger, preflight, launchRunWithConfig]);

  const handleLaunchRun = () => void launchRunWithConfig();

  const handleAbortRun = async () => {
    if (!activeRun) return;
    const resp = await fetch(apiUrl(`/api/v1/sandbox/runs/${activeRun.id}/abort`), {
      method: "POST",
    });
    if (resp.ok) {
      setActiveRun(await resp.json());
    }
  };

  const handleCleanupCluster = async () => {
    setCleaningUp(true);
    try {
      await fetch(apiUrl(`/api/v1/sandbox/projects/${project.id}/cleanup`), {
        method: "POST",
      });
      const listResp = await fetch(apiUrl(`/api/v1/sandbox/projects/${project.id}/runs`));
      if (listResp.ok) {
        const list: SandboxRunRecord[] = await listResp.json();
        setHistory(list);
        if (activeRun) {
          const refreshed = list.find((r) => r.id === activeRun.id);
          if (refreshed) setActiveRun(refreshed);
        }
      }
    } finally {
      setCleaningUp(false);
    }
  };

  const isRunning = activeRun?.status === "queued" || activeRun?.status === "running";

  const activeFileText = useMemo(() => {
    if (!bundle) return "";
    if (bundleFile === "deployment") return bundle.deployment_yaml;
    if (bundleFile === "hpa") return bundle.hpa_yaml;
    if (bundleFile === "service") return bundle.service_yaml;
    if (bundleFile === "namespace") return bundle.namespace_yaml;
    if (bundleFile === "pdb") return bundle.pdb_yaml || "";
    if (bundleFile === "quota") return bundle.resource_quota_yaml || "";
    if (bundleFile === "keda") return bundle.keda_yaml || "";
    return bundle.dockerfile;
  }, [bundle, bundleFile]);

  const handleCopyFile = async () => {
    if (!activeFileText) return;
    await navigator.clipboard.writeText(activeFileText);
    setCopiedFile(true);
    window.setTimeout(() => setCopiedFile(false), 1800);
  };

  const chartPoints = activeRun?.timeline || [];
  const maxLatencyChart = Math.max(
    slaTargetMs * 1.3,
    ...chartPoints.map((p) => Math.max(p.actual_p95_ms, p.predicted_p95_ms)),
    150
  );

  const surgeRps = Math.round(baseRps * surgeMultiplier);
  const candidatePods = (activeRun?.live_pods || []).filter((p) => p.role !== "baseline");
  const baselinePods = (activeRun?.live_pods || []).filter((p) => p.role === "baseline");

  return (
    <div className="flex flex-col gap-gutter-md">
      {/* 1. Header & Active Plan Strip */}
      <div className="bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-md flex flex-wrap items-center justify-between gap-gutter-sm">
        <div className="flex items-center gap-gutter-sm">
          <span className="material-symbols-outlined text-title-lg text-primary">science</span>
          <div>
            <h1 className="font-headline text-title-lg text-on-surface">
              Kubernetes Sandbox — {project.name}
            </h1>
            <p className="font-mono text-[12px] text-on-surface-variant">
              Testing <strong className="text-on-surface">{selectedPlan.tier}</strong> (
              {cloudProvider.toUpperCase()} • ${selectedPlan.estimated_monthly_cost_usd.toFixed(0)}/mo •{" "}
              {(selectedPlan.cpu_millicores / 1000).toFixed(2)} vCPU •{" "}
              {selectedPlan.min_replicas}–{selectedPlan.max_replicas} pods • Max{" "}
              {Math.round(selectedPlan.max_supported_rps)} RPS)
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            href={`/architecture?project=${encodeURIComponent(project.id)}`}
            className="inline-flex items-center gap-1.5 px-gutter-md py-1.5 rounded-sm bg-secondary text-white hover:opacity-90 font-body text-label-md"
          >
            <span className="material-symbols-outlined text-[16px]">account_tree</span>
            <span>Open Architecture Flow Studio →</span>
          </Link>
          <button
            type="button"
            onClick={onBackToAdvisor}
            className="px-gutter-md py-1.5 rounded-sm bg-surface-container-low text-on-surface border border-outline-variant font-body text-label-md hover:bg-surface-container-high"
          >
            ← Back to Advisor
          </button>
        </div>
      </div>

      {/* 2. Pre-Flight Environment Check */}
      <section className="bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-md flex flex-col gap-gutter-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <span className="material-symbols-outlined text-title-md text-secondary">
              verified_user
            </span>
            <h2 className="font-headline text-title-md text-on-surface">
              Environment Readiness
            </h2>
            <InfoTooltip
              title="Pre-Flight Readiness Check"
              align="left"
              description="Confirms Docker Desktop, local Kubernetes, and your app's container source are ready before deploying pods."
            />
          </div>
          <button
            type="button"
            onClick={() => void loadPreflightAndData()}
            disabled={checkingPreflight}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-sm border border-outline-variant bg-surface-container-low font-mono text-[11px] text-on-surface hover:bg-surface-container-high disabled:opacity-60"
          >
            <span
              className={`material-symbols-outlined text-[14px] ${
                checkingPreflight ? "animate-spin" : ""
              }`}
            >
              refresh
            </span>
            <span>{checkingPreflight ? "Checking..." : "Re-Check"}</span>
          </button>
        </div>

        {preflight && (
          <>
            <div className="grid grid-cols-2 xl:grid-cols-4 gap-2 text-xs">
              <div
                className={`rounded border p-2.5 ${
                  preflight.docker_running
                    ? "border-emerald-200 bg-emerald-50/60"
                    : "border-amber-200 bg-amber-50/70"
                }`}
              >
                <span className="font-mono text-[10px] uppercase text-on-surface-variant block">
                  Docker Engine
                </span>
                <strong className="font-body text-on-surface block mt-0.5">
                  {preflight.docker_running ? `Running v${preflight.docker_version}` : "Stopped"}
                </strong>
              </div>

              <div
                className={`rounded border p-2.5 ${
                  preflight.k8s_ready
                    ? "border-emerald-200 bg-emerald-50/60"
                    : "border-amber-200 bg-amber-50/70"
                }`}
              >
                <span className="font-mono text-[10px] uppercase text-on-surface-variant block">
                  Kubernetes Cluster
                </span>
                <strong className="font-body text-on-surface block mt-0.5">
                  {preflight.k8s_ready
                    ? `Ready (${preflight.k8s_context || "local"})`
                    : "Disabled"}
                </strong>
              </div>

              <div className="rounded border border-outline-variant bg-surface-container-low/60 p-2.5">
                <span className="font-mono text-[10px] uppercase text-on-surface-variant block">
                  Load Testing Engine
                </span>
                <strong className="font-body text-on-surface block mt-0.5">
                  {preflight.k8s_ready ? "In-Cluster K8s Pod" : "Local Simulator"}
                </strong>
              </div>

              <div className="rounded border border-outline-variant bg-surface-container-low/60 p-2.5">
                <span className="font-mono text-[10px] uppercase text-on-surface-variant block">
                  App Dockerfile
                </span>
                <strong className="font-body text-on-surface block mt-0.5 truncate">
                  {preflight.project_docker_image
                    ? preflight.project_docker_image
                    : preflight.detected_dockerfile_path
                    ? `Found (${preflight.detected_dockerfile_path})`
                    : "Auto-Synthesized + Twin"}
                </strong>
              </div>
            </div>

            {preflight.setup_steps.length > 0 && (
              <div className="rounded bg-surface-container-low border border-outline-variant px-3 py-2 text-[11px] font-body text-on-surface-variant flex flex-col gap-0.5">
                {preflight.setup_steps.map((step) => (
                  <span key={step}>{step}</span>
                ))}
              </div>
            )}
          </>
        )}
      </section>

      {/* 3. Test Setup Controls */}
      <section className="bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-md flex flex-col gap-gutter-md">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-gutter-md">
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center gap-1.5">
              <span className="font-body text-label-md text-on-surface">Where to Run Test</span>
              <InfoTooltip
                title="Separated Execution Targets"
                align="left"
                description="Kubernetes Pods: deploys real pods + an in-cluster LoadGen Pod inside K8s (accurate ~5–40ms microservice latency). Docker Container: single container cap test. Queue Simulator: fast no-Docker fallback."
              />
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              <button
                type="button"
                disabled={!preflight?.k8s_ready || isRunning}
                onClick={() => setDriverMode("kubernetes")}
                title={preflight?.k8s_message}
                className={`px-2 py-2 rounded-sm font-mono text-[11px] border text-center transition-colors ${
                  driverMode === "kubernetes"
                    ? "bg-primary text-on-primary border-primary font-semibold"
                    : "bg-surface-container-low text-on-surface border-outline-variant hover:bg-surface-container"
                } disabled:opacity-45 disabled:cursor-not-allowed`}
              >
                Kubernetes Pods
              </button>
              <button
                type="button"
                disabled={!preflight?.docker_running || isRunning}
                onClick={() => setDriverMode("docker")}
                title={preflight?.docker_message}
                className={`px-2 py-2 rounded-sm font-mono text-[11px] border text-center transition-colors ${
                  driverMode === "docker"
                    ? "bg-secondary text-white border-secondary font-semibold"
                    : "bg-surface-container-low text-on-surface border-outline-variant hover:bg-surface-container"
                } disabled:opacity-45 disabled:cursor-not-allowed`}
              >
                Docker Container
              </button>
              <button
                type="button"
                disabled={isRunning}
                onClick={() => setDriverMode("simulator")}
                className={`px-2 py-2 rounded-sm font-mono text-[11px] border text-center transition-colors ${
                  driverMode === "simulator"
                    ? "bg-primary text-on-primary border-primary font-semibold"
                    : "bg-surface-container-low text-on-surface border-outline-variant hover:bg-surface-container"
                }`}
              >
                Queue Simulator
              </button>
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="flex items-center gap-1.5">
              <span className="font-body text-label-md text-on-surface">Container Image</span>
              <InfoTooltip
                title="Container Image Strategy"
                align="right"
                description="Workload Twin runs a real HTTP/1.1 service calibrated to your stack's CPU/RAM so Kubernetes pods always boot cleanly without missing .env DB secrets."
              />
            </div>
            <select
              value={containerSource}
              disabled={isRunning}
              onChange={(e) => setContainerSource(e.target.value as ContainerSource)}
              className="rounded-sm border border-outline-variant bg-surface-container-lowest px-2.5 py-2 font-mono text-[12px] text-on-surface focus:border-primary focus:outline-none"
            >
              <option value="workload_twin">
                StrataKube Workload Twin (Recommended • Real Pod Runtime)
              </option>
              <option
                value="project_image"
                disabled={!preflight?.detected_dockerfile_path && !preflight?.project_docker_image}
              >
                {preflight?.project_docker_image
                  ? `Project Image (${preflight.project_docker_image})`
                  : preflight?.detected_dockerfile_path
                  ? `Build Repo Dockerfile (${preflight.detected_dockerfile_path})`
                  : "Repo Dockerfile (None found)"}
              </option>
              <option value="auto_dockerfile">
                Auto-Generated Stack Dockerfile + Twin Runtime
              </option>
            </select>
          </div>
        </div>

        {/* Traffic, Surge & Launch */}
        <div className="flex flex-col gap-3 pt-2 border-t border-outline-variant">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-1.5">
                <span className="font-body text-[12px] font-medium text-on-surface-variant">
                  Traffic:
                </span>
                <InfoTooltip
                  title="Traffic Load Patterns"
                  align="left"
                  description="Steady: constant 1.0x traffic. Ramp: smoothly grows from 1.0x up to your Surge peak. Burst: sudden spike to Surge peak, then recovers."
                />
                {(["steady", "ramp", "burst"] as TrafficProfile[]).map((tp) => (
                  <button
                    key={tp}
                    type="button"
                    disabled={isRunning}
                    onClick={() => setTrafficProfile(tp)}
                    className={`px-2.5 py-1 rounded-sm font-mono text-[11px] capitalize ${
                      trafficProfile === tp
                        ? "bg-secondary text-white font-semibold"
                        : "bg-surface-container-low border border-outline-variant text-on-surface"
                    }`}
                  >
                    {tp}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-1 font-mono text-[11px]">
                <span className="text-on-surface-variant">Surge:</span>
                <InfoTooltip
                  title="Traffic Surge Multiplier"
                  description={`Multiplies your ${baseRps} Base RPS during the test (currently ${surgeRps} RPS).`}
                />
                {[1.0, 1.5, 2.0, 2.5, 3.0].map((m) => (
                  <button
                    key={m}
                    type="button"
                    disabled={isRunning}
                    onClick={() => setSurgeMultiplier(m)}
                    className={`px-2 py-1 rounded-sm border ${
                      Math.abs(surgeMultiplier - m) < 0.01
                        ? "bg-primary text-on-primary border-primary font-semibold"
                        : "bg-surface-container-lowest border-outline-variant text-on-surface"
                    }`}
                  >
                    {m.toFixed(1)}x
                  </button>
                ))}
                {![1.0, 1.5, 2.0, 2.5, 3.0].some((m) => Math.abs(surgeMultiplier - m) < 0.01) && (
                  <span className="px-2 py-1 rounded-sm border bg-primary text-on-primary border-primary font-semibold">
                    {surgeMultiplier.toFixed(1)}x
                  </span>
                )}
                <span className="text-secondary font-semibold ml-1">({surgeRps} RPS)</span>
              </div>

              <select
                value={durationSeconds}
                disabled={isRunning}
                onChange={(e) => setDurationSeconds(Number(e.target.value))}
                className="rounded-sm border border-outline-variant bg-surface-container-lowest px-2 py-1 font-mono text-[11px] text-on-surface"
              >
                <option value={10}>10s Quick</option>
                <option value={15}>15s Standard</option>
                <option value={30}>30s Extended</option>
              </select>
            </div>

            <div className="flex items-center gap-2">
              {isRunning && (
                <button
                  type="button"
                  onClick={handleAbortRun}
                  className="px-3 py-1.5 rounded-sm border border-primary text-primary hover:bg-rose-50 font-body text-label-md"
                >
                  Abort &amp; Clean Up
                </button>
              )}
              <button
                type="button"
                onClick={handleLaunchRun}
                disabled={launching || isRunning}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-sm bg-primary text-on-primary hover:bg-primary-container font-body text-label-md disabled:opacity-60"
              >
                <span
                  className={`material-symbols-outlined text-[16px] ${
                    isRunning || launching ? "animate-spin" : ""
                  }`}
                >
                  {isRunning || launching ? "progress_activity" : "play_arrow"}
                </span>
                <span>
                  {isRunning
                    ? `${activeRun?.current_stage || "Running"} (${activeRun?.progress_pct || 0}%)`
                    : "Run Sandbox Validation"}
                </span>
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-5 text-[12px] font-body text-on-surface">
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={compareBaseline}
                disabled={isRunning}
                onChange={(e) => setCompareBaseline(e.target.checked)}
                className="accent-secondary h-3.5 w-3.5"
              />
              <span>Compare vs Unoptimized Baseline inside Kubernetes (A/B Duel)</span>
            </label>

            {driverMode !== "simulator" && (
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={keepAlive}
                  disabled={isRunning}
                  onChange={(e) => setKeepAlive(e.target.checked)}
                  className="accent-primary h-3.5 w-3.5"
                />
                <span>Keep Pods Alive in Docker Desktop after Pass</span>
              </label>
            )}
          </div>
        </div>

        {/* Live Animated Pipeline Stepper */}
        {isRunning && activeRun && (
          <div className="rounded-md border border-primary/30 bg-primary/5 p-3 flex flex-col gap-2">
            <div className="flex items-center justify-between text-xs">
              <span className="inline-flex items-center gap-2 font-headline font-semibold text-primary">
                <span className="inline-block h-3.5 w-3.5 rounded-full border-2 border-primary border-t-transparent animate-spin" />
                {activeRun.current_stage || "Running"} — {activeRun.progress_pct}%
              </span>
              <span className="font-mono text-[11px] text-on-surface-variant">
                Testing directly inside cluster network...
              </span>
            </div>

            <div className="h-2 w-full rounded-full bg-surface-container-high overflow-hidden">
              <div
                className="h-full bg-primary transition-all duration-300"
                style={{ width: `${Math.max(8, activeRun.progress_pct)}%` }}
              />
            </div>

            <div className="grid grid-cols-5 gap-1 pt-1">
              {PIPELINE_STEPS.map((st) => {
                const done = activeRun.progress_pct >= st.threshold;
                return (
                  <div
                    key={st.key}
                    className={`rounded px-1.5 py-1 text-center font-mono text-[10px] border ${
                      done
                        ? "border-secondary/50 bg-secondary/10 text-secondary font-semibold"
                        : "border-outline-variant bg-surface-container-lowest text-on-surface-variant"
                    }`}
                  >
                    {st.label}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Kept-Alive Banner + Explicit Docker Desktop Namespace Instruction */}
        {activeRun?.pods_kept_alive && !isRunning && (
          <div className="rounded-md border border-emerald-300 bg-emerald-50/70 px-3.5 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex items-start gap-2.5">
              <span className="h-2.5 w-2.5 rounded-full bg-emerald-600 animate-pulse mt-1 shrink-0" />
              <div className="font-body text-on-surface leading-relaxed">
                <strong>Pods are live right now in Kubernetes!</strong>
                <span className="block text-on-surface-variant mt-0.5">
                  In <strong>Docker Desktop → Kubernetes</strong>, switch the top-left{" "}
                  <strong>Namespace</strong> dropdown from <code className="font-mono">default</code>{" "}
                  to{" "}
                  <code className="font-mono font-semibold text-secondary bg-white px-1 py-0.5 rounded border border-outline-variant">
                    {activeRun.active_namespace}
                  </code>{" "}
                  to inspect your live Deployments &amp; Pods.
                </span>
              </div>
            </div>
            <button
              type="button"
              onClick={handleCleanupCluster}
              disabled={cleaningUp}
              className="px-3 py-1.5 rounded-sm border border-primary text-primary bg-white hover:bg-rose-50 font-mono text-[11px] shrink-0"
            >
              {cleaningUp ? "Cleaning..." : "Clean Up Cluster Pods"}
            </button>
          </div>
        )}

        {errorBanner && (
          <div className="rounded bg-rose-50 border border-primary/40 px-3 py-2 font-body text-xs text-primary">
            {errorBanner}
          </div>
        )}
      </section>

      {/* 4. Result Tabs */}
      <section className="bg-surface-container-lowest border border-outline-variant rounded-md overflow-hidden">
        <div className="flex items-center justify-between border-b border-outline-variant px-gutter-md pt-2 bg-surface">
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => setActiveTab("telemetry")}
              className={`pb-2.5 font-body text-label-md border-b-2 transition-colors ${
                activeTab === "telemetry"
                  ? "border-primary text-primary font-semibold"
                  : "border-transparent text-on-surface-variant hover:text-on-surface"
              }`}
            >
              Validation Results &amp; K8s Proof
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("bundle")}
              className={`pb-2.5 font-body text-label-md border-b-2 transition-colors ${
                activeTab === "bundle"
                  ? "border-primary text-primary font-semibold"
                  : "border-transparent text-on-surface-variant hover:text-on-surface"
              }`}
            >
              Deployable Bundle &amp; Dockerfile
            </button>
          </div>

          {activeRun && (
            <span className="font-mono text-[11px] text-on-surface-variant pb-2">
              Run #{activeRun.id} • {activeRun.driver_mode.toUpperCase()}
            </span>
          )}
        </div>

        {activeTab === "telemetry" ? (
          <div className="p-gutter-md flex flex-col gap-gutter-md">
            {!activeRun ? (
              <div className="rounded border border-dashed border-outline-variant p-8 text-center flex flex-col items-center gap-2">
                <span className="material-symbols-outlined text-display-lg text-secondary">
                  hub
                </span>
                <p className="font-headline text-title-md text-on-surface">
                  Ready to test {selectedPlan.tier} at {surgeRps} RPS inside Kubernetes
                </p>
                <p className="font-body text-body-sm text-on-surface-variant max-w-lg">
                  Click <strong>Run Sandbox Validation</strong> above to deploy real pods, run an
                  in-cluster load generator (no port-forward bottleneck), and verify p50/p95/p99 speed.
                </p>
              </div>
            ) : (
              <>
                {/* Plain-English Verdict Summary Card */}
                <div
                  className={`rounded-md border p-4 flex flex-wrap items-center justify-between gap-3 ${
                    activeRun.verdict === "KEEP"
                      ? "border-emerald-300 bg-emerald-50/70"
                      : activeRun.verdict === "ROLLBACK" || activeRun.verdict === "ABORTED"
                      ? "border-primary/40 bg-rose-50/70"
                      : "border-secondary/40 bg-secondary-container/20"
                  }`}
                >
                  <div className="flex flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`px-2.5 py-0.5 rounded-full font-mono text-[11px] font-bold ${
                          activeRun.verdict === "KEEP"
                            ? "bg-emerald-700 text-white"
                            : activeRun.verdict === "ROLLBACK"
                            ? "bg-primary text-white"
                            : "bg-secondary text-white"
                        }`}
                      >
                        {activeRun.verdict === "KEEP" ? "PASSED (KEEP)" : activeRun.verdict}
                      </span>
                      <span className="font-headline text-title-md text-on-surface">
                        {activeRun.verdict === "PENDING"
                          ? `${activeRun.current_stage || "Running"} (${activeRun.progress_pct}%)`
                          : activeRun.verdict === "KEEP"
                          ? `${activeRun.plan_tier} Passed — Fast, Stable & Safe for Production`
                          : `${activeRun.plan_tier} Failed Limit — Rollback Triggered`}
                      </span>
                    </div>

                    {activeRun.verdict !== "PENDING" && (
                      <div className="font-body text-body-sm text-on-surface mt-1 flex flex-wrap gap-x-5 gap-y-1">
                        <span>
                          <strong>Speed:</strong> {activeRun.actual_p95_ms.toFixed(1)}ms p95 (limit{" "}
                          &lt; {activeRun.sla_target_ms}ms)
                        </span>
                        <span>
                          <strong>Reliability:</strong> {activeRun.error_rate_pct}% errors
                        </span>
                        <span>
                          <strong>Stability:</strong> {activeRun.oom_kills} OOM crashes
                        </span>
                      </div>
                    )}
                  </div>

                  {activeRun.verdict === "ROLLBACK" && (
                    <button
                      type="button"
                      onClick={() =>
                        onAskCopilot(
                          `Sandbox run #${activeRun.id} on ${activeRun.plan_tier} (${activeRun.driver_mode}) triggered ROLLBACK under ${activeRun.surge_multiplier}x surge: "${activeRun.verdict_reason}". Measured p95=${activeRun.actual_p95_ms}ms vs ${activeRun.sla_target_ms}ms SLA, errors=${activeRun.error_rate_pct}%, OOMs=${activeRun.oom_kills}, peak pods=${activeRun.pods_peak}. Suggest an adjusted plan-card that fixes this failure.`
                        )
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-sm bg-primary text-on-primary hover:bg-primary-container font-body text-label-md shrink-0"
                    >
                      <span className="material-symbols-outlined text-[16px]">smart_toy</span>
                      <span>Ask AI Copilot to Fix Failure</span>
                    </button>
                  )}
                </div>

                {/* 4 Clean Summary KPIs */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div className="rounded border border-outline-variant bg-surface-container-low/50 p-3">
                    <div className="flex items-center gap-1">
                      <span className="font-body text-[11px] text-on-surface-variant">
                        Response Speed (p95)
                      </span>
                      <InfoTooltip
                        title="Latency Distribution (p50 / p95 / p99)"
                        align="left"
                        description="p50 is typical speed, p95 is the slowest 5%, and p99 is the slowest 1% under load. p95 must stay under your SLA limit."
                      />
                    </div>
                    <strong
                      className={`font-mono text-title-lg block mt-0.5 ${
                        activeRun.actual_p95_ms > activeRun.sla_target_ms
                          ? "text-primary"
                          : "text-emerald-700"
                      }`}
                    >
                      {activeRun.actual_p95_ms.toFixed(1)} ms
                    </strong>
                    <span className="font-mono text-[10px] text-on-surface-variant block mt-0.5">
                      p50: {activeRun.actual_p50_ms.toFixed(1)} • p99:{" "}
                      {activeRun.actual_p99_ms.toFixed(1)}ms
                    </span>
                  </div>

                  <div className="rounded border border-outline-variant bg-surface-container-low/50 p-3">
                    <div className="flex items-center gap-1">
                      <span className="font-body text-[11px] text-on-surface-variant">
                        Traffic Handled
                      </span>
                      <InfoTooltip
                        title="Requests & Success Rate"
                        description="Total HTTP requests/second served successfully inside the sandbox and % that failed."
                      />
                    </div>
                    <strong className="font-mono text-title-lg text-on-surface block mt-0.5">
                      {Math.round(activeRun.achieved_rps)} RPS
                    </strong>
                    <span
                      className={`font-mono text-[11px] block mt-0.5 ${
                        activeRun.error_rate_pct > 1 ? "text-primary font-semibold" : "text-secondary"
                      }`}
                    >
                      {activeRun.error_rate_pct}% failed
                    </span>
                  </div>

                  <div className="rounded border border-outline-variant bg-surface-container-low/50 p-3">
                    <div className="flex items-center gap-1">
                      <span className="font-body text-[11px] text-on-surface-variant">
                        Cluster Pods
                      </span>
                      <InfoTooltip
                        title="Candidate Pod Replicas"
                        description={`Running ${activeRun.pods_peak} active pods (HPA range: ${selectedPlan.min_replicas}–${selectedPlan.max_replicas}). OOMKills means a container hit its memory ceiling.`}
                      />
                    </div>
                    <strong className="font-mono text-title-lg text-on-surface block mt-0.5">
                      {activeRun.pods_peak} of {selectedPlan.max_replicas} max
                    </strong>
                    <span className="font-mono text-[11px] text-on-surface-variant block mt-0.5">
                      {activeRun.oom_kills} OOM crashes
                    </span>
                  </div>

                  <div className="rounded border border-outline-variant bg-surface-container-low/50 p-3">
                    <div className="flex items-center gap-1">
                      <span className="font-body text-[11px] text-on-surface-variant">
                        Safety Guardrails
                      </span>
                      <InfoTooltip
                        title="Pre-Flight Safety Checks"
                        align="right"
                        description="Verified isolated namespace, replica cap (<= 12), CPU/RAM limits, and bounded test window."
                      />
                    </div>
                    <strong
                      className={`font-mono text-title-lg block mt-0.5 ${
                        activeRun.safety_gate_passed ? "text-emerald-700" : "text-primary"
                      }`}
                    >
                      {activeRun.safety_gate_passed ? "4 / 4 OK" : "BLOCKED"}
                    </strong>
                    <span className="font-mono text-[11px] text-on-surface-variant block mt-0.5">
                      Namespace isolated
                    </span>
                  </div>
                </div>

                {/* Live Kubernetes Proof Inspector (Real Pod Table + Cluster Events) */}
                {(activeRun.cluster_proof || candidatePods.length > 0) && (
                  <div className="rounded-md border border-outline-variant bg-surface-container-low/30 p-3.5 flex flex-col gap-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <span className="material-symbols-outlined text-[18px] text-secondary">
                          fact_check
                        </span>
                        <h3 className="font-headline text-title-md text-on-surface">
                          Verifiable Kubernetes Evidence (Real Data)
                        </h3>
                        <InfoTooltip
                          title="How You Know This Data Is Real"
                          align="left"
                          description="Shows the actual Kubernetes DNS target tested by the in-cluster LoadGen Pod, exact Pod IPs assigned by Kubernetes, node name, and real cluster lifecycle events."
                        />
                      </div>
                      {activeRun.cluster_proof && (
                        <span className="font-mono text-[11px] text-emerald-800 bg-emerald-100 px-2 py-0.5 rounded-full">
                          {activeRun.cluster_proof.http_200_count} /{" "}
                          {activeRun.cluster_proof.total_requests_sent} HTTP 200 OK
                        </span>
                      )}
                    </div>

                    {activeRun.cluster_proof && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 font-mono text-[11px] bg-surface-container-lowest border border-outline-variant rounded p-2.5">
                        <div>
                          <span className="text-on-surface-variant block text-[10px]">
                            IN-CLUSTER DNS TARGET (NO PORT-FORWARD)
                          </span>
                          <span className="text-secondary break-all">
                            {activeRun.cluster_proof.target_service_dns}
                          </span>
                        </div>
                        <div>
                          <span className="text-on-surface-variant block text-[10px]">
                            LOAD GENERATOR POD &amp; NAMESPACE
                          </span>
                          <span className="text-on-surface break-all">
                            {activeRun.cluster_proof.loadgen_pod} ({activeRun.cluster_proof.namespace})
                          </span>
                        </div>
                      </div>
                    )}

                    {/* Pod Details Table (IP, Node, Role, CPU, RAM) */}
                    {activeRun.live_pods.length > 0 && (
                      <div className="overflow-x-auto bg-surface-container-lowest border border-outline-variant rounded">
                        <table className="w-full text-left border-collapse font-mono text-[11px]">
                          <thead>
                            <tr className="border-b border-outline-variant bg-surface-container-low text-on-surface-variant">
                              <th className="py-1.5 px-2.5">Pod Name</th>
                              <th className="py-1.5 px-2.5">Role</th>
                              <th className="py-1.5 px-2.5">Status</th>
                              <th className="py-1.5 px-2.5">Pod IP</th>
                              <th className="py-1.5 px-2.5">Node</th>
                              <th className="py-1.5 px-2.5">CPU</th>
                              <th className="py-1.5 px-2.5">RAM</th>
                            </tr>
                          </thead>
                          <tbody>
                            {activeRun.live_pods.map((pod) => (
                              <tr key={pod.name} className="border-b border-outline-variant/60 last:border-none">
                                <td className="py-1.5 px-2.5 font-semibold text-on-surface">
                                  {pod.name}
                                </td>
                                <td className="py-1.5 px-2.5">
                                  <span
                                    className={`px-1.5 py-0.5 rounded text-[10px] ${
                                      pod.role === "baseline"
                                        ? "bg-surface-container text-on-surface-variant"
                                        : "bg-secondary/15 text-secondary font-semibold"
                                    }`}
                                  >
                                    {pod.role}
                                  </span>
                                </td>
                                <td className="py-1.5 px-2.5">
                                  <span
                                    className={
                                      pod.status === "OOMKilled"
                                        ? "text-primary font-semibold"
                                        : "text-emerald-700 font-semibold"
                                    }
                                  >
                                    {pod.status}
                                  </span>
                                </td>
                                <td className="py-1.5 px-2.5 text-on-surface-variant">
                                  {pod.pod_ip || "local"}
                                </td>
                                <td className="py-1.5 px-2.5 text-on-surface-variant">
                                  {pod.node_name || "local"}
                                </td>
                                <td className="py-1.5 px-2.5">{pod.cpu_pct}%</td>
                                <td className="py-1.5 px-2.5">{Math.round(pod.memory_mb)} MiB</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}

                    {/* Real Kubernetes Cluster Events */}
                    {activeRun.cluster_proof && activeRun.cluster_proof.kubectl_events.length > 0 && (
                      <div className="text-[11px] font-mono bg-surface-container-lowest border border-outline-variant rounded p-2.5">
                        <span className="text-[10px] uppercase text-on-surface-variant block mb-1">
                          Recent Kubernetes Cluster Events (kubectl get events)
                        </span>
                        <div className="flex flex-col gap-0.5 text-on-surface-variant max-h-28 overflow-y-auto">
                          {activeRun.cluster_proof.kubectl_events.map((ev, i) => (
                            <div key={i} className="truncate" title={ev}>
                              • {ev}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Real-Time Latency Timeline Chart */}
                {chartPoints.length > 0 && (
                  <div className="rounded border border-outline-variant bg-surface-container-low/40 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-2 text-[11px]">
                      <div className="flex items-center gap-3">
                        <span className="inline-flex items-center gap-1 font-medium text-primary">
                          <span className="h-2.5 w-2.5 rounded-full bg-primary" />
                          Measured p95 (ms)
                        </span>
                        <span className="inline-flex items-center gap-1 font-medium text-secondary">
                          <span className="h-0.5 w-3 border-t-2 border-dashed border-secondary" />
                          Predicted p95 (ms)
                        </span>
                      </div>
                      <span className="font-mono text-primary">
                        SLA Ceiling: {activeRun.sla_target_ms}ms
                      </span>
                    </div>
                    <svg viewBox="0 0 600 150" className="w-full overflow-visible">
                      <line
                        x1={40}
                        y1={12 + 106 - Math.min(1, activeRun.sla_target_ms / maxLatencyChart) * 106}
                        x2={580}
                        y2={12 + 106 - Math.min(1, activeRun.sla_target_ms / maxLatencyChart) * 106}
                        stroke="#95002A"
                        strokeWidth="1.25"
                        strokeDasharray="4 4"
                        strokeOpacity="0.6"
                      />
                      <path
                        d={chartPoints
                          .map((pt, i) => {
                            const x =
                              chartPoints.length === 1 ? 310 : 40 + (i / (chartPoints.length - 1)) * 540;
                            const y = 12 + 106 - Math.min(1, pt.predicted_p95_ms / maxLatencyChart) * 106;
                            return `${i === 0 ? "M" : "L"} ${x.toFixed(1)} ${y.toFixed(1)}`;
                          })
                          .join(" ")}
                        fill="none"
                        stroke="#006A63"
                        strokeWidth="2"
                        strokeDasharray="5 4"
                      />
                      <path
                        d={chartPoints
                          .map((pt, i) => {
                            const x =
                              chartPoints.length === 1 ? 310 : 40 + (i / (chartPoints.length - 1)) * 540;
                            const y = 12 + 106 - Math.min(1, pt.actual_p95_ms / maxLatencyChart) * 106;
                            return `${i === 0 ? "M" : "L"} ${x.toFixed(1)} ${y.toFixed(1)}`;
                          })
                          .join(" ")}
                        fill="none"
                        stroke="#95002A"
                        strokeWidth="2.5"
                      />
                      {chartPoints.map((pt, i) => {
                        const x =
                          chartPoints.length === 1 ? 310 : 40 + (i / (chartPoints.length - 1)) * 540;
                        const y = 12 + 106 - Math.min(1, pt.actual_p95_ms / maxLatencyChart) * 106;
                        return (
                          <g key={pt.elapsed_sec}>
                            <circle cx={x} cy={y} r={3.5} fill="#95002A" stroke="#FFF" strokeWidth="1" />
                            <text
                              x={x}
                              y={140}
                              textAnchor="middle"
                              className="fill-on-surface-variant text-[10px] font-mono"
                            >
                              {pt.elapsed_sec}s ({Math.round(pt.achieved_rps)} RPS)
                            </text>
                          </g>
                        );
                      })}
                    </svg>
                  </div>
                )}

                {/* Side-by-Side A/B Duel Scorecard */}
                {activeRun.ab_comparison && (
                  <div className="rounded border border-outline-variant p-3.5 flex flex-col gap-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <h3 className="font-headline text-title-md text-on-surface">
                          Baseline vs. Candidate A/B Duel
                        </h3>
                        <InfoTooltip
                          title="Real In-Cluster A/B Comparison"
                          align="left"
                          description="Both configurations are deployed inside Kubernetes and tested with the exact same in-cluster HTTP load."
                        />
                      </div>
                      <span className="px-2.5 py-0.5 rounded-full bg-secondary-container text-on-secondary-container font-mono text-[11px] font-semibold">
                        Winner:{" "}
                        {activeRun.ab_comparison.winner === "candidate"
                          ? activeRun.ab_comparison.candidate_tier
                          : activeRun.ab_comparison.winner === "baseline"
                          ? "Unoptimized Baseline"
                          : "Tie"}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 font-mono text-xs">
                      <div className="rounded border border-outline-variant bg-surface-container-low/50 p-3">
                        <span className="text-[11px] text-primary font-semibold block">
                          {activeRun.ab_comparison.baseline_tier} ({baselinePods.length || activeRun.ab_comparison.baseline_replicas} pods)
                        </span>
                        <div className="mt-1 text-on-surface">
                          <strong>${activeRun.ab_comparison.baseline_monthly_cost_usd}/mo</strong> •{" "}
                          {activeRun.ab_comparison.baseline_p95_ms}ms p95
                        </div>
                        <div className="text-on-surface-variant text-[11px] mt-0.5">
                          Errors: {activeRun.ab_comparison.baseline_error_pct}%
                        </div>
                      </div>

                      <div className="rounded border-2 border-secondary bg-secondary-container/10 p-3">
                        <span className="text-[11px] text-secondary font-semibold block">
                          Candidate: {activeRun.ab_comparison.candidate_tier} (Peak{" "}
                          {activeRun.ab_comparison.candidate_replicas_peak} pods)
                        </span>
                        <div className="mt-1 text-on-surface">
                          <strong>${activeRun.ab_comparison.candidate_monthly_cost_usd}/mo</strong>{" "}
                          ({activeRun.ab_comparison.cost_savings_pct >= 0 ? "-" : "+"}
                          {Math.abs(activeRun.ab_comparison.cost_savings_pct)}%) •{" "}
                          {activeRun.ab_comparison.candidate_p95_ms}ms p95
                        </div>
                        <div className="text-on-surface-variant text-[11px] mt-0.5">
                          Errors: {activeRun.ab_comparison.candidate_error_pct}%
                        </div>
                      </div>
                    </div>

                    <p className="font-body text-body-sm text-on-surface-variant">
                      {activeRun.ab_comparison.summary}
                    </p>
                  </div>
                )}

                {/* Collapsible Console Logs */}
                {activeRun.logs.length > 0 && (
                  <div className="border-t border-outline-variant pt-2">
                    <button
                      type="button"
                      onClick={() => setShowLogs((prev) => !prev)}
                      className="font-mono text-[11px] text-secondary hover:underline"
                    >
                      {showLogs ? "▾ Hide Execution Logs" : "▸ Show Execution Logs"} (
                      {activeRun.logs.length} lines)
                    </button>
                    {showLogs && (
                      <div className="mt-2 rounded border border-outline-variant bg-surface-container-low p-3 font-mono text-[11px] text-on-surface-variant max-h-36 overflow-y-auto flex flex-col gap-0.5">
                        {activeRun.logs.map((line, idx) => (
                          <div key={idx}>{line}</div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </>
            )}

            {/* Sandbox Run History & Regression Log */}
            {history.length > 0 && (
              <div className="pt-2 border-t border-outline-variant flex flex-col gap-2">
                <h3 className="font-headline text-title-md text-on-surface">
                  Sandbox Run History
                </h3>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse font-mono text-[11px]">
                    <thead>
                      <tr className="border-b border-outline-variant text-on-surface-variant">
                        <th className="py-1.5 pr-3">Run</th>
                        <th className="py-1.5 pr-3">Plan</th>
                        <th className="py-1.5 pr-3">Driver</th>
                        <th className="py-1.5 pr-3">Surge</th>
                        <th className="py-1.5 pr-3">Actual p95</th>
                        <th className="py-1.5 pr-3">Errors</th>
                        <th className="py-1.5">Verdict</th>
                      </tr>
                    </thead>
                    <tbody>
                      {history.map((run) => (
                        <tr
                          key={run.id}
                          onClick={() => setActiveRun(run)}
                          className={`border-b border-outline-variant/60 cursor-pointer hover:bg-surface-container-low ${
                            activeRun?.id === run.id ? "bg-primary/5" : ""
                          }`}
                        >
                          <td className="py-1.5 pr-3">#{run.id}</td>
                          <td className="py-1.5 pr-3">{run.plan_tier}</td>
                          <td className="py-1.5 pr-3">{run.driver_mode}</td>
                          <td className="py-1.5 pr-3">{run.surge_multiplier.toFixed(1)}x</td>
                          <td className="py-1.5 pr-3">{run.actual_p95_ms.toFixed(1)}ms</td>
                          <td className="py-1.5 pr-3">{run.error_rate_pct}%</td>
                          <td className="py-1.5 font-semibold">
                            <span
                              className={
                                run.verdict === "KEEP"
                                  ? "text-emerald-700"
                                  : run.verdict === "ROLLBACK"
                                  ? "text-primary"
                                  : "text-on-surface-variant"
                              }
                            >
                              {run.verdict}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        ) : (
          /* Tab 2: Complete Deployable YAML + Auto-Dockerfile Bundle */
          <div className="p-gutter-md flex flex-col gap-gutter-sm">
            {bundle ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
                  <span
                    className={`px-2.5 py-1 rounded-full font-mono text-[11px] font-semibold ${
                      bundle.hardened
                        ? "bg-emerald-100 text-emerald-800 border border-emerald-200"
                        : "bg-amber-50 text-amber-800 border border-amber-200"
                    }`}
                  >
                    {bundle.hardened
                      ? `Hardened Production Bundle ✓ (${bundle.cost_center} • ${bundle.environment})`
                      : "Standard Bundle — Apply Safety & Cost Fixes in FinOps to Harden YAML"}
                  </span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(
                      [
                        { id: "deployment", label: "deployment.yaml" },
                        { id: "hpa", label: "hpa.yaml" },
                        { id: "service", label: "service.yaml" },
                        { id: "namespace", label: "namespace.yaml" },
                        ...(bundle.pdb_yaml ? [{ id: "pdb" as BundleFileKey, label: "pdb.yaml" }] : []),
                        ...(bundle.resource_quota_yaml
                          ? [{ id: "quota" as BundleFileKey, label: "resourcequota.yaml" }]
                          : []),
                        ...(bundle.keda_yaml
                          ? [{ id: "keda" as BundleFileKey, label: "keda-scaledobject.yaml" }]
                          : []),
                        {
                          id: "dockerfile",
                          label: `Dockerfile (${
                            bundle.dockerfile_source === "repository"
                              ? "From Repo"
                              : "Auto-Generated"
                          })`,
                        },
                      ] as { id: BundleFileKey; label: string }[]
                    ).map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setBundleFile(f.id)}
                        className={`px-2.5 py-1 rounded-sm font-mono text-[11px] border ${
                          bundleFile === f.id
                            ? "bg-primary text-on-primary border-primary"
                            : "bg-surface-container-low text-on-surface border-outline-variant hover:bg-surface-container"
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleCopyFile}
                      className="px-2.5 py-1 rounded-sm border border-outline-variant bg-surface-container-lowest font-mono text-[11px] text-on-surface hover:bg-surface-container-low"
                    >
                      {copiedFile ? "Copied ✓" : "Copy File"}
                    </button>
                    <a
                      href={apiUrl(`/api/v1/sandbox/projects/${project.id}/bundle.zip`)}
                      className="inline-flex items-center gap-1 px-3 py-1 rounded-sm bg-secondary text-white font-body text-[12px] hover:opacity-90"
                    >
                      <span className="material-symbols-outlined text-[15px]">download</span>
                      <span>Download Bundle (.zip)</span>
                    </a>
                  </div>
                </div>

                <pre className="rounded border border-outline-variant bg-surface-container-low p-3 font-mono text-[12px] text-on-surface overflow-x-auto leading-relaxed">
                  {activeFileText}
                </pre>
              </>
            ) : (
              <p className="font-body text-body-sm text-on-surface-variant">
                Loading deployable manifests...
              </p>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
