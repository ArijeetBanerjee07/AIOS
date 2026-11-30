"""Schemas for project intake and workload specification."""

from datetime import datetime, timezone
from pydantic import BaseModel, Field


class WorkloadProfile(BaseModel):
    """Resource and traffic parameters for a service."""

    cpu_millicores: int = Field(default=500, ge=50, description="Requested CPU per replica in millicores")
    memory_mb: int = Field(default=512, ge=64, description="Requested memory per replica in MB")
    replicas: int = Field(default=2, ge=1, le=100, description="Current replica count")
    avg_cpu_utilization: float = Field(default=35.0, ge=0.0, le=100.0, description="Observed average CPU %")
    avg_memory_utilization: float = Field(default=45.0, ge=0.0, le=100.0, description="Observed average memory %")
    requests_per_second: float = Field(default=120.0, ge=0.1, description="Current average RPS")
    p95_latency_ms: float = Field(default=140.0, ge=1.0, description="Observed P95 latency in ms")


class SLATarget(BaseModel):
    """SLA and budget constraints."""

    max_p95_latency_ms: float = Field(default=250.0, ge=1.0)
    target_availability: float = Field(default=99.9, ge=90.0, le=100.0)
    monthly_budget_usd: float = Field(default=150.0, ge=1.0)


class ProjectCreate(BaseModel):
    """Request payload to register a project/service in AIOS."""

    name: str = Field(..., min_length=2, max_length=80, examples=["checkout-api"])
    docker_image: str = Field(default="nginx:alpine", examples=["ghcr.io/org/checkout-api:v1.2"])
    namespace: str = Field(default="default", min_length=1, max_length=63)
    workload: WorkloadProfile = Field(default_factory=WorkloadProfile)
    sla: SLATarget = Field(default_factory=SLATarget)


class ProjectRecord(ProjectCreate):
    """Stored project representation."""

    id: str
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
