"""AI Cloud Advisor endpoints (multi-cloud plans, What-If simulation, metrics upload, saved plans)."""

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile, status
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.schemas.advisor import (
    AdvisorAnalyzeRequest,
    AdvisorAnalyzeResponse,
    CloudProvider,
    MetricsUploadResponse,
    ProjectWhatIfRequest,
    SavedPlanCreate,
    SavedPlanRecord,
    WhatIfRequest,
)
from app.services.advisor_service import (
    analyze_project,
    analyze_workload,
    list_saved_plans,
    parse_and_save_metrics,
    run_project_what_if,
    run_what_if,
    save_project_plan,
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
def analyze_stored_project(
    project_id: str,
    cloud_provider: CloudProvider = Query(default="aws"),
    use_spot: bool = Query(default=False),
    include_control_plane: bool = Query(default=False),
    db: Session = Depends(get_db),
) -> AdvisorAnalyzeResponse:
    """Analyze a Neon DB project using its scanned stack, user RPS, and chosen cloud provider."""
    return analyze_project(
        db,
        project_id,
        cloud_provider=cloud_provider,
        use_spot=use_spot,
        include_control_plane=include_control_plane,
    )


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


@router.post("/projects/{project_id}/saved-plans", response_model=SavedPlanRecord, status_code=status.HTTP_201_CREATED)
def persist_saved_plan(
    project_id: str,
    payload: SavedPlanCreate,
    db: Session = Depends(get_db),
) -> SavedPlanRecord:
    """Save a selected or AI-imported plan into Neon PostgreSQL."""
    return save_project_plan(db, project_id, payload)


@router.get("/projects/{project_id}/saved-plans", response_model=list[SavedPlanRecord])
def get_saved_plans(project_id: str, db: Session = Depends(get_db)) -> list[SavedPlanRecord]:
    """List persisted plans for a project from Neon PostgreSQL."""
    return list_saved_plans(db, project_id)
