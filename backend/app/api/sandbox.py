"""Kubernetes Sandbox API endpoints: preflight, bundle export, execution, polling, abort, and history."""

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.schemas.sandbox import (
    SandboxBundleResponse,
    SandboxPreflightResponse,
    SandboxRunCreate,
    SandboxRunRecord,
)
from app.services import k8s_manifest_service, sandbox_service

router = APIRouter(prefix="/sandbox", tags=["Kubernetes Sandbox"])


@router.get("/projects/{project_id}/preflight", response_model=SandboxPreflightResponse)
def get_project_preflight(project_id: str, db: Session = Depends(get_db)) -> SandboxPreflightResponse:
    """Inspect Docker Desktop Engine, Kubernetes cluster, Metrics Server, and Dockerfile readiness."""
    return sandbox_service.run_preflight(db, project_id)


@router.get("/projects/{project_id}/bundle", response_model=SandboxBundleResponse)
def get_project_bundle(project_id: str, db: Session = Depends(get_db)) -> SandboxBundleResponse:
    """Compile Kubernetes Namespace, Deployment, HPA, Service YAML, and Dockerfile for active saved plan."""
    return k8s_manifest_service.compile_sandbox_bundle(db, project_id)


@router.get("/projects/{project_id}/bundle.zip")
def download_project_bundle_zip(project_id: str, db: Session = Depends(get_db)) -> Response:
    """Download complete compiled Kubernetes YAML + Dockerfile bundle as a ZIP archive."""
    bundle = k8s_manifest_service.compile_sandbox_bundle(db, project_id)
    zip_bytes = k8s_manifest_service.build_bundle_zip_bytes(bundle)
    return Response(
        content=zip_bytes,
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="stratakube-{project_id}-k8s-bundle.zip"'},
    )


@router.post("/projects/{project_id}/runs", response_model=SandboxRunRecord, status_code=status.HTTP_201_CREATED)
def launch_sandbox_run(
    project_id: str,
    payload: SandboxRunCreate,
    db: Session = Depends(get_db),
) -> SandboxRunRecord:
    """Start an isolated Sandbox validation run against the active saved plan."""
    return sandbox_service.start_sandbox_run(db, project_id, payload)


@router.get("/projects/{project_id}/runs", response_model=list[SandboxRunRecord])
def list_project_runs(project_id: str, db: Session = Depends(get_db)) -> list[SandboxRunRecord]:
    """List past Sandbox validation experiments from Neon PostgreSQL."""
    return sandbox_service.list_sandbox_runs(db, project_id)


@router.get("/runs/{run_id}", response_model=SandboxRunRecord)
def get_run_status(run_id: str, db: Session = Depends(get_db)) -> SandboxRunRecord:
    """Poll live Sandbox progress, pod states, telemetry points, A/B scorecard, and final verdict."""
    return sandbox_service.get_sandbox_run(db, run_id)


@router.post("/runs/{run_id}/abort", response_model=SandboxRunRecord)
def abort_run(run_id: str, db: Session = Depends(get_db)) -> SandboxRunRecord:
    """Abort an active Sandbox run and trigger immediate namespace/container teardown."""
    return sandbox_service.abort_sandbox_run(db, run_id)


@router.post("/projects/{project_id}/cleanup")
def cleanup_project_sandbox(project_id: str, db: Session = Depends(get_db)) -> dict[str, str]:
    """Delete kept-alive sandbox Kubernetes namespace & Docker containers for this project."""
    return sandbox_service.cleanup_project_resources(db, project_id)
