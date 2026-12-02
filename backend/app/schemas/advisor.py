"""Schemas for AI Cloud Advisor multi-plan optimization, multi-cloud pricing, and saved plans."""

from datetime import datetime
from typing import Literal
from pydantic import BaseModel, Field

from app.schemas.project import SLATarget, WorkloadProfile

CloudProvider = Literal["aws", "gcp", "azure", "digitalocean"]


class ForecastPoint(BaseModel):
    """Single scenario point on the What-If Load vs. Plan Capacity curve."""

    time_label: str
    multiplier: float = 1.0
    predicted_rps: float
    lower_rps: float
    upper_rps: float
    economy_cap_rps: float = 120.0
    balanced_cap_rps: float = 240.0
    performance_cap_rps: float = 450.0
    cpu_pct: float = 40.0


class AdvisorAnalyzeRequest(BaseModel):
    """Request payload to analyze a workload and generate optimization plans."""

    project_id: str | None = Field(default=None, description="Optional existing project ID")
    service_name: str = Field(default="sample-service", min_length=2, max_length=80)
    workload: WorkloadProfile = Field(default_factory=WorkloadProfile)
    sla: SLATarget = Field(default_factory=SLATarget)
    detected_stack: list[str] = Field(default_factory=list)
    cloud_provider: CloudProvider = Field(default="aws")
    use_spot: bool = Field(default=False)
    include_control_plane: bool = Field(default=False)


class WhatIfRequest(AdvisorAnalyzeRequest):
    """What-If simulation request with traffic and constraint overrides."""

    traffic_multiplier: float = Field(default=2.0, ge=0.1, le=20.0, description="Simulate e.g. 2x traffic")
    base_rps_override: float | None = Field(default=None, ge=1.0)
    budget_override_usd: float | None = Field(default=None, ge=1.0)
    max_latency_override_ms: float | None = Field(default=None, ge=1.0)


class ProjectWhatIfRequest(BaseModel):
    """Lightweight What-If payload when simulating against a stored Neon DB project."""

    traffic_multiplier: float = Field(default=1.0, ge=0.25, le=20.0)
    base_rps_override: float | None = Field(default=None, ge=1.0)
    budget_override_usd: float | None = Field(default=None, ge=1.0)
    max_latency_override_ms: float | None = Field(default=None, ge=1.0)
    cloud_provider: CloudProvider = Field(default="aws")
    use_spot: bool = Field(default=False)
    include_control_plane: bool = Field(default=False)


class OptimizationPlan(BaseModel):
    """Single candidate infrastructure plan."""

    tier: str = Field(description="'Economy', 'Balanced', 'Performance', or custom AI tier name")
    cpu_millicores: int
    memory_mb: int
    min_replicas: int
    max_replicas: int
    estimated_monthly_cost_usd: float
    savings_pct: float = Field(default=0.0, description="Percentage cost delta vs baseline (negative = savings)")
    estimated_p95_latency_ms: float
    max_supported_rps: float = Field(default=150.0, description="Peak RPS this plan can sustain within SLA")
    within_budget: bool = True
    viable: bool = True
    status_label: str = "Fits Budget"
    rejection_reason: str | None = None
    sla_risk: Literal["Low", "Medium", "High"]
    cloud_sku: str = Field(default="AWS t4g.small")
    score: float = Field(description="Weighted multi-objective score (0-100)")
    rationale: str


class AdvisorAnalyzeResponse(BaseModel):
    """Response containing baseline cost, waste detection, load curve, and 3 candidate plans."""

    project_id: str | None = None
    service_name: str
    cloud_provider: CloudProvider = "aws"
    use_spot: bool = False
    spot_supported: bool = True
    include_control_plane: bool = False
    control_plane_cost_usd: float = 0.0
    control_plane_label: str = "Managed EKS Control Plane (+$73/mo)"
    pricing_source: str = "Verified 2026 List Rates"
    pricing_is_live: bool = False
    pricing_fetched_at: str | None = None
    provider_note: str = "AWS EKS ($73/mo control plane optional; worker nodes billed per vCPU/RAM)"
    detected_stack: list[str] = Field(default_factory=list)
    base_rps: float = 100.0
    baseline_monthly_cost_usd: float
    over_provisioned: bool
    over_provisioned_pct: float = 0.0
    predicted_peak_rps: float = 100.0
    forecast_confidence: float = 88.0
    sla_target_ms: float = 250.0
    monthly_budget_usd: float = 100.0
    metrics_source: str = Field(default="user-input", description="'uploaded-metrics' or 'user-input'")
    findings: list[str]
    forecast_series: list[ForecastPoint] = Field(default_factory=list)
    plans: list[OptimizationPlan]


class MetricsUploadResponse(BaseModel):
    """Summary returned after parsing uploaded CSV/JSON workload history."""

    project_id: str
    rows_parsed: int
    avg_cpu_utilization: float
    avg_memory_utilization: float
    avg_rps: float
    peak_rps: float
    p95_latency_ms: float
    forecast_confidence: float
    analysis: AdvisorAnalyzeResponse


class SavedPlanCreate(BaseModel):
    """Payload to persist a selected or AI-imported plan into Neon PostgreSQL."""

    cloud_provider: CloudProvider = "aws"
    source: Literal["advisor", "copilot_import"] = "advisor"
    base_rps: float = 100.0
    budget_cap_usd: float = 40.0
    plan: OptimizationPlan


class SavedPlanRecord(BaseModel):
    """Persisted plan returned from Neon PostgreSQL."""

    id: str
    project_id: str
    tier: str
    cloud_provider: str
    source: str
    base_rps: float
    budget_cap_usd: float
    is_active: bool
    plan: OptimizationPlan
    created_at: datetime
