"""SQLAlchemy ORM models for AIOS Module 1 (Project Workspace & Intake)."""

from datetime import datetime, timezone
import uuid
from sqlalchemy import Column, DateTime, Float, ForeignKey, Integer, String, Text
from sqlalchemy.orm import relationship

from app.db.session import Base


def generate_uuid() -> str:
    return str(uuid.uuid4())[:8]


class Project(Base):
    """Registered containerized application or service in AIOS."""

    __tablename__ = "projects"

    id = Column(String(36), primary_key=True, default=generate_uuid)
    name = Column(String(80), nullable=False, index=True)
    namespace = Column(String(63), nullable=False, default="default")
    docker_image = Column(String(255), nullable=True)
    project_url = Column(String(512), nullable=True)
    source_type = Column(String(32), nullable=False, default="zip_upload")
    archive_filename = Column(String(255), nullable=True)
    archive_path = Column(String(512), nullable=True)
    description = Column(Text, nullable=True)
    context_data = Column(Text, nullable=True)

    created_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)
    updated_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc))

    workload = relationship("WorkloadProfileModel", back_populates="project", uselist=False, cascade="all, delete-orphan")
    sla = relationship("SLATargetModel", back_populates="project", uselist=False, cascade="all, delete-orphan")
    documents = relationship("ProjectDocumentModel", back_populates="project", cascade="all, delete-orphan")
    saved_plans = relationship("SavedPlanModel", back_populates="project", cascade="all, delete-orphan")
    sandbox_runs = relationship("SandboxRunModel", back_populates="project", cascade="all, delete-orphan")
    finops_policy = relationship("FinopsPolicyModel", back_populates="project", uselist=False, cascade="all, delete-orphan")


class WorkloadProfileModel(Base):
    """Resource allocations and observed metrics for the application."""

    __tablename__ = "workload_profiles"

    id = Column(Integer, primary_key=True, autoincrement=True)
    project_id = Column(String(36), ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, unique=True)

    cpu_millicores = Column(Integer, default=500, nullable=False)
    memory_mb = Column(Integer, default=512, nullable=False)
    replicas = Column(Integer, default=2, nullable=False)
    avg_cpu_utilization = Column(Float, default=35.0, nullable=False)
    avg_memory_utilization = Column(Float, default=45.0, nullable=False)
    requests_per_second = Column(Float, default=120.0, nullable=False)
    p95_latency_ms = Column(Float, default=140.0, nullable=False)

    project = relationship("Project", back_populates="workload")


class SLATargetModel(Base):
    """SLA, latency constraints, and monthly budget limits."""

    __tablename__ = "sla_targets"

    id = Column(Integer, primary_key=True, autoincrement=True)
    project_id = Column(String(36), ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, unique=True)

    max_p95_latency_ms = Column(Float, default=250.0, nullable=False)
    target_availability = Column(Float, default=99.9, nullable=False)
    monthly_budget_usd = Column(Float, default=150.0, nullable=False)

    project = relationship("Project", back_populates="sla")


class ProjectDocumentModel(Base):
    """Attached project files (zip files, manifests, PDFs, policies)."""

    __tablename__ = "project_documents"

    id = Column(String(36), primary_key=True, default=generate_uuid)
    project_id = Column(String(36), ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True)

    filename = Column(String(255), nullable=False)
    file_type = Column(String(32), nullable=False)
    file_size_bytes = Column(Integer, default=0, nullable=False)
    file_path = Column(String(512), nullable=False)
    uploaded_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)

    project = relationship("Project", back_populates="documents")


class SavedPlanModel(Base):
    """Persisted user-selected or AI-imported optimization plans in Neon PostgreSQL."""

    __tablename__ = "saved_plans"

    id = Column(String(36), primary_key=True, default=generate_uuid)
    project_id = Column(String(36), ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True)

    tier = Column(String(64), nullable=False)
    cloud_provider = Column(String(32), nullable=False, default="aws")
    source = Column(String(32), nullable=False, default="advisor")  # 'advisor' or 'copilot_import'
    plan_json = Column(Text, nullable=False)
    base_rps = Column(Float, default=100.0, nullable=False)
    budget_cap_usd = Column(Float, default=40.0, nullable=False)
    is_active = Column(Integer, default=1, nullable=False)  # 1 = currently selected plan
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)

    project = relationship("Project", back_populates="saved_plans")


class CloudPricingCacheModel(Base):
    """24h TTL cache for live cloud provider pricing fetched into Neon PostgreSQL."""

    __tablename__ = "cloud_pricing_cache"

    provider = Column(String(32), primary_key=True)
    payload_json = Column(Text, nullable=False)
    is_live = Column(Integer, default=0, nullable=False)
    fetched_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)


class SandboxRunModel(Base):
    """Kubernetes Sandbox execution, live telemetry, A/B comparison & verdict persisted in Neon DB."""

    __tablename__ = "sandbox_runs"

    id = Column(String(36), primary_key=True, default=generate_uuid)
    project_id = Column(String(36), ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True)
    saved_plan_id = Column(String(36), nullable=True)

    plan_tier = Column(String(64), nullable=False)
    cloud_provider = Column(String(32), nullable=False, default="aws")
    driver_mode = Column(String(32), nullable=False, default="simulator")
    container_source = Column(String(32), nullable=False, default="workload_twin")
    traffic_profile = Column(String(32), nullable=False, default="ramp")
    surge_multiplier = Column(Float, default=2.0, nullable=False)
    duration_seconds = Column(Integer, default=15, nullable=False)
    compare_baseline = Column(Integer, default=1, nullable=False)

    status = Column(String(32), nullable=False, default="queued")
    progress_pct = Column(Integer, default=0, nullable=False)
    safety_gate_passed = Column(Integer, default=1, nullable=False)
    verdict = Column(String(32), nullable=False, default="PENDING")
    verdict_reason = Column(Text, nullable=True)

    result_json = Column(Text, nullable=False, default="{}")
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)
    completed_at = Column(DateTime(timezone=True), nullable=True)

    project = relationship("Project", back_populates="sandbox_runs")


class FinopsPolicyModel(Base):
    """Persisted Production FinOps hardening, KEDA toggle, and guardrail state per project."""

    __tablename__ = "finops_policies"

    project_id = Column(String(36), ForeignKey("projects.id", ondelete="CASCADE"), primary_key=True)
    hardened = Column(Integer, default=0, nullable=False)
    keda_enabled = Column(Integer, default=0, nullable=False)
    cost_center = Column(String(64), default="aios-platform", nullable=False)
    environment = Column(String(32), default="production", nullable=False)
    fixed_rules_json = Column(Text, nullable=True)
    ai_review_json = Column(Text, nullable=True)
    greenops_enabled = Column(Integer, default=0, nullable=False)
    greenops_region = Column(String(64), default="", nullable=False)
    updated_at = Column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)

    project = relationship("Project", back_populates="finops_policy")
