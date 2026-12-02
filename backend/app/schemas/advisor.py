"""Schemas for AI Cloud Advisor multi-plan optimization, forecasting, and What-If simulation."""

from typing import Literal
from pydantic import BaseModel, Field

from app.schemas.project import SLATarget, WorkloadProfile


class ForecastPoint(BaseModel):
    """Single point on the 24h workload forecast curve."""

    time_label: str
    predicted_rps: float
    lower_rps: float
    upper_rps: float
    cpu_pct: float


class AdvisorAnalyzeRequest(BaseModel):
    """Request payload to analyze a workload and generate optimization plans."""

    project_id: str | None = Field(default=None, description="Optional existing project ID")
    service_name: str = Field(default="sample-service", min_length=2, max_length=80)
    workload: WorkloadProfile = Field(default_factory=WorkloadProfile)
    sla: SLATarget = Field(default_factory=SLATarget)
    detected_stack: list[str] = Field(default_factory=list)


class WhatIfRequest(AdvisorAnalyzeRequest):
    """What-If simulation request with traffic and constraint overrides."""

    traffic_multiplier: float = Field(default=2.0, ge=0.1, le=20.0, description="Simulate e.g. 2x traffic")
    budget_override_usd: float | None = Field(default=None, ge=1.0)
    max_latency_override_ms: float | None = Field(default=None, ge=1.0)


class ProjectWhatIfRequest(BaseModel):
    """Lightweight What-If payload when simulating against a stored Neon DB project."""

    traffic_multiplier: float = Field(default=1.5, ge=0.25, le=20.0)
    budget_override_usd: float | None = Field(default=None, ge=1.0)
    max_latency_override_ms: float | None = Field(default=None, ge=1.0)


class OptimizationPlan(BaseModel):
    """Single candidate infrastructure plan."""

    tier: Literal["Economy", "Balanced", "Performance"]
    cpu_millicores: int
    memory_mb: int
    min_replicas: int
    max_replicas: int
    estimated_monthly_cost_usd: float
    savings_pct: float = Field(default=0.0, description="Percentage cost delta vs baseline (negative = savings)")
    estimated_p95_latency_ms: float
    sla_risk: Literal["Low", "Medium", "High"]
    cloud_sku: str = Field(default="AWS t4g.medium / GCP e2-medium")
    score: float = Field(description="Weighted multi-objective score (0-100)")
    rationale: str


class AdvisorAnalyzeResponse(BaseModel):
    """Response containing baseline cost, waste detection, forecast series, and 3 candidate plans."""

    project_id: str | None = None
    service_name: str
    detected_stack: list[str] = Field(default_factory=list)
    baseline_monthly_cost_usd: float
    over_provisioned: bool
    over_provisioned_pct: float = 0.0
    predicted_peak_rps: float = 120.0
    forecast_confidence: float = 88.0
    sla_target_ms: float = 250.0
    metrics_source: str = Field(default="stack-inferred", description="'uploaded-metrics' or 'stack-inferred'")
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
