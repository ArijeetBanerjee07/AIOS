"""AI Cloud Advisor endpoints (multi-plan generation, What-If simulation, and metric upload)."""

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile, status
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.schemas.advisor import (
    AdvisorAnalyzeRequest,
    AdvisorAnalyzeResponse,
    MetricsUploadResponse,
    ProjectWhatIfRequest,
    WhatIfRequest,
)
from app.services.advisor_service import (
    analyze_project,
    analyze_workload,
    parse_and_save_metrics,
    run_project_what_if,
    run_what_if,
)

router = APIRouter(prefix="/advisor", tags=["AI Cloud Advisor"])


@router.post("/analyze", response_model=AdvisorAnalyzeResponse)
def analyze(payload: AdvisorAnalyzeRequest) -> AdvisorAnalyzeResponse:
    return analyze_workload(payload)


@router.post("/what-if", response_model=AdvisorAnalyzeResponse)
def what_if(payload: WhatIfRequest) -> AdvisorAnalyzeResponse:
    return run_what_if(payload)


@router.get("/projects/{project_id}/analyze", response_model=AdvisorAnalyzeResponse)
@router.post("/projects/{project_id}/analyze", response_model=AdvisorAnalyzeResponse)
def analyze_stored_project(project_id: str, db: Session = Depends(get_db)) -> AdvisorAnalyzeResponse:
    """Analyze a Neon DB project using its scanned codebase stack or uploaded metrics."""
    return analyze_project(db, project_id)


@router.post("/projects/{project_id}/what-if", response_model=AdvisorAnalyzeResponse)
def simulate_stored_project(
    project_id: str,
    payload: ProjectWhatIfRequest,
    db: Session = Depends(get_db),
) -> AdvisorAnalyzeResponse:
    """Run an interactive What-If simulation against a stored project."""
    return run_project_what_if(db, project_id, payload)


@router.post("/projects/{project_id}/upload-metrics", response_model=MetricsUploadResponse)
async def upload_project_metrics(
    project_id: str,
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
) -> MetricsUploadResponse:
    """Upload historical CSV or JSON workload metrics for scikit-learn forecasting."""
    raw = await file.read()
    try:
        return parse_and_save_metrics(db, project_id, file.filename or "metrics.csv", raw)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
