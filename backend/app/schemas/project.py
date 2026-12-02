"""Schemas for project intake, workload specification, and uploaded documents."""

from datetime import datetime, timezone
from typing import Literal
from pydantic import BaseModel, Field


class WorkloadProfile(BaseModel):
    """Resource and traffic parameters for a service (auto-estimated if not provided)."""

    cpu_millicores: int = Field(default=500, ge=50, description="Requested CPU per replica in millicores")
    memory_mb: int = Field(default=512, ge=64, description="Requested memory per replica in MB")
    replicas: int = Field(default=2, ge=1, le=100, description="Replica count")
    avg_cpu_utilization: float = Field(default=35.0, ge=0.0, le=100.0, description="Observed average CPU %")
    avg_memory_utilization: float = Field(default=45.0, ge=0.0, le=100.0, description="Observed average memory %")
    requests_per_second: float = Field(default=100.0, ge=0.1, description="Current average RPS")
    p95_latency_ms: float = Field(default=120.0, ge=1.0, description="Observed P95 latency in ms")


class SLATarget(BaseModel):
    """SLA, latency constraints, and monthly budget limits."""

    max_p95_latency_ms: float = Field(default=250.0, ge=1.0, description="Maximum allowable P95 latency in ms")
    target_availability: float = Field(default=99.9, ge=90.0, le=100.0, description="Target availability SLA %")
    monthly_budget_usd: float = Field(default=100.0, ge=1.0, description="Monthly cloud budget ceiling in USD")


class ProjectDocumentOut(BaseModel):
    """Metadata of an attached project file, zip archive, or document."""

    id: str
    filename: str
    file_type: str
    file_size_bytes: int
    uploaded_at: datetime


class ProjectCreate(BaseModel):
    """Clean request payload to register a project/service in AIOS."""

    name: str = Field(..., min_length=2, max_length=80, examples=["ecommerce-api"])
    project_url: str | None = Field(default=None, examples=["https://github.com/my-org/ecommerce-api"])
    docker_image: str | None = Field(default=None, examples=["nginx:alpine"])
    source_type: Literal["zip_upload", "url", "docker_image", "document"] = Field(default="zip_upload")
    description: str | None = Field(default=None, max_length=5000)
    namespace: str = Field(default="default", min_length=1, max_length=63)
    monthly_budget_usd: float = Field(default=100.0, ge=1.0)
    workload: WorkloadProfile = Field(default_factory=WorkloadProfile)
    sla: SLATarget = Field(default_factory=SLATarget)


class ProjectRecord(BaseModel):
    """Stored project representation with relational data."""

    id: str
    name: str
    namespace: str = "default"
    project_url: str | None = None
    docker_image: str | None = None
    source_type: str = "zip_upload"
    archive_filename: str | None = None
    description: str | None = None
    workload: WorkloadProfile
    sla: SLATarget
    documents: list[ProjectDocumentOut] = Field(default_factory=list)
    context_data: dict | None = None
    created_at: datetime
    updated_at: datetime | None = None
