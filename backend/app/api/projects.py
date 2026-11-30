"""Project intake and listing endpoints."""

from uuid import uuid4
from fastapi import APIRouter, HTTPException, status

from app.schemas.project import ProjectCreate, ProjectRecord

router = APIRouter(prefix="/projects", tags=["Projects"])

# In-memory store for Step 1 MVP (replaced by PostgreSQL in Step 1b/Step 3)
_PROJECTS: dict[str, ProjectRecord] = {}


@router.post("", response_model=ProjectRecord, status_code=status.HTTP_201_CREATED)
def create_project(payload: ProjectCreate) -> ProjectRecord:
    project_id = str(uuid4())[:8]
    record = ProjectRecord(id=project_id, **payload.model_dump())
    _PROJECTS[project_id] = record
    return record


@router.get("", response_model=list[ProjectRecord])
def list_projects() -> list[ProjectRecord]:
    return list(_PROJECTS.values())


@router.get("/{project_id}", response_model=ProjectRecord)
def get_project(project_id: str) -> ProjectRecord:
    record = _PROJECTS.get(project_id)
    if not record:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Project not found")
    return record
