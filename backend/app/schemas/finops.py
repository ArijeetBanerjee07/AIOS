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
    """Sandbox-measured pod tuning derived from the latest live Sandbox telemetry."""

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

    needs_change: bool = False
    ram_slack_pct: float = 0.0
    cpu_slack_pct: float = 0.0
    monthly_savings_usd: float = 0.0
    annual_savings_usd: float = 0.0
    summary: str


class FinopsAiReview(BaseModel):
    """Plain-English AI Verdict, production expectation, problem analysis, and manifest fix plan."""

    powered_by: str = "Telemetry Analyzer"
    is_llm_generated: bool = False
    verdict_badge: str
    headline: str
    what_to_expect: str
    spec_explanation: str
    problems_and_next_steps: list[str] = Field(default_factory=list)
    fix_summary: str
    generated_at: str


class FinopsAiReviewRequest(BaseModel):
    auto_fix: bool = False
    cost_center: str = Field(default="aios-platform", min_length=2, max_length=64)
    environment: str = Field(default="production", min_length=2, max_length=32)
    keda_enabled: bool | None = None


class GuardrailCheckItem(BaseModel):
    id: str
    category: Literal["Reliability", "Security", "FinOps"]
    rule: str
    passed: bool
    fixable: bool = False
    detail: str


class FinopsFixCheckRequest(BaseModel):
    rule_id: str = Field(default="all", description="Specific check ID ('pdb', 'non_root', 'resource_quota', 'finops_labels') or 'all'")
    enable: bool = True
    cost_center: str = Field(default="aios-platform", min_length=2, max_length=64)
    environment: str = Field(default="production", min_length=2, max_length=32)
    keda_enabled: bool | None = None


class PreviousPlanSnapshot(BaseModel):
    tier: str
    cpu_millicores: int
    memory_mb: int
    min_replicas: int
    max_replicas: int
    monthly_cost_usd: float
    source_label: str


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
    fixed_rules: list[str] = Field(default_factory=list)
    cost_center: str = "aios-platform"
    environment: str = "production"
    previous_plan: PreviousPlanSnapshot | None = None

    node_options: list[NodeVmOption] = Field(default_factory=list)
    karpenter_nodepool_yaml: str
    rightsizing: RightsizingRecommendation
    readiness_score: int
    guardrails: list[GuardrailCheckItem] = Field(default_factory=list)
    deployment_yaml: str = ""
    pdb_yaml: str
    resource_quota_yaml: str
    unit_economics: UnitEconomicsSummary
    keda: KedaComparison
    ai_review: FinopsAiReview | None = None


class FinopsHardenRequest(BaseModel):
    hardened: bool = True
    keda_enabled: bool = False
    cost_center: str = Field(default="aios-platform", min_length=2, max_length=64)
    environment: str = Field(default="production", min_length=2, max_length=32)
