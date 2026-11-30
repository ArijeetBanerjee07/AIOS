"""Project intake and listing endpoints backed by Neon PostgreSQL."""

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile, status
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.schemas.project import ProjectCreate, ProjectRecord
from app.services import project_service

router = APIRouter(prefix="/projects", tags=["Projects"])


@router.post("", response_model=ProjectRecord, status_code=status.HTTP_201_CREATED)
def create_project(payload: ProjectCreate, db: Session = Depends(get_db)) -> ProjectRecord:
    """Register a new service with workload profile and SLA targets into Neon PostgreSQL."""
    return project_service.create_project(db, payload)


@router.get("", response_model=list[ProjectRecord])
def list_projects(db: Session = Depends(get_db)) -> list[ProjectRecord]:
    """List all registered projects from Neon PostgreSQL."""
    return project_service.list_projects(db)


@router.get("/{project_id}", response_model=ProjectRecord)
def get_project(project_id: str, db: Session = Depends(get_db)) -> ProjectRecord:
    """Retrieve full details of a project by ID."""
    return project_service.get_project(db, project_id)


@router.post("/{project_id}/upload", response_model=ProjectRecord)
async def upload_project_file(
    project_id: str,
    file: UploadFile = File(...),
    is_source_archive: bool = Form(default=False),
    db: Session = Depends(get_db),
) -> ProjectRecord:
    """Upload a source archive (.zip) or project document (.pdf, .yaml, .json, .md)."""
    return await project_service.attach_file_to_project(
        db=db,
        project_id=project_id,
        file=file,
        is_source_archive=is_source_archive,
    )
