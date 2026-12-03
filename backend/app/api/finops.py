"""Production FinOps & Guardrails API endpoints."""

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.schemas.finops import FinopsHardenRequest, FinopsReportResponse
from app.services import finops_service

router = APIRouter(prefix="/finops", tags=["FinOps & Guardrails"])


@router.get("/projects/{project_id}/report", response_model=FinopsReportResponse)
def get_project_finops_report(project_id: str, db: Session = Depends(get_db)) -> FinopsReportResponse:
    """Compute real Node Bin-Packing, Sandbox Rightsizing, Security Guardrails, KEDA, and Unit Economics."""
    return finops_service.get_finops_report(db, project_id)


@router.post("/projects/{project_id}/harden", response_model=FinopsReportResponse)
def update_project_finops_policy(
    project_id: str,
    payload: FinopsHardenRequest,
    db: Session = Depends(get_db),
) -> FinopsReportResponse:
    """Apply or toggle PDB, ResourceQuota, non-root SecurityContext, FinOps labels, and KEDA in Neon DB."""
    return finops_service.update_finops_policy(db, project_id, payload)


@router.post("/projects/{project_id}/apply-rightsizing", response_model=FinopsReportResponse)
def apply_project_rightsizing(project_id: str, db: Session = Depends(get_db)) -> FinopsReportResponse:
    """Apply Sandbox-measured CPU/RAM rightsizing as the active SavedPlan in Neon DB."""
    return finops_service.apply_sandbox_rightsizing(db, project_id)
