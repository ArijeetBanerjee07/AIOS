"""AI Cloud Advisor endpoints (multi-plan generation and What-If simulation)."""

from fastapi import APIRouter

from app.schemas.advisor import (
    AdvisorAnalyzeRequest,
    AdvisorAnalyzeResponse,
    WhatIfRequest,
)
from app.services.advisor_service import analyze_workload, run_what_if

router = APIRouter(prefix="/advisor", tags=["AI Cloud Advisor"])


@router.post("/analyze", response_model=AdvisorAnalyzeResponse)
def analyze(payload: AdvisorAnalyzeRequest) -> AdvisorAnalyzeResponse:
    return analyze_workload(payload)


@router.post("/what-if", response_model=AdvisorAnalyzeResponse)
def what_if(payload: WhatIfRequest) -> AdvisorAnalyzeResponse:
    return run_what_if(payload)
