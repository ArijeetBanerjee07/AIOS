"""Pydantic schemas for Auto-Generated System Architecture & Live Flow Studio."""

from typing import Literal
from pydantic import BaseModel, Field


class ArchRouteItem(BaseModel):
    method: str
    path: str
    source_file: str


class ArchNode(BaseModel):
    id: str
    label: str
    subtitle: str
    category: Literal["client", "gateway", "compute", "autoscaler", "data", "ai", "security"]
    status: str = "ready"
    metrics_badge: str = ""
    details: list[str] = Field(default_factory=list)
    files: list[str] = Field(default_factory=list)


class ArchEdge(BaseModel):
    id: str
    source: str
    target: str
    label: str
    protocol: str = "HTTP"
    animated: bool = True


class ArchitectureGraphResponse(BaseModel):
    project_id: str
    project_name: str
    cloud_provider: str
    plan_tier: str
    base_rps: float
    sla_target_ms: float
    cpu_millicores: int
    memory_mb: int
    min_replicas: int
    max_replicas: int
    monthly_cost_usd: float
    hardened: bool = False
    greenops_region: str = ""

    scanned_files_count: int = 0
    detected_stack: list[str] = Field(default_factory=list)
    discovered_routes: list[ArchRouteItem] = Field(default_factory=list)
    env_vars: list[str] = Field(default_factory=list)
    nodes: list[ArchNode] = Field(default_factory=list)
    edges: list[ArchEdge] = Field(default_factory=list)
    mermaid_diagram: str
    latest_run_id: str | None = None
    latest_run_verdict: str | None = None
    latest_run_p95_ms: float | None = None
