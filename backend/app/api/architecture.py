"""Auto-Generated System Architecture & Flow Studio API routes."""

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.schemas.architecture import ArchitectureGraphResponse
from app.services import architecture_service

router = APIRouter(prefix="/architecture", tags=["System Architecture"])


@router.get("/projects/{project_id}/graph", response_model=ArchitectureGraphResponse)
def get_project_architecture_graph(
    project_id: str,
    db: Session = Depends(get_db),
) -> ArchitectureGraphResponse:
    """Scan uploaded repo files + Kubernetes manifests + active plan to build live topology graph."""
    return architecture_service.build_architecture_graph(db, project_id)
