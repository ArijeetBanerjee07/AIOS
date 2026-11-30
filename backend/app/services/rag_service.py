"""RAG Copilot service: document chunking, TF-IDF retrieval, and optional LLM synthesis."""

from dataclasses import dataclass
from pathlib import Path
import re
import httpx
import numpy as np
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity

from app.config import get_settings
from app.schemas.rag import (
    RagDocumentSummary,
    RagIngestRequest,
    RagIngestResponse,
    RagQueryRequest,
    RagQueryResponse,
    RetrievedChunk,
)


@dataclass
class _Chunk:
    doc_id: str
    title: str
    source_type: str
    text: str


class RagService:
    """In-memory RAG index with local TF-IDF retrieval and optional LLM synthesis."""

    def __init__(self) -> None:
        self._chunks: list[_Chunk] = []
        self._vectorizer: TfidfVectorizer | None = None
        self._matrix = None
        self._seed_default_knowledge()

    def _seed_default_knowledge(self) -> None:
        kb_dir = Path(__file__).resolve().parent.parent / "data" / "knowledge_base"
        if not kb_dir.exists():
            return
        for path in sorted(kb_dir.glob("*.md")):
            content = path.read_text(encoding="utf-8")
            self.ingest(
                RagIngestRequest(
                    doc_id=path.stem,
                    title=path.stem.replace("_", " ").title(),
                    content=content,
                    source_type="documentation",
                )
            )

    @staticmethod
    def _chunk_text(text: str, max_chars: int = 550, overlap: int = 80) -> list[str]:
        cleaned = re.sub(r"\n{3,}", "\n\n", text.strip())
        if len(cleaned) <= max_chars:
            return [cleaned] if cleaned else []

        chunks: list[str] = []
        start = 0
        while start < len(cleaned):
            end = min(len(cleaned), start + max_chars)
            chunks.append(cleaned[start:end].strip())
            if end >= len(cleaned):
                break
            start = max(0, end - overlap)
        return [c for c in chunks if c]

    def _rebuild_index(self) -> None:
        if not self._chunks:
            self._vectorizer = None
            self._matrix = None
            return
        corpus = [f"{c.title}\n{c.text}" for c in self._chunks]
        self._vectorizer = TfidfVectorizer(stop_words="english", ngram_range=(1, 2))
        self._matrix = self._vectorizer.fit_transform(corpus)

    def ingest(self, req: RagIngestRequest) -> RagIngestResponse:
        # Replace any existing chunks for the same doc_id so updates are idempotent
        self._chunks = [c for c in self._chunks if c.doc_id != req.doc_id]
        pieces = self._chunk_text(req.content)
        for piece in pieces:
            self._chunks.append(
                _Chunk(
                    doc_id=req.doc_id,
                    title=req.title,
                    source_type=req.source_type,
                    text=piece,
                )
            )
        self._rebuild_index()
        return RagIngestResponse(
            doc_id=req.doc_id,
            chunks_indexed=len(pieces),
            total_documents=len(self.list_documents()),
        )

    def list_documents(self) -> list[RagDocumentSummary]:
        grouped: dict[str, RagDocumentSummary] = {}
        for chunk in self._chunks:
            if chunk.doc_id not in grouped:
                grouped[chunk.doc_id] = RagDocumentSummary(
                    doc_id=chunk.doc_id,
                    title=chunk.title,
                    source_type=chunk.source_type,
                    chunk_count=0,
                )
            grouped[chunk.doc_id].chunk_count += 1
        return list(grouped.values())

    def retrieve(self, query: str, top_k: int = 3) -> list[RetrievedChunk]:
        if not self._chunks or self._vectorizer is None or self._matrix is None:
            return []
        q_vec = self._vectorizer.transform([query])
        scores = cosine_similarity(q_vec, self._matrix).flatten()
        ranked_indices = np.argsort(scores)[::-1][:top_k]

        results: list[RetrievedChunk] = []
        for idx in ranked_indices:
            score = float(scores[idx])
            if score <= 0.0 and results:
                continue
            chunk = self._chunks[int(idx)]
            results.append(
                RetrievedChunk(
                    doc_id=chunk.doc_id,
                    title=chunk.title,
                    source_type=chunk.source_type,
                    score=round(score, 4),
                    excerpt=chunk.text,
                )
            )
        return results

    async def _synthesize_with_llm(self, question: str, sources: list[RetrievedChunk], project_context: str | None) -> str | None:
        settings = get_settings()
        context_block = "\n\n".join(
            f"[{s.doc_id} | {s.title}]\n{s.excerpt}" for s in sources
        )
        if project_context:
            context_block += f"\n\n[Live Project Context]\n{project_context}"

        prompt = (
            "You are the AIOS RAG Copilot. Answer the user's question concisely using ONLY the provided context. "
            "Never suggest bypassing Kubernetes safety gates or letting an LLM directly mutate infrastructure.\n\n"
            f"Context:\n{context_block}\n\nQuestion: {question}"
        )

        try:
            if settings.gemini_api_key:
                url = (
                    f"https://generativelanguage.googleapis.com/v1beta/models/"
                    f"{settings.llm_model}:generateContent?key={settings.gemini_api_key}"
                )
                async with httpx.AsyncClient(timeout=20.0) as client:
                    resp = await client.post(
                        url,
                        json={"contents": [{"parts": [{"text": prompt}]}]},
                    )
                    resp.raise_for_status()
                    data = resp.json()
                    return data["candidates"][0]["content"]["parts"][0]["text"].strip()

            if settings.openai_api_key:
                async with httpx.AsyncClient(timeout=20.0) as client:
                    resp = await client.post(
                        "https://api.openai.com/v1/chat/completions",
                        headers={"Authorization": f"Bearer {settings.openai_api_key}"},
                        json={
                            "model": settings.llm_model or "gpt-4o-mini",
                            "messages": [{"role": "user", "content": prompt}],
                            "temperature": 0.2,
                        },
                    )
                    resp.raise_for_status()
                    data = resp.json()
                    return data["choices"][0]["message"]["content"].strip()
        except Exception:
            return None
        return None

    async def query(self, req: RagQueryRequest) -> RagQueryResponse:
        sources = self.retrieve(req.question, top_k=req.top_k)
        llm_answer = await self._synthesize_with_llm(req.question, sources, req.project_context)

        if llm_answer:
            return RagQueryResponse(
                question=req.question,
                answer=llm_answer,
                mode="llm",
                sources=sources,
            )

        if not sources:
            answer = "No matching documents found in the AIOS knowledge base yet. Ingest project docs via POST /api/v1/rag/ingest."
        else:
            bullets = "\n".join(f"- **{s.title}** ({s.source_type}): {s.excerpt}" for s in sources)
            ctx_note = f"\n\nLive project context considered: {req.project_context}" if req.project_context else ""
            answer = f"Based on the retrieved AIOS knowledge base:\n{bullets}{ctx_note}"

        return RagQueryResponse(
            question=req.question,
            answer=answer,
            mode="local-extractive",
            sources=sources,
        )


rag_service = RagService()
