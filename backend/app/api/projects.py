"""Project intake, file upload, and context analysis endpoints."""

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile, status
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.schemas.project import ProjectCreate, ProjectRecord, SLATarget, WorkloadProfile
from app.services import project_service

router = APIRouter(prefix="/projects", tags=["Projects"])


@router.post("", response_model=ProjectRecord, status_code=status.HTTP_201_CREATED)
def create_project(payload: ProjectCreate, db: Session = Depends(get_db)) -> ProjectRecord:
    """Register a new service into Neon PostgreSQL (JSON payload)."""
    return project_service.create_project(db, payload)


@router.post("/intake", response_model=ProjectRecord, status_code=status.HTTP_201_CREATED)
async def intake_project(
    name: str = Form(...),
    project_url: str | None = Form(default=None),
    docker_image: str | None = Form(default=None),
    description: str | None = Form(default=None),
    monthly_budget_usd: float = Form(default=100.0),
    expected_peak_rps: float = Form(default=100.0),
    files: list[UploadFile] = File(default=[]),
    file: UploadFile | None = File(default=None),  # backward compatibility for single-file tests
    db: Session = Depends(get_db),
) -> ProjectRecord:
    """Streamlined intake: registers project, saves any uploaded files (single or multiple), and runs Context Agent."""
    source_type = "url" if project_url else ("docker_image" if docker_image else "zip_upload")
    create_payload = ProjectCreate(
        name=name,
        project_url=project_url,
        docker_image=docker_image,
        source_type=source_type,  # type: ignore[arg-type]
        description=description,
        monthly_budget_usd=monthly_budget_usd,
        workload=WorkloadProfile(requests_per_second=max(1.0, expected_peak_rps)),
        sla=SLATarget(monthly_budget_usd=monthly_budget_usd),
    )
    record = project_service.create_project(db, create_payload)

    # Attach all uploaded files
    upload_list = list(files)
    if file and file.filename and file not in upload_list:
        upload_list.append(file)

    for f in upload_list:
        if f.filename:
            is_archive = f.filename.lower().endswith(".zip")
            await project_service.attach_file_to_project(
                db=db,
                project_id=record.id,
                file=f,
                is_source_archive=is_archive,
            )

    # Automatically run the Context Agent to inspect GitHub repo, zips, PDFs, and index into RAG
    return await project_service.analyze_project_context(db, record.id)


@router.post("/{project_id}/analyze-context", response_model=ProjectRecord)
async def reanalyze_context(project_id: str, db: Session = Depends(get_db)) -> ProjectRecord:
    """Re-run the Context Agent to scan files, dependencies, and update RAG index."""
    return await project_service.analyze_project_context(db, project_id)


@router.get("", response_model=list[ProjectRecord])
def list_projects(db: Session = Depends(get_db)) -> list[ProjectRecord]:
    """List all registered projects from Neon PostgreSQL."""
    return project_service.list_projects(db)


@router.get("/{project_id}", response_model=ProjectRecord)
def get_project(project_id: str, db: Session = Depends(get_db)) -> ProjectRecord:
    """Retrieve full details of a project by ID."""
    return project_service.get_project(db, project_id)


@router.delete("/{project_id}")
def delete_project(project_id: str, db: Session = Depends(get_db)) -> dict[str, str]:
    """Delete a project and its associated records from Neon PostgreSQL."""
    return project_service.delete_project(db, project_id)


@router.post("/{project_id}/upload", response_model=ProjectRecord)
async def upload_project_file(
    project_id: str,
    file: UploadFile = File(...),
    is_source_archive: bool = Form(default=False),
    db: Session = Depends(get_db),
) -> ProjectRecord:
    """Upload a source archive (.zip) or project document and re-analyze context."""
    await project_service.attach_file_to_project(
        db=db,
        project_id=project_id,
        file=file,
        is_source_archive=is_source_archive,
    )
    return await project_service.analyze_project_context(db, project_id)
