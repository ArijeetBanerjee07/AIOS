"""Schemas for AI Cloud Advisor multi-plan optimization and What-If simulation."""

from typing import Literal
from pydantic import BaseModel, Field

from app.schemas.project import SLATarget, WorkloadProfile


class AdvisorAnalyzeRequest(BaseModel):
    """Request payload to analyze a workload and generate optimization plans."""

    project_id: str | None = Field(default=None, description="Optional existing project ID")
    service_name: str = Field(default="sample-service", min_length=2, max_length=80)
    workload: WorkloadProfile = Field(default_factory=WorkloadProfile)
    sla: SLATarget = Field(default_factory=SLATarget)


class WhatIfRequest(AdvisorAnalyzeRequest):
    """What-If simulation request with traffic and constraint overrides."""

    traffic_multiplier: float = Field(default=2.0, ge=0.1, le=20.0, description="Simulate e.g. 2x traffic")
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
    estimated_p95_latency_ms: float
    sla_risk: Literal["Low", "Medium", "High"]
    score: float = Field(description="Weighted multi-objective score (0-100)")
    rationale: str


class AdvisorAnalyzeResponse(BaseModel):
    """Response containing baseline cost, waste detection, and 3 candidate plans."""

    service_name: str
    baseline_monthly_cost_usd: float
    over_provisioned: bool
    findings: list[str]
    plans: list[OptimizationPlan]
