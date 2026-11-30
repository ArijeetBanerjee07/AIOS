"""Schemas for the RAG Copilot ingestion, Pinecone stats, and query endpoints."""

from pydantic import BaseModel, Field


class RagIngestRequest(BaseModel):
    """Document payload to index into the RAG knowledge base."""

    doc_id: str = Field(..., min_length=1, max_length=120, examples=["k8s-policy-01"])
    title: str = Field(..., min_length=1, max_length=200)
    content: str = Field(..., min_length=10, description="Raw markdown or plain text content")
    source_type: str = Field(default="documentation", examples=["policy", "experiment_log", "project_doc"])


class RagIngestResponse(BaseModel):
    """Result of indexing a document."""

    doc_id: str
    chunks_indexed: int
    total_documents: int
    vector_store: str = Field(description="'pinecone' or 'local-tfidf'")


class RagQueryRequest(BaseModel):
    """Question payload for the RAG Copilot."""

    question: str = Field(..., min_length=3, max_length=1000)
    top_k: int = Field(default=3, ge=1, le=10)
    project_context: str | None = Field(default=None, description="Optional live project/advisor summary")


class RetrievedChunk(BaseModel):
    """A single retrieved knowledge-base chunk."""

    doc_id: str
    title: str
    source_type: str
    score: float
    excerpt: str


class RagQueryResponse(BaseModel):
    """Grounded answer with citations from retrieved chunks."""

    question: str
    answer: str
    mode: str = Field(description="'llm' when external LLM key is active, 'local-extractive' otherwise")
    vector_store: str = Field(description="'pinecone' or 'local-tfidf'")
    sources: list[RetrievedChunk]


class RagDocumentSummary(BaseModel):
    """Summary metadata for an indexed document."""

    doc_id: str
    title: str
    source_type: str
    chunk_count: int


class RagStatsResponse(BaseModel):
    """Visibility into the active vector database and indexed knowledge."""

    vector_store: str
    pinecone_configured: bool
    llm_configured: bool
    index_name: str
    namespace: str
    total_vectors: int
    total_documents: int
