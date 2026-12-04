"""Production FinOps & Guardrails API endpoints."""

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.schemas.finops import (
    FinopsAiReviewRequest,
    FinopsFixCheckRequest,
    FinopsHardenRequest,
    FinopsReportResponse,
)
from app.services import finops_service

router = APIRouter(prefix="/finops", tags=["FinOps & Guardrails"])


@router.get("/projects/{project_id}/report", response_model=FinopsReportResponse)
def get_project_finops_report(project_id: str, db: Session = Depends(get_db)) -> FinopsReportResponse:
    """Compute real VM Server Fit, Sandbox Tuning, Security & Cost Checks, KEDA, and AI Verdict."""
    return finops_service.get_finops_report(db, project_id)


@router.post("/projects/{project_id}/harden", response_model=FinopsReportResponse)
def update_project_finops_policy(
    project_id: str,
    payload: FinopsHardenRequest,
    db: Session = Depends(get_db),
) -> FinopsReportResponse:
    """Apply or toggle PDB, ResourceQuota, non-root SecurityContext, billing labels, and KEDA in bundles."""
    return finops_service.update_finops_policy(db, project_id, payload)


@router.post("/projects/{project_id}/fix-check", response_model=FinopsReportResponse)
def fix_project_finops_check(
    project_id: str,
    payload: FinopsFixCheckRequest,
    db: Session = Depends(get_db),
) -> FinopsReportResponse:
    """Let AI fix or toggle a specific production check (or all checks) and update the Sandbox bundle."""
    return finops_service.fix_finops_check(db, project_id, payload)


@router.post("/projects/{project_id}/ai-review", response_model=FinopsReportResponse)
def run_project_ai_finops_review(
    project_id: str,
    payload: FinopsAiReviewRequest,
    db: Session = Depends(get_db),
) -> FinopsReportResponse:
    """Run live AI review on Sandbox telemetry + Kubernetes YAML, optionally applying fixes to the bundle."""
    return finops_service.run_ai_finops_review(
        db=db,
        project_id=project_id,
        auto_fix=payload.auto_fix,
        cost_center=payload.cost_center,
        environment=payload.environment,
        keda_enabled=payload.keda_enabled,
    )


@router.post("/projects/{project_id}/apply-rightsizing", response_model=FinopsReportResponse)
def apply_project_rightsizing(project_id: str, db: Session = Depends(get_db)) -> FinopsReportResponse:
    """Apply Sandbox-tuned CPU/RAM specs as the active SavedPlan."""
    return finops_service.apply_sandbox_rightsizing(db, project_id)
