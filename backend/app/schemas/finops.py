"""Pydantic schemas for Production FinOps & Guardrails (Node Bin-Packing, Rightsizing, Audit, KEDA, Unit Economics)."""

from typing import Literal
from pydantic import BaseModel, Field


class NodeVmOption(BaseModel):
    """Concrete cloud VM sizing & bin-packing result grounded in provider pricing."""

    sku_name: str
    vcpu: float
    memory_gb: float
    monthly_node_cost_usd: float
    nodes_needed_min: int
    nodes_needed_peak: int
    total_monthly_cost_min_usd: float
    total_monthly_cost_peak_usd: float
    pods_per_node: int
    cpu_pack_pct: float
    ram_pack_pct: float
    ha_warning: str | None = None
    recommended: bool = False


class RightsizingRecommendation(BaseModel):
    """Empirical pod rightsizing derived strictly from measured Neon DB Sandbox telemetry."""

    has_sandbox_telemetry: bool = False
    source_run_id: str | None = None
    source_run_driver: str | None = None
    measured_p95_ms: float | None = None
    measured_cpu_pct: float | None = None
    measured_ram_mb: float | None = None

    current_cpu_millicores: int
    current_memory_mb: int
    current_min_replicas: int
    current_max_replicas: int
    current_monthly_cost_usd: float

    recommended_cpu_millicores: int
    recommended_memory_mb: int
    recommended_min_replicas: int
    recommended_max_replicas: int
    recommended_monthly_cost_usd: float

    ram_slack_pct: float = 0.0
    cpu_slack_pct: float = 0.0
    monthly_savings_usd: float = 0.0
    annual_savings_usd: float = 0.0
    summary: str


class GuardrailCheckItem(BaseModel):
    id: str
    category: Literal["Reliability", "Security", "FinOps"]
    rule: str
    passed: bool
    detail: str


class UnitEconomicsSummary(BaseModel):
    """Real business unit economics computed from base RPS and node/pod costs."""

    monthly_requests_millions: float
    baseline_cost_per_million_usd: float
    plan_cost_per_million_usd: float
    vm_node_cost_per_million_usd: float
    annual_savings_vs_baseline_usd: float
    waste_reduction_pct: float


class KedaComparison(BaseModel):
    """Comparison of always-on HPA vs event/HTTP KEDA scale-to-zero for non-critical windows."""

    enabled: bool = False
    always_on_monthly_usd: float
    keda_offpeak_monthly_usd: float
    estimated_offpeak_savings_pct: float
    keda_scaledobject_yaml: str


class FinopsReportResponse(BaseModel):
    """Complete Production FinOps & Guardrails payload for a project."""

    project_id: str
    project_name: str
    cloud_provider: str
    pricing_source: str
    plan_tier: str
    base_rps: float
    sla_target_ms: float

    hardened: bool = False
    cost_center: str = "aios-platform"
    environment: str = "production"

    node_options: list[NodeVmOption] = Field(default_factory=list)
    karpenter_nodepool_yaml: str
    rightsizing: RightsizingRecommendation
    readiness_score: int
    guardrails: list[GuardrailCheckItem] = Field(default_factory=list)
    pdb_yaml: str
    resource_quota_yaml: str
    unit_economics: UnitEconomicsSummary
    keda: KedaComparison


class FinopsHardenRequest(BaseModel):
    hardened: bool = True
    keda_enabled: bool = False
    cost_center: str = Field(default="aios-platform", min_length=2, max_length=64)
    environment: str = Field(default="production", min_length=2, max_length=32)
