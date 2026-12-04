"""Pydantic schemas for Tab 4: Validate & Export (live K8s dry-run, Dockerfile/secret scan, Helm/CI/Audit export)."""

from typing import Literal
from pydantic import BaseModel, Field


class ValidationCheckItem(BaseModel):
    id: str
    section: Literal["gate", "kubernetes", "dockerfile"]
    title: str
    status: Literal["pass", "warning", "fail"]
    summary: str
    detail: str
    ai_fix_prompt: str | None = None


class ManifestDryRunResult(BaseModel):
    filename: str
    kind: str
    resource_name: str
    status: Literal["valid", "warning", "error"]
    message: str


class K8sDryRunReport(BaseModel):
    mode: Literal["server-dry-run", "client-dry-run", "yaml-schema"]
    cluster_reachable: bool = False
    passed: bool = True
    command: str
    raw_output: str
    manifests: list[ManifestDryRunResult] = Field(default_factory=list)


class ExportFileItem(BaseModel):
    path: str
    category: Literal["k8s", "helm", "ci", "docker", "docs"]
    label: str
    content: str


class HandoffChecklistItem(BaseModel):
    id: str
    title: str
    description: str
    example: str


class GreenOpsRegionOption(BaseModel):
    region_code: str
    region_label: str
    carbon_gco2_per_kwh: int
    energy_source: str


class GreenOpsConfig(BaseModel):
    enabled: bool = False
    selected_region: str
    baseline_region: str
    selected_carbon_gco2_per_kwh: int
    baseline_carbon_gco2_per_kwh: int
    monthly_kwh_est: float
    monthly_co2_kg_baseline: float
    monthly_co2_kg_selected: float
    co2_reduction_pct: float
    annual_co2_saved_kg: float
    available_regions: list[GreenOpsRegionOption] = Field(default_factory=list)


class GreenOpsUpdateRequest(BaseModel):
    enabled: bool = True
    region_code: str = Field(default="", max_length=64)


class ExportReportResponse(BaseModel):
    project_id: str
    project_name: str
    cloud_provider: str
    plan_tier: str
    validated_at: str
    overall_status: Literal["ready", "warnings", "blocked"]
    readiness_score: int
    pass_count: int
    warning_count: int
    fail_count: int

    gate_checks: list[ValidationCheckItem] = Field(default_factory=list)
    dockerfile_checks: list[ValidationCheckItem] = Field(default_factory=list)
    k8s_dry_run: K8sDryRunReport
    greenops: GreenOpsConfig

    export_files: list[ExportFileItem] = Field(default_factory=list)
    handoff_checklist: list[HandoffChecklistItem] = Field(default_factory=list)
    release_report_md: str
    audit_report_html: str
    deploy_guide_md: str
