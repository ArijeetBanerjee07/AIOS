"""Pydantic schemas for Kubernetes Sandbox preflight, manifests, live telemetry, A/B duel, and run history."""

from datetime import datetime
from typing import Literal
from pydantic import BaseModel, Field

DriverMode = Literal["kubernetes", "docker", "simulator"]
ContainerSource = Literal["auto", "project_image", "auto_dockerfile", "workload_twin"]
TrafficProfile = Literal["steady", "ramp", "burst"]


class SandboxPreflightResponse(BaseModel):
    """Environment readiness report separating Docker Engine, Kubernetes cluster, and container source."""

    docker_running: bool = False
    docker_version: str | None = None
    docker_message: str = ""
    k8s_ready: bool = False
    k8s_context: str | None = None
    k8s_message: str = ""
    metrics_server_ready: bool = False
    metrics_server_message: str = ""
    detected_dockerfile_path: str | None = None
    project_docker_image: str | None = None
    detected_stack: list[str] = Field(default_factory=list)
    recommended_container_source: ContainerSource = "workload_twin"
    recommended_driver: DriverMode = "simulator"
    setup_steps: list[str] = Field(default_factory=list)


class SandboxBundleResponse(BaseModel):
    """Complete compiled Kubernetes YAML + Dockerfile bundle for a project's active plan."""

    project_id: str
    plan_tier: str
    sandbox_namespace: str
    container_image_name: str
    dockerfile_source: Literal["repository", "synthesized"]
    hardened: bool = False
    keda_enabled: bool = False
    cost_center: str = "aios-platform"
    environment: str = "production"
    namespace_yaml: str
    deployment_yaml: str
    hpa_yaml: str
    service_yaml: str
    pdb_yaml: str = ""
    resource_quota_yaml: str = ""
    keda_yaml: str = ""
    dockerfile: str


class SafetyCheckItem(BaseModel):
    rule: str
    passed: bool
    detail: str


class PodStateItem(BaseModel):
    name: str
    status: Literal["Pending", "Running", "Scaling", "OOMKilled", "Terminated", "Error"]
    cpu_pct: float = 0.0
    memory_mb: float = 0.0
    restarts: int = 0
    pod_ip: str | None = None
    node_name: str | None = None
    role: Literal["candidate", "baseline"] = "candidate"


class ClusterProofData(BaseModel):
    """Direct evidence captured from Kubernetes (kubectl) & in-cluster Load Generator Pod."""

    namespace: str
    target_service_dns: str
    loadgen_pod: str | None = None
    total_requests_sent: int = 0
    http_200_count: int = 0
    http_error_count: int = 0
    kubectl_events: list[str] = Field(default_factory=list)
    note: str = ""


class TelemetryPoint(BaseModel):
    elapsed_sec: int
    target_rps: float
    achieved_rps: float
    predicted_p95_ms: float
    actual_p95_ms: float
    error_rate_pct: float
    pods_active: int
    avg_cpu_pct: float


class ABComparisonResult(BaseModel):
    """Side-by-side Baseline vs Candidate sandbox validation scorecard."""

    baseline_tier: str = "Unoptimized Baseline"
    baseline_monthly_cost_usd: float
    baseline_cpu_millicores: int
    baseline_memory_mb: int
    baseline_replicas: int
    baseline_p95_ms: float
    baseline_error_pct: float

    candidate_tier: str
    candidate_monthly_cost_usd: float
    candidate_cpu_millicores: int
    candidate_memory_mb: int
    candidate_replicas_peak: int
    candidate_p95_ms: float
    candidate_error_pct: float

    cost_savings_pct: float
    winner: Literal["candidate", "baseline", "tie"]
    summary: str


class SandboxRunCreate(BaseModel):
    """Parameters to launch a Sandbox validation experiment."""

    driver_mode: DriverMode = Field(default="simulator")
    container_source: ContainerSource = Field(default="auto")
    traffic_profile: TrafficProfile = Field(default="ramp")
    surge_multiplier: float = Field(default=2.0, ge=0.5, le=5.0)
    duration_seconds: int = Field(default=15, ge=2, le=60)
    compare_baseline: bool = Field(default=True)
    keep_alive: bool = Field(default=True, description="Keep passing sandbox pods/containers alive to inspect in Docker Desktop")
    # Optional testing speed multiplier / fast interval for automated tests
    fast_mode: bool = Field(default=False)


class SandboxRunRecord(BaseModel):
    """Full Sandbox validation state, live pods, telemetry points, A/B comparison, and verdict."""

    id: str
    project_id: str
    saved_plan_id: str | None = None
    plan_tier: str
    cloud_provider: str
    driver_mode: DriverMode
    container_source: str
    traffic_profile: TrafficProfile
    surge_multiplier: float
    duration_seconds: int
    compare_baseline: bool = True
    keep_alive: bool = True

    status: Literal["queued", "running", "completed", "rolled_back", "aborted", "failed"]
    current_stage: str = "Queued"
    progress_pct: int = 0
    pods_kept_alive: bool = False
    active_namespace: str | None = None
    safety_gate_passed: bool = True
    verdict: Literal["PENDING", "KEEP", "ROLLBACK", "ABORTED"] = "PENDING"
    verdict_reason: str | None = None

    predicted_p95_ms: float = 0.0
    actual_p50_ms: float = 0.0
    actual_p95_ms: float = 0.0
    actual_p99_ms: float = 0.0
    achieved_rps: float = 0.0
    error_rate_pct: float = 0.0
    pods_peak: int = 1
    oom_kills: int = 0
    sla_target_ms: float = 250.0
    base_rps: float = 100.0

    safety_checks: list[SafetyCheckItem] = Field(default_factory=list)
    live_pods: list[PodStateItem] = Field(default_factory=list)
    timeline: list[TelemetryPoint] = Field(default_factory=list)
    ab_comparison: ABComparisonResult | None = None
    cluster_proof: ClusterProofData | None = None
    logs: list[str] = Field(default_factory=list)

    created_at: datetime
    completed_at: datetime | None = None
