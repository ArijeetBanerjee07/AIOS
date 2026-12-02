"""Service layer for Project Workspace & Intake (Neon PostgreSQL + Uploads + Context Agent)."""

from datetime import datetime, timezone
import json
from pathlib import Path
import shutil
from fastapi import HTTPException, UploadFile, status
from sqlalchemy.orm import Session, joinedload

from app.db.models import Project, ProjectDocumentModel, SLATargetModel, WorkloadProfileModel
from app.schemas.project import (
    ProjectCreate,
    ProjectDocumentOut,
    ProjectRecord,
    SLATarget,
    WorkloadProfile,
)
from app.services.context_agent import context_agent

# Upload directory inside backend data
UPLOAD_ROOT = Path(__file__).resolve().parent.parent.parent / "data" / "uploads"


def _model_to_record(project: Project) -> ProjectRecord:
    workload = WorkloadProfile(
        cpu_millicores=project.workload.cpu_millicores,
        memory_mb=project.workload.memory_mb,
        replicas=project.workload.replicas,
        avg_cpu_utilization=project.workload.avg_cpu_utilization,
        avg_memory_utilization=project.workload.avg_memory_utilization,
        requests_per_second=project.workload.requests_per_second,
        p95_latency_ms=project.workload.p95_latency_ms,
    ) if project.workload else WorkloadProfile()

    sla = SLATarget(
        max_p95_latency_ms=project.sla.max_p95_latency_ms,
        target_availability=project.sla.target_availability,
        monthly_budget_usd=project.sla.monthly_budget_usd,
    ) if project.sla else SLATarget()

    docs = [
        ProjectDocumentOut(
            id=d.id,
            filename=d.filename,
            file_type=d.file_type,
            file_size_bytes=d.file_size_bytes,
            uploaded_at=d.uploaded_at,
        )
        for d in (project.documents or [])
    ]

    context_dict = None
    if getattr(project, "context_data", None):
        try:
            context_dict = json.loads(project.context_data)
        except Exception:
            context_dict = None

    return ProjectRecord(
        id=project.id,
        name=project.name,
        namespace=project.namespace,
        project_url=getattr(project, "project_url", None),
        docker_image=project.docker_image,
        source_type=project.source_type,
        archive_filename=project.archive_filename,
        description=project.description,
        workload=workload,
        sla=sla,
        documents=docs,
        context_data=context_dict,
        created_at=project.created_at,
        updated_at=project.updated_at,
    )


def create_project(db: Session, payload: ProjectCreate) -> ProjectRecord:
    """Create a new project record with workload profile and SLA targets in Neon DB."""
    project = Project(
        name=payload.name,
        namespace=payload.namespace,
        project_url=payload.project_url,
        docker_image=payload.docker_image,
        source_type=payload.source_type,
        description=payload.description,
    )
    db.add(project)
    db.flush()

    workload = WorkloadProfileModel(
        project_id=project.id,
        cpu_millicores=payload.workload.cpu_millicores,
        memory_mb=payload.workload.memory_mb,
        replicas=payload.workload.replicas,
        avg_cpu_utilization=payload.workload.avg_cpu_utilization,
        avg_memory_utilization=payload.workload.avg_memory_utilization,
        requests_per_second=payload.workload.requests_per_second,
        p95_latency_ms=payload.workload.p95_latency_ms,
    )
    db.add(workload)

    sla = SLATargetModel(
        project_id=project.id,
        max_p95_latency_ms=payload.sla.max_p95_latency_ms,
        target_availability=payload.sla.target_availability,
        monthly_budget_usd=payload.monthly_budget_usd or payload.sla.monthly_budget_usd,
    )
    db.add(sla)

    db.commit()
    db.refresh(project)
    return _model_to_record(project)


def list_projects(db: Session) -> list[ProjectRecord]:
    """Retrieve all registered projects from Neon DB."""
    projects = (
        db.query(Project)
        .options(
            joinedload(Project.workload),
            joinedload(Project.sla),
            joinedload(Project.documents),
        )
        .order_by(Project.created_at.desc())
        .all()
    )
    return [_model_to_record(p) for p in projects]


def get_project(db: Session, project_id: str) -> ProjectRecord:
    """Retrieve a single project by ID."""
    project = (
        db.query(Project)
        .options(
            joinedload(Project.workload),
            joinedload(Project.sla),
            joinedload(Project.documents),
        )
        .filter(Project.id == project_id)
        .first()
    )
    if not project:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Project '{project_id}' not found")
    return _model_to_record(project)


