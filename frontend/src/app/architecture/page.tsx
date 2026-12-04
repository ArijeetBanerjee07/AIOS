"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { CopilotPanel } from "@/components/CopilotPanel";
import { InfoTooltip } from "@/components/InfoTooltip";
import { apiUrl } from "@/lib/api";
import type {
  AdvisorAnalyzeResponse,
  ArchitectureGraphResponse,
  ArchNode,
  CopilotActionCard,
  DriverMode,
  FinopsReportResponse,
  OptimizationPlan,
  ProjectRecord,
  SandboxPreflight,
  SandboxRunRecord,
  TrafficProfile,
} from "@/lib/types";

function ArchitectureStudioContent() {
  const searchParams = useSearchParams();
  const projectId = searchParams.get("project") || "";

  const [project, setProject] = useState<ProjectRecord | null>(null);
  const [analysis, setAnalysis] = useState<AdvisorAnalyzeResponse | null>(null);
  const [activePlan, setActivePlan] = useState<OptimizationPlan | null>(null);
  const [finopsReport, setFinopsReport] = useState<FinopsReportResponse | null>(null);
  const [graph, setGraph] = useState<ArchitectureGraphResponse | null>(null);
  const [preflight, setPreflight] = useState<SandboxPreflight | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string>("app_pods");

  const [driverMode, setDriverMode] = useState<DriverMode>("simulator");
  const [trafficProfile, setTrafficProfile] = useState<TrafficProfile>("ramp");
  const [surgeMultiplier, setSurgeMultiplier] = useState<number>(1.0);
  const [runHistory, setRunHistory] = useState<SandboxRunRecord[]>([]);
  const [liveRun, setLiveRun] = useState<SandboxRunRecord | null>(null);
  const [startingRun, setStartingRun] = useState(false);
  const [activeBottomTab, setActiveBottomTab] = useState<"report" | "routes" | "env" | "mermaid">("report");
  const [copiedMermaid, setCopiedMermaid] = useState(false);
  const [expandCanvas, setExpandCanvas] = useState(false);
  const [queuedPrompt, setQueuedPrompt] = useState<{ id: number; text: string } | null>(null);
  const [pushedNotice, setPushedNotice] = useState<{ id: number; content: string } | null>(null);

  const pollTimerRef = useRef<number | null>(null);

  const stopPolling = () => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  };

  const loadAll = useCallback(async () => {
    if (!projectId) return;
    const [projResp, graphResp, anaResp, savedResp, preResp, runsResp, finResp] = await Promise.all([
      fetch(apiUrl(`/api/v1/projects/${projectId}`)),
      fetch(apiUrl(`/api/v1/architecture/projects/${projectId}/graph`)),
      fetch(apiUrl(`/api/v1/advisor/projects/${projectId}/analyze`)),
      fetch(apiUrl(`/api/v1/advisor/projects/${projectId}/saved-plans`)),
      fetch(apiUrl(`/api/v1/sandbox/projects/${projectId}/preflight`)),
      fetch(apiUrl(`/api/v1/sandbox/projects/${projectId}/runs`)),
      fetch(apiUrl(`/api/v1/finops/projects/${projectId}/report`)),
    ]);

    if (projResp.ok) setProject(await projResp.json());
    if (graphResp.ok) setGraph(await graphResp.json());
    if (finResp.ok) setFinopsReport(await finResp.json());
    let loadedAna: AdvisorAnalyzeResponse | null = null;
    if (anaResp.ok) {
      loadedAna = await anaResp.json();
      setAnalysis(loadedAna);
    }
    if (savedResp.ok) {
      const savedList = await savedResp.json();
      const act = Array.isArray(savedList)
        ? savedList.find((s: { is_active?: boolean }) => s.is_active) || savedList[0]
        : null;
      if (act?.plan) setActivePlan(act.plan);
      else if (loadedAna?.plans?.length) setActivePlan(loadedAna.plans[1] || loadedAna.plans[0]);
    } else if (loadedAna?.plans?.length) {
      setActivePlan(loadedAna.plans[1] || loadedAna.plans[0]);
    }
    if (preResp.ok) {
      const pre: SandboxPreflight = await preResp.json();
      setPreflight(pre);
      setDriverMode(pre.recommended_driver || "simulator");
    }
    if (runsResp.ok) {
      const runs: SandboxRunRecord[] = await runsResp.json();
      setRunHistory(runs);
      if (runs.length > 0) {
        setLiveRun((prev) => prev || runs[0]);
      }
    }
  }, [projectId]);

  useEffect(() => {
    void loadAll();
    return () => stopPolling();
  }, [loadAll]);

  const pollRunStatus = useCallback(
    async (runId: string) => {
      const resp = await fetch(apiUrl(`/api/v1/sandbox/runs/${runId}`));
      if (!resp.ok) return;
      const run: SandboxRunRecord = await resp.json();
      setLiveRun(run);
      if (run.status === "completed" || run.status === "rolled_back" || run.status === "failed" || run.status === "aborted") {
        stopPolling();
        setStartingRun(false);
        const [gResp, runsResp, finResp] = await Promise.all([
          fetch(apiUrl(`/api/v1/architecture/projects/${projectId}/graph`)),
          fetch(apiUrl(`/api/v1/sandbox/projects/${projectId}/runs`)),
          fetch(apiUrl(`/api/v1/finops/projects/${projectId}/report`)),
        ]);
        if (gResp.ok) setGraph(await gResp.json());
        if (runsResp.ok) setRunHistory(await runsResp.json());
        if (finResp.ok) setFinopsReport(await finResp.json());

        setPushedNotice({
          id: Date.now(),
          content:
            `### Flow Studio Run #${run.id} — ${run.verdict}\n` +
            `- **Driver & Load:** \`${run.driver_mode}\` • **${run.surge_multiplier}x ${run.traffic_profile}**\n` +
            `- **p95 Latency:** \`${run.actual_p95_ms} ms\` (SLA \`< ${run.sla_target_ms} ms\`) • **Throughput:** \`${run.achieved_rps} RPS\` • **Errors:** \`${run.error_rate_pct}%\``,
        });
      }
    },
    [projectId]
  );

  const handleStartLiveFlow = async (customSurge?: number, customProfile?: TrafficProfile) => {
    if (!projectId || startingRun) return;
    setStartingRun(true);
    setActiveBottomTab("report");
    stopPolling();
    try {
      const resp = await fetch(apiUrl(`/api/v1/sandbox/projects/${projectId}/runs`), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          driver_mode: driverMode,
          container_source: "auto",
          traffic_profile: customProfile ?? trafficProfile,
          surge_multiplier: customSurge ?? surgeMultiplier,
          duration_seconds: 12,
          compare_baseline: true,
          keep_alive: false,
        }),
      });
      if (resp.ok) {
        const created: SandboxRunRecord = await resp.json();
        setLiveRun(created);
        setRunHistory((prev) => [created, ...prev.filter((r) => r.id !== created.id)]);
        pollTimerRef.current = window.setInterval(() => {
          void pollRunStatus(created.id);
        }, 1200);
      } else {
        setStartingRun(false);
      }
    } catch {
      setStartingRun(false);
    }
  };

  const handleCopilotAction = async (act: CopilotActionCard) => {
    if (act.action === "launch_sandbox") {
      if (act.surge) setSurgeMultiplier(act.surge);
      if (act.profile) setTrafficProfile(act.profile);
      await handleStartLiveFlow(act.surge, act.profile);
    } else if ((act.action === "fix_finops_all" || act.action === "fix_finops_rule") && projectId) {
      await fetch(apiUrl(`/api/v1/finops/projects/${projectId}/fix-check`), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rule_id: act.rule_id || "all", enable: true }),
      });
      await loadAll();
    } else if (act.action === "apply_tuned_plan" && projectId) {
      await fetch(apiUrl(`/api/v1/finops/projects/${projectId}/apply-rightsizing`), {
        method: "POST",
      });
      await loadAll();
    }
  };

  const isRunning =
    startingRun || liveRun?.status === "queued" || liveRun?.status === "running";

  const selectedNode: ArchNode | null =
    graph?.nodes.find((n) => n.id === selectedNodeId) || graph?.nodes[0] || null;

  const hasDb = graph?.nodes.some((n) => n.id === "database");
  const hasCache = graph?.nodes.some((n) => n.id === "cache");
  const hasAi = graph?.nodes.some((n) => n.id === "ai_services");
  const activeStepPods =
    liveRun?.live_pods.filter((p) => p.role !== "baseline") || [];

  const latestTelemetry =
    liveRun && liveRun.timeline.length > 0
      ? liveRun.timeline[liveRun.timeline.length - 1]
      : null;

  const currentFlowRps = isRunning
    ? Math.round(latestTelemetry?.achieved_rps ?? (graph?.base_rps || 100) * surgeMultiplier)
    : Math.round(liveRun?.achieved_rps ?? (graph?.base_rps || 100));

  const nodeCardClass = (id: string, highlight = false) =>
    `relative cursor-pointer rounded-md border-2 p-3 transition-all text-left bg-surface-container-lowest ${
      selectedNodeId === id
        ? "border-primary shadow-md ring-2 ring-primary/15"
        : highlight && isRunning
        ? "border-secondary shadow-sm"
        : "border-outline-variant hover:border-secondary/60"
    }`;

  if (!projectId) {
    return (
      <div className="min-h-screen bg-surface flex items-center justify-center p-6">
        <div className="bg-surface-container-lowest border border-outline-variant rounded-md p-6 text-center max-w-md">
          <h1 className="font-headline text-title-lg text-on-surface mb-2">
            No Project Selected
          </h1>
          <Link
            href="/dashboard"
            className="inline-flex items-center gap-1 px-4 py-2 rounded-sm bg-primary text-on-primary font-body text-label-md"
          >
            ← Back to Dashboard
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-surface text-on-surface flex flex-col">
      {/* Top Studio Header with Close Button & Repeatable Controls */}
      <header className="sticky top-0 z-30 bg-surface-container-lowest border-b border-outline-variant px-6 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <Link
            href={`/dashboard?project=${encodeURIComponent(projectId)}`}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-sm border border-outline-variant bg-surface-container-low hover:bg-surface-container-high font-body text-label-md text-on-surface"
          >
            <span className="material-symbols-outlined text-[16px]">close</span>
            <span>Close &amp; Back to Dashboard</span>
          </Link>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-headline text-title-lg text-on-surface">
                System Architecture &amp; Live Flow Studio — {graph?.project_name || "Loading..."}
              </h1>
              {graph?.hardened && (
                <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-mono text-[10px] font-semibold">
                  Hardened ✓
                </span>
              )}
              {graph?.greenops_region && (
                <span className="px-2 py-0.5 rounded-full bg-secondary-container text-on-secondary-container font-mono text-[10px] font-semibold">
                  GreenOps: {graph.greenops_region}
                </span>
              )}
            </div>
            <p className="font-mono text-[11px] text-on-surface-variant">
              {graph
                ? `Plan: ${graph.plan_tier} (${graph.cpu_millicores}m / ${graph.memory_mb}Mi, ${graph.min_replicas}-${graph.max_replicas} pods) • Scanned ${graph.scanned_files_count} workspace files • ${graph.discovered_routes.length} routes`
                : "Scanning repository codebase and Kubernetes manifests..."}
            </p>
          </div>
        </div>

        {/* Live Simulator Controls right in the Studio */}
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Execution driver"
            value={driverMode}
            onChange={(e) => setDriverMode(e.target.value as DriverMode)}
            disabled={isRunning}
            className="rounded-sm border border-outline-variant bg-surface-container-low px-2.5 py-1.5 font-mono text-xs text-on-surface"
          >
            <option value="kubernetes" disabled={!preflight?.k8s_ready}>
              Kubernetes Pods {preflight?.k8s_ready ? "(Ready)" : "(Off)"}
            </option>
            <option value="docker" disabled={!preflight?.docker_running}>
              Docker Container {preflight?.docker_running ? "(Ready)" : "(Off)"}
            </option>
            <option value="simulator">Fast Flow Simulator</option>
          </select>

          <select
            aria-label="Traffic shape"
            value={trafficProfile}
            onChange={(e) => setTrafficProfile(e.target.value as TrafficProfile)}
            disabled={isRunning}
            className="rounded-sm border border-outline-variant bg-surface-container-low px-2.5 py-1.5 font-mono text-xs text-on-surface"
          >
            <option value="ramp">Ramp</option>
            <option value="burst">Burst</option>
            <option value="steady">Steady</option>
          </select>

          <select
            aria-label="Load surge"
            value={surgeMultiplier}
            onChange={(e) => setSurgeMultiplier(Number(e.target.value))}
            disabled={isRunning}
            className="rounded-sm border border-outline-variant bg-surface-container-low px-2.5 py-1.5 font-mono text-xs text-on-surface"
          >
            <option value={1}>1.0x Normal Load</option>
            <option value={1.5}>1.5x Surge</option>
            <option value={2}>2.0x Heavy Surge</option>
            <option value={2.5}>2.5x Peak Burst</option>
            <option value={3}>3.0x Stress Spike</option>
          </select>

          <button
            type="button"
            onClick={() => void handleStartLiveFlow()}
            disabled={isRunning}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-sm bg-primary text-on-primary hover:bg-primary-container font-body text-label-md disabled:opacity-60"
          >
            <span className="material-symbols-outlined text-[16px]">
              {isRunning ? "progress_activity" : "play_arrow"}
            </span>
            <span>
              {isRunning
                ? `Running (${liveRun?.progress_pct || 0}%)...`
                : liveRun
                ? "Run Flow Test Again"
                : "Run Live Flow Test"}
            </span>
          </button>
        </div>
      </header>

      {/* Main Split: Spacious Left n8n Architecture Flow + Results | Right AI Copilot Chat */}
      <main className="w-full flex-1 grid grid-cols-1 lg:grid-cols-12 gap-5 px-6 py-5">
        <div className={`${expandCanvas ? "lg:col-span-12" : "lg:col-span-9"} flex flex-col gap-5 min-w-0`}>
          {/* 1. n8n-Style Interactive Topology Flow Canvas */}
          <section className="bg-surface-container-lowest border border-outline-variant rounded-md p-5 flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <span className="material-symbols-outlined text-title-md text-secondary">
                  account_tree
                </span>
                <h2 className="font-headline text-title-lg text-on-surface">
                  Interactive Application &amp; Execution Workflow Map
                </h2>
                <InfoTooltip
                  title="n8n-Style System Execution Map"
                  align="left"
                  description="Shows how real requests enter your Kubernetes Service, auto-scale across App Pods, call your codebase's real databases/APIs, and produce a live Latency & Safety Verdict. Click any node or info icon to learn how each block works."
                />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-xs text-secondary font-medium">
                  {isRunning
                    ? `LIVE FLOW: ~${currentFlowRps} RPS • ${liveRun?.current_stage || "Running"}`
                    : liveRun
                    ? `Showing Run #${liveRun.id.slice(0, 6)} (${liveRun.verdict} • ${liveRun.actual_p95_ms}ms p95)`
                    : "Click any node to inspect"}
                </span>
                <button
                  type="button"
                  onClick={() => setExpandCanvas((v) => !v)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-sm border border-outline-variant bg-surface-container-low font-mono text-[11px] text-on-surface hover:bg-surface-container-high"
                >
                  <span className="material-symbols-outlined text-[14px]">
                    {expandCanvas ? "close_fullscreen" : "open_in_full"}
                  </span>
                  <span>{expandCanvas ? "Show AI Chat" : "Expand Flow Full Width"}</span>
                </button>
              </div>
            </div>

            {/* Top Support Policy & Autoscaler Nodes with Info Icons */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 px-1">
              {graph?.nodes
                .filter((n) => n.id === "hpa" || n.id === "guardrails")
                .map((n) => {
                  const isHpa = n.id === "hpa";
                  return (
                    <div
                      key={n.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => setSelectedNodeId(n.id)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") setSelectedNodeId(n.id);
                      }}
                      className={nodeCardClass(n.id)}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1">
                          <span className="font-mono text-[10px] uppercase text-secondary font-semibold">
                            {isHpa ? "HPA Auto-Scaler Policy" : "FinOps & Security Shield"}
                          </span>
                          <span onClick={(e) => e.stopPropagation()}>
                            <InfoTooltip
                              title={
                                isHpa
                                  ? "What HPA Auto-Scaler Does"
                                  : "What FinOps & Security Shield Does"
                              }
                              align={isHpa ? "left" : "right"}
                              description={
                                isHpa
                                  ? "HorizontalPodAutoscaler (HPA) continuously watches pod CPU usage (70% threshold). When traffic spikes, it automatically launches extra pod copies up to your Max Replicas, then scales back down when quiet."
                                  : "Protects your running pods in production using Non-Root container locking (UID 10001), PodDisruptionBudget (keeps >= 1 pod online during cloud updates), ResourceQuota spend ceilings, and billing tags."
                              }
                            />
                          </span>
                        </div>
                        <span className="px-2 py-0.5 rounded-full bg-surface-container-low font-mono text-[10px]">
                          {n.metrics_badge}
                        </span>
                      </div>
                      <div className="font-headline text-sm text-on-surface mt-0.5">{n.label}</div>
                      <div className="font-mono text-[11px] text-on-surface-variant">{n.subtitle}</div>
                    </div>
                  );
                })}
            </div>

            {/* Main Left -> Right Responsive n8n Workflow Pipeline (No clipping!) */}
            <div
              className="rounded-md border border-outline-variant p-5"
              style={{
                backgroundImage: "radial-gradient(rgba(100,116,139,0.22) 1px, transparent 1px)",
                backgroundSize: "18px 18px",
                backgroundColor: "rgba(248,250,249,0.75)",
              }}
            >
              <div className="w-full flex flex-wrap xl:flex-nowrap items-center justify-between gap-2.5">
                {/* Node 1: Traffic Trigger */}
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => setSelectedNodeId("client")}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") setSelectedNodeId("client");
                  }}
                  className={`flex-1 min-w-[140px] ${nodeCardClass("client", true)}`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="material-symbols-outlined text-primary text-[20px]">group</span>
                    <span onClick={(e) => e.stopPropagation()}>
                      <InfoTooltip
                        title="Traffic Trigger Node"
                        align="left"
                        description="Incoming HTTP requests from users or load generator hitting Port 80 at your selected RPS & surge multiplier."
                      />
                    </span>
                  </div>
                  <div className="font-headline text-sm text-on-surface mt-1.5">1. Traffic Input</div>
                  <div className="font-mono text-xs text-secondary font-semibold mt-0.5">
                    {currentFlowRps} RPS
                  </div>
                  <div className="font-mono text-[11px] text-on-surface-variant">
                    SLA &lt; {graph?.sla_target_ms}ms
                  </div>
                  <span className="hidden xl:block absolute -right-1.5 top-1/2 -translate-y-1/2 w-3 h-3 rounded-full bg-secondary border-2 border-white" />
                </div>

                {/* Connector 1 */}
                <div className="hidden xl:flex w-10 shrink-0 flex-col items-center">
                  <span className="font-mono text-[10px] text-secondary mb-1">:80</span>
                  <div className={`w-full h-0.5 ${isRunning ? "bg-secondary animate-pulse" : "bg-outline-variant"}`} />
                </div>

                {/* Node 2: K8s Service */}
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => setSelectedNodeId("service")}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") setSelectedNodeId("service");
                  }}
                  className={`flex-1 min-w-[145px] ${nodeCardClass("service", true)}`}
                >
                  <span className="hidden xl:block absolute -left-1.5 top-1/2 -translate-y-1/2 w-3 h-3 rounded-full bg-secondary border-2 border-white" />
                  <div className="flex items-center justify-between gap-1">
                    <span className="material-symbols-outlined text-secondary text-[20px]">router</span>
                    <span onClick={(e) => e.stopPropagation()}>
                      <InfoTooltip
                        title="Kubernetes Service Router"
                        description="ClusterIP load balancer that splits incoming port 80 requests evenly across healthy Ready app pods on port 8000."
                      />
                    </span>
                  </div>
                  <div className="font-headline text-sm text-on-surface mt-1.5">2. K8s Service</div>
                  <div className="font-mono text-xs text-on-surface-variant mt-0.5">
                    :80 → :8000
                  </div>
                  <div className="font-mono text-[11px] text-emerald-700 font-medium">Load Balancing</div>
                  <span className="hidden xl:block absolute -right-1.5 top-1/2 -translate-y-1/2 w-3 h-3 rounded-full bg-primary border-2 border-white" />
                </div>

                {/* Connector 2 */}
                <div className="hidden xl:flex w-12 shrink-0 flex-col items-center">
                  <span className="font-mono text-[10px] text-primary mb-1">
                    {activeStepPods.length || graph?.min_replicas || 2} pods
                  </span>
                  <div className={`w-full h-0.5 ${isRunning ? "bg-primary animate-pulse" : "bg-outline-variant"}`} />
                </div>

                {/* Node 3: App Pods */}
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => setSelectedNodeId("app_pods")}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") setSelectedNodeId("app_pods");
                  }}
                  className={`flex-[1.35] min-w-[185px] ${nodeCardClass("app_pods", true)}`}
                >
                  <span className="hidden xl:block absolute -left-1.5 top-1/2 -translate-y-1/2 w-3 h-3 rounded-full bg-primary border-2 border-white" />
                  <div className="flex items-center justify-between gap-1">
                    <span className="font-headline text-sm text-on-surface">
                      3. {graph?.plan_tier || "App"} Pods
                    </span>
                    <span onClick={(e) => e.stopPropagation()}>
                      <InfoTooltip
                        title="Live Application Containers"
                        description="Your running app containers governed by CPU/RAM limits, HPA scaling, and FinOps security rules."
                      />
                    </span>
                  </div>
                  <div className="font-mono text-xs text-secondary font-semibold mt-0.5">
                    {graph?.cpu_millicores}m CPU • {graph?.memory_mb}Mi RAM
                  </div>
                  <div className="mt-2 grid grid-cols-1 gap-1.5">
                    {(activeStepPods.length > 0
                      ? activeStepPods.slice(0, 2)
                      : Array.from({ length: Math.min(2, graph?.min_replicas || 2) }).map((_, i) => ({
                          name: `pod-${i + 1}`,
                          status: "Running",
                          cpu_pct: 0,
                          memory_mb: 0,
                        }))
                    ).map((pod, idx) => (
                      <div
                        key={`${pod.name}-${idx}`}
                        className="rounded bg-surface-container-low border border-outline-variant px-2 py-1 flex items-center justify-between gap-2 font-mono text-[11px]"
                      >
                        <span className="truncate text-on-surface">{pod.name}</span>
                        <span className="text-emerald-700 font-semibold shrink-0">
                          {pod.cpu_pct > 0 ? `${pod.cpu_pct}% • ${pod.memory_mb}Mi` : pod.status}
                        </span>
                      </div>
                    ))}
                  </div>
                  <span className="hidden xl:block absolute -right-1.5 top-1/2 -translate-y-1/2 w-3 h-3 rounded-full bg-secondary border-2 border-white" />
                </div>

                {/* Connector 3 */}
                <div className="hidden xl:flex w-10 shrink-0 flex-col items-center">
                  <span className="font-mono text-[10px] text-on-surface-variant mb-1">Calls</span>
                  <div className={`w-full h-0.5 ${isRunning ? "bg-secondary animate-pulse" : "bg-outline-variant"}`} />
                </div>

                {/* Node 4: Dependencies / Internal Logic */}
                <div className="flex-1 min-w-[145px] flex flex-col gap-2 relative">
                  {(hasDb || hasCache || hasAi) ? (
                    graph?.nodes
                      .filter((n) => n.id === "database" || n.id === "cache" || n.id === "ai_services")
                      .map((dep) => (
                        <div
                          key={dep.id}
                          role="button"
                          tabIndex={0}
                          onClick={() => setSelectedNodeId(dep.id)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") setSelectedNodeId(dep.id);
                          }}
                          className={`w-full ${nodeCardClass(dep.id, true)} !p-3`}
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span className="font-headline text-xs text-on-surface">
                              4. {dep.label}
                            </span>
                            <span onClick={(e) => e.stopPropagation()}>
                              <InfoTooltip
                                title="Detected Code Dependency"
                                description="Automatically discovered by scanning your repository imports & configuration."
                              />
                            </span>
                          </div>
                          <div className="font-mono text-[11px] text-secondary mt-0.5">{dep.metrics_badge}</div>
                        </div>
                      ))
                  ) : (
                    <div className="rounded-md border-2 border-dashed border-outline-variant bg-surface-container-lowest p-3.5 text-left">
                      <div className="flex items-center justify-between gap-1">
                        <span className="font-headline text-sm text-on-surface">4. App Logic</span>
                        <InfoTooltip
                          title="Stateless Compute Node"
                          description="No external DB/Redis detected — requests execute directly inside your container and respond."
                        />
                      </div>
                      <span className="font-mono text-[11px] text-on-surface-variant block mt-1">
                        Stateless Compute
                      </span>
                    </div>
                  )}
                </div>

                {/* Connector 4: After Calls -> Execution Verdict */}
                <div className="hidden xl:flex w-10 shrink-0 flex-col items-center">
                  <span className="font-mono text-[10px] text-emerald-700 mb-1">Result</span>
                  <div className={`w-full h-0.5 ${isRunning ? "bg-emerald-600 animate-pulse" : "bg-outline-variant"}`} />
                </div>

                {/* Node 5: Post-Execution Outcome & Safety Verdict */}
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => setActiveBottomTab("report")}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") setActiveBottomTab("report");
                  }}
                  className={`relative flex-1 min-w-[145px] rounded-md border-2 p-3.5 cursor-pointer transition-all text-left bg-surface-container-lowest ${
                    liveRun?.verdict === "KEEP"
                      ? "border-emerald-500 bg-emerald-50/30"
                      : liveRun?.verdict === "ROLLBACK"
                      ? "border-red-500 bg-red-50/30"
                      : "border-outline-variant"
                  }`}
                >
                  <span className="hidden xl:block absolute -left-1.5 top-1/2 -translate-y-1/2 w-3 h-3 rounded-full bg-emerald-600 border-2 border-white" />
                  <div className="flex items-center justify-between gap-1">
                    <span className="font-headline text-sm text-on-surface">5. Execution</span>
                    <span onClick={(e) => e.stopPropagation()}>
                      <InfoTooltip
                        title="Live Execution Outcome"
                        align="right"
                        description="Final measured output after traffic hits pods and dependencies: HTTP latency (p95), throughput (RPS), errors, and KEEP/ROLLBACK safety verdict."
                      />
                    </span>
                  </div>
                  <div
                    className={`font-mono text-sm font-bold mt-1.5 ${
                      liveRun?.verdict === "KEEP"
                        ? "text-emerald-700"
                        : liveRun?.verdict === "ROLLBACK"
                        ? "text-red-700"
                        : "text-on-surface-variant"
                    }`}
                  >
                    {isRunning
                      ? `${liveRun?.progress_pct || 0}% Running`
                      : liveRun
                      ? liveRun.verdict
                      : "Ready to Run"}
                  </div>
                  <div className="font-mono text-[11px] text-on-surface-variant mt-0.5">
                    {liveRun
                      ? `${liveRun.actual_p95_ms}ms • ${liveRun.error_rate_pct}% err`
                      : "Click Run Flow Test"}
                  </div>
                </div>
              </div>
            </div>

            {/* Selected Node Deep Inspector */}
            {selectedNode && (
              <div className="rounded border border-outline-variant bg-surface-container-low/50 p-3 flex flex-wrap items-start justify-between gap-3 text-xs">
                <div className="flex-1 min-w-[240px]">
                  <div className="flex items-center gap-2">
                    <strong className="font-headline text-sm text-on-surface">
                      Inspecting: {selectedNode.label}
                    </strong>
                    <span className="px-2 py-0.5 rounded bg-primary/10 text-primary font-mono text-[10px]">
                      {selectedNode.metrics_badge}
                    </span>
                  </div>
                  <ul className="list-disc pl-4 mt-1.5 space-y-0.5 font-body text-[12px] text-on-surface-variant">
                    {selectedNode.details.map((d, i) => (
                      <li key={i}>{d}</li>
                    ))}
                  </ul>
                </div>
                {selectedNode.files.length > 0 && (
                  <div className="min-w-[200px]">
                    <span className="font-mono text-[10px] uppercase text-on-surface-variant block mb-1">
                      Related Files in Workspace
                    </span>
                    <div className="flex flex-wrap gap-1">
                      {selectedNode.files.map((f) => (
                        <span
                          key={f}
                          className="px-2 py-0.5 rounded bg-surface-container-lowest border border-outline-variant font-mono text-[10px] text-on-surface"
                        >
                          {f}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>

          {/* 2. Repeatable Flow Execution History + Results & Codebase Inspector */}
          <section className="bg-surface-container-lowest border border-outline-variant rounded-md p-4 flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-outline-variant pb-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { id: "report", label: "Live Flow Results & Report" },
                    {
                      id: "routes",
                      label: `Discovered API Routes (${graph?.discovered_routes.length || 0})`,
                    },
                    { id: "env", label: `Env Config (${graph?.env_vars.length || 0})` },
                    { id: "mermaid", label: "Export Mermaid Diagram" },
                  ] as const
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setActiveBottomTab(t.id)}
                    className={`px-3 py-1.5 rounded-sm font-body text-[12px] border ${
                      activeBottomTab === t.id
                        ? "bg-primary text-on-primary border-primary"
                        : "bg-surface-container-low text-on-surface border-outline-variant"
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            </div>

            {activeBottomTab === "report" && (
              <>
                {/* Clickable Multi-Run Switcher */}
                {runHistory.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-mono text-[10px] uppercase text-on-surface-variant mr-1">
                      Execution Runs ({runHistory.length}):
                    </span>
                    {runHistory.slice(0, 6).map((r) => {
                      const active = liveRun?.id === r.id;
                      return (
                        <button
                          key={r.id}
                          type="button"
                          onClick={() => setLiveRun(r)}
                          className={`px-2.5 py-1 rounded-full font-mono text-[10px] border transition-colors ${
                            active
                              ? "bg-secondary text-white border-secondary font-semibold"
                              : "bg-surface-container-low text-on-surface border-outline-variant hover:border-secondary"
                          }`}
                        >
                          #{r.id.slice(0, 6)} • {r.surge_multiplier}x {r.traffic_profile} ({r.verdict})
                        </button>
                      );
                    })}
                  </div>
                )}

                {liveRun ? (
                  <div className="flex flex-col gap-3">
                    <div
                      className={`rounded border p-3 flex flex-wrap items-center justify-between gap-2 ${
                        liveRun.verdict === "KEEP"
                          ? "border-emerald-300 bg-emerald-50/40"
                          : liveRun.verdict === "ROLLBACK"
                          ? "border-red-300 bg-red-50/50"
                          : "border-primary/30 bg-primary/5"
                      }`}
                    >
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs font-bold uppercase px-2 py-0.5 rounded bg-surface-container-lowest border border-outline-variant">
                            {liveRun.verdict}
                          </span>
                          <strong className="font-headline text-sm text-on-surface">
                            Run #{liveRun.id} ({liveRun.driver_mode} • {liveRun.surge_multiplier}x{" "}
                            {liveRun.traffic_profile})
                          </strong>
                        </div>
                        <p className="font-body text-xs text-on-surface-variant mt-1">
                          {liveRun.verdict_reason ||
                            `Stage: ${liveRun.current_stage} (${liveRun.progress_pct}%)`}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setQueuedPrompt({
                            id: Date.now(),
                            text: `Analyze Flow Studio Run #${liveRun.id} (${liveRun.verdict}) on ${liveRun.plan_tier}: p95=${liveRun.actual_p95_ms}ms vs ${liveRun.sla_target_ms}ms SLA, ${liveRun.achieved_rps} RPS, ${liveRun.error_rate_pct}% errors, ${liveRun.pods_peak} peak pods. Explain what happened across the architecture.`,
                          })
                        }
                        className="px-3 py-1.5 rounded-sm bg-secondary text-white font-body text-[11px]"
                      >
                        Explain Report in AI Chat
                      </button>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono text-xs">
                      <div className="rounded border border-outline-variant bg-surface-container-low/50 p-2.5">
                        <span className="text-[10px] text-on-surface-variant block">
                          Response Speed (p95)
                        </span>
                        <strong className="text-sm text-on-surface">
                          {liveRun.actual_p95_ms} ms
                        </strong>
                      </div>
                      <div className="rounded border border-outline-variant bg-surface-container-low/50 p-2.5">
                        <span className="text-[10px] text-on-surface-variant block">
                          Measured Traffic
                        </span>
                        <strong className="text-sm text-on-surface">
                          {liveRun.achieved_rps} RPS
                        </strong>
                      </div>
                      <div className="rounded border border-outline-variant bg-surface-container-low/50 p-2.5">
                        <span className="text-[10px] text-on-surface-variant block">
                          Error Rate / OOMs
                        </span>
                        <strong className="text-sm text-on-surface">
                          {liveRun.error_rate_pct}% • {liveRun.oom_kills} OOM
                        </strong>
                      </div>
                      <div className="rounded border border-outline-variant bg-surface-container-low/50 p-2.5">
                        <span className="text-[10px] text-on-surface-variant block">
                          Active Pods Peak
                        </span>
                        <strong className="text-sm text-on-surface">
                          {liveRun.pods_peak} pods
                        </strong>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="rounded border border-dashed border-outline-variant p-5 text-center font-body text-sm text-on-surface-variant">
                    Click <strong>Run Live Flow Test</strong> above (or ask AI Copilot) to watch
                    real traffic flow through this workflow and generate a report here.
                  </div>
                )}
              </>
            )}

            {activeBottomTab === "routes" && (
              graph && graph.discovered_routes.length > 0 ? (
                <div className="overflow-x-auto max-h-64">
                  <table className="w-full text-left border-collapse font-mono text-[11px]">
                    <thead>
                      <tr className="border-b border-outline-variant bg-surface-container-low text-on-surface-variant">
                        <th className="py-1.5 px-2.5">Method</th>
                        <th className="py-1.5 px-2.5">Endpoint Path</th>
                        <th className="py-1.5 px-2.5">Source File</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-outline-variant/60">
                      {graph.discovered_routes.map((r, idx) => (
                        <tr key={`${r.method}-${r.path}-${idx}`}>
                          <td className="py-1.5 px-2.5 font-semibold text-primary">{r.method}</td>
                          <td className="py-1.5 px-2.5 text-on-surface">{r.path}</td>
                          <td className="py-1.5 px-2.5 text-on-surface-variant">{r.source_file}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="font-body text-xs text-on-surface-variant">
                  No explicit HTTP routes parsed from uploaded source files (check Dockerfile / main entrypoint).
                </p>
              )
            )}

            {activeBottomTab === "env" && (
              graph && graph.env_vars.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {graph.env_vars.map((v) => (
                    <span
                      key={v}
                      className="px-2.5 py-1 rounded border border-outline-variant bg-surface-container-low font-mono text-[11px] text-on-surface"
                    >
                      {v}
                    </span>
                  ))}
                </div>
              ) : (
                <p className="font-body text-xs text-on-surface-variant">
                  No environment variable references detected in uploaded workspace files.
                </p>
              )
            )}

            {activeBottomTab === "mermaid" && graph && (
              <div className="flex flex-col gap-2">
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={async () => {
                      await navigator.clipboard.writeText(graph.mermaid_diagram);
                      setCopiedMermaid(true);
                      window.setTimeout(() => setCopiedMermaid(false), 1800);
                    }}
                    className="px-2.5 py-1 rounded-sm border border-outline-variant bg-surface-container-low font-mono text-[11px]"
                  >
                    {copiedMermaid ? "Copied ✓" : "Copy Mermaid Diagram"}
                  </button>
                </div>
                <pre className="rounded border border-outline-variant bg-surface-container-low p-3 font-mono text-[11px] text-on-surface overflow-x-auto">
                  {graph.mermaid_diagram}
                </pre>
              </div>
            )}
          </section>
        </div>

        {/* Right Side: Live AI Copilot Ops-Agent (hidden when workflow expanded full width) */}
        {!expandCanvas && (
          <CopilotPanel
            project={project}
            analysis={analysis}
            selectedPlan={activePlan}
            multiplier={surgeMultiplier}
            budgetCap={project?.sla?.monthly_budget_usd || 40}
            finopsReport={finopsReport}
            queuedPrompt={queuedPrompt}
            pushedNotification={pushedNotice}
            onImportPlan={(plan) => setActivePlan(plan)}
            onExecuteAction={handleCopilotAction}
            customClassName="lg:col-span-3 bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-md flex flex-col gap-gutter-sm lg:sticky lg:top-[76px] lg:h-[calc(100vh-96px)]"
          />
        )}
      </main>
    </div>
  );
}

export default function ArchitecturePage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-surface flex items-center justify-center font-body text-body-md text-on-surface-variant">
          Loading Architecture Flow Studio...
        </div>
      }
    >
      <ArchitectureStudioContent />
    </Suspense>
  );
}
