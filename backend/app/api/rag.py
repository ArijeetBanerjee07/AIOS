"""RAG Copilot endpoints for document ingestion, Pinecone sync/stats, and grounded Q&A."""

from fastapi import APIRouter
from fastapi.responses import StreamingResponse

from app.schemas.rag import (
    RagDocumentSummary,
    RagIngestRequest,
    RagIngestResponse,
    RagQueryRequest,
    RagQueryResponse,
    RagStatsResponse,
)
from app.services.rag_service import rag_service

router = APIRouter(prefix="/rag", tags=["RAG Copilot"])


@router.get("/stats", response_model=RagStatsResponse)
def get_rag_stats() -> RagStatsResponse:
    return rag_service.get_stats()


@router.get("/documents", response_model=list[RagDocumentSummary])
def list_documents() -> list[RagDocumentSummary]:
    return rag_service.list_documents()


@router.post("/ingest", response_model=RagIngestResponse)
async def ingest_document(payload: RagIngestRequest) -> RagIngestResponse:
    return await rag_service.ingest(payload)


@router.post("/sync-pinecone")
async def sync_pinecone() -> dict[str, int | str]:
    return await rag_service.sync_knowledge_base_to_pinecone()


@router.post("/query", response_model=RagQueryResponse)
async def query_copilot(payload: RagQueryRequest) -> RagQueryResponse:
    return await rag_service.query(payload)


@router.post("/stream")
async def stream_copilot(payload: RagQueryRequest):
    """Stream response word-by-word with Server-Sent Events."""
    return StreamingResponse(
        rag_service.stream_query(payload),
        media_type="text/event-stream",
    )