async def attach_file_to_project(
    db: Session,
    project_id: str,
    file: UploadFile,
    is_source_archive: bool = False,
) -> ProjectRecord:
    """Store an uploaded file (zip source or document) and link it in Neon DB."""
    project = db.query(Project).filter(Project.id == project_id).first()
    if not project:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Project '{project_id}' not found")

    proj_dir = UPLOAD_ROOT / project_id
    proj_dir.mkdir(parents=True, exist_ok=True)

    dest_path = proj_dir / file.filename
    with dest_path.open("wb") as buffer:
        shutil.copyfileobj(file.file, buffer)

    file_size = dest_path.stat().st_size
    suffix = dest_path.suffix.lstrip(".").lower() or "file"

    if is_source_archive or suffix == "zip":
        project.source_type = "zip_upload"
        project.archive_filename = file.filename
        project.archive_path = str(dest_path)

    doc_record = ProjectDocumentModel(
        project_id=project_id,
        filename=file.filename,
        file_type=suffix,
        file_size_bytes=file_size,
        file_path=str(dest_path),
        uploaded_at=datetime.now(timezone.utc),
    )
    db.add(doc_record)
    db.commit()

    return get_project(db, project_id)


async def analyze_project_context(db: Session, project_id: str) -> ProjectRecord:
    """Trigger the Context Agent to inspect all project sources, repo URLs, and files."""
    project = db.query(Project).filter(Project.id == project_id).first()
    if not project:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Project '{project_id}' not found")

    project_name = project.name
    repo_url = getattr(project, "project_url", None)
    existing_ctx_raw = getattr(project, "context_data", None)
    # Release DB connection back to pool while running async GitHub download & file scan
    db.rollback()

    proj_dir = UPLOAD_ROOT / project_id
    uploaded_files = list(proj_dir.glob("*")) if proj_dir.exists() else []

    intel = await context_agent.analyze_and_index_project(
        project_id=project_id,
        project_name=project_name,
        repo_url=repo_url,
        uploaded_files=uploaded_files,
    )

    existing_ctx = {}
    if existing_ctx_raw:
        try:
            existing_ctx = json.loads(existing_ctx_raw)
        except Exception:
            existing_ctx = {}

    intel_dict = intel.to_dict()
    if "uploaded_metrics_series" in existing_ctx:
        intel_dict["uploaded_metrics_series"] = existing_ctx["uploaded_metrics_series"]

    project = db.query(Project).filter(Project.id == project_id).first()
    if not project:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Project '{project_id}' not found")

    project.context_data = json.dumps(intel_dict)
    db.commit()
    return get_project(db, project_id)


def update_project_metrics(
    db: Session,
    project_id: str,
    workload: WorkloadProfile,
    metrics_series: list[dict],
) -> ProjectRecord:
    """Persist uploaded workload metrics into Neon DB for forecasting and optimization."""
    project = db.query(Project).filter(Project.id == project_id).first()
    if not project:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Project '{project_id}' not found")

    if project.workload:
        project.workload.avg_cpu_utilization = workload.avg_cpu_utilization
        project.workload.avg_memory_utilization = workload.avg_memory_utilization
        project.workload.requests_per_second = workload.requests_per_second
        project.workload.p95_latency_ms = workload.p95_latency_ms

    ctx = {}
    if getattr(project, "context_data", None):
        try:
            ctx = json.loads(project.context_data)
        except Exception:
            ctx = {}
    ctx["uploaded_metrics_series"] = metrics_series
    project.context_data = json.dumps(ctx)

    db.commit()
    db.refresh(project)
    return _model_to_record(project)


def delete_project(db: Session, project_id: str) -> dict[str, str]:
    """Delete a project record and clean up its local workspace files."""
    project = db.query(Project).filter(Project.id == project_id).first()
    if not project:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Project '{project_id}' not found")

    db.delete(project)
    db.commit()

    # Best-effort local disk cleanup
    for folder in (UPLOAD_ROOT / project_id, context_agent.root / project_id):
        if folder.exists():
            shutil.rmtree(folder, ignore_errors=True)

    return {"status": "deleted", "project_id": project_id}
