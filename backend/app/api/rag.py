"""RAG Copilot endpoints for document ingestion and grounded Q&A."""

from fastapi import APIRouter

from app.schemas.rag import (
    RagDocumentSummary,
    RagIngestRequest,
    RagIngestResponse,
    RagQueryRequest,
    RagQueryResponse,
)
from app.services.rag_service import rag_service

router = APIRouter(prefix="/rag", tags=["RAG Copilot"])


@router.get("/documents", response_model=list[RagDocumentSummary])
def list_documents() -> list[RagDocumentSummary]:
    return rag_service.list_documents()


@router.post("/ingest", response_model=RagIngestResponse)
def ingest_document(payload: RagIngestRequest) -> RagIngestResponse:
    return rag_service.ingest(payload)


@router.post("/query", response_model=RagQueryResponse)
async def query_copilot(payload: RagQueryRequest) -> RagQueryResponse:
    return await rag_service.query(payload)
