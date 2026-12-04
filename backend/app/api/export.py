"""Validate & Export API endpoints: live K8s dry-run, Dockerfile/secret scan, Helm/CI kit & Audit Certificate."""

from fastapi import APIRouter, Depends, Response
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.schemas.export import ExportReportResponse, GreenOpsUpdateRequest
from app.services import export_service, k8s_manifest_service

router = APIRouter(prefix="/export", tags=["Validate & Export"])


@router.get("/projects/{project_id}/report", response_model=ExportReportResponse)
@router.post("/projects/{project_id}/validate", response_model=ExportReportResponse)
def validate_and_build_export_report(
    project_id: str,
    db: Session = Depends(get_db),
) -> ExportReportResponse:
    """Run live Kubernetes dry-run, Dockerfile/secret scan, cross-tab drift check, and compile release artifacts."""
    return export_service.generate_export_report(db, project_id)


@router.post("/projects/{project_id}/greenops", response_model=ExportReportResponse)
def update_greenops_setting(
    project_id: str,
    payload: GreenOpsUpdateRequest,
    db: Session = Depends(get_db),
) -> ExportReportResponse:
    """Toggle GreenOps low-carbon region scheduling & regenerate K8s, Helm, and Release ZIP artifacts."""
    return export_service.update_greenops_policy(db, project_id, payload)


@router.get("/projects/{project_id}/bundle.zip")
def download_production_release_zip(project_id: str, db: Session = Depends(get_db)) -> Response:
    """Download complete verified Release Kit ZIP (k8s/, helm/, .github/workflows/, Dockerfile, Audit Certificate)."""
    report = export_service.generate_export_report(db, project_id)
    slug = k8s_manifest_service.sanitize_k8s_name(report.project_name)
    zip_bytes = export_service.build_release_kit_zip(report)
    return Response(
        content=zip_bytes,
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{slug}-production-release-kit.zip"'},
    )


@router.get("/projects/{project_id}/audit-report.html")
def download_audit_certificate_html(project_id: str, db: Session = Depends(get_db)) -> Response:
    """Serve printable Release Certificate HTML (Ctrl+P -> Save as PDF)."""
    report = export_service.generate_export_report(db, project_id)
    slug = k8s_manifest_service.sanitize_k8s_name(report.project_name)
    return Response(
        content=report.audit_report_html,
        media_type="text/html; charset=utf-8",
        headers={"Content-Disposition": f'inline; filename="{slug}-release-certificate.html"'},
    )
