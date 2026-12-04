"""RAG Copilot service: chunking, embeddings, Pinecone vector store, and LLM synthesis."""

from dataclasses import dataclass
from pathlib import Path
import json
import re
import httpx
import numpy as np
from pinecone import Pinecone, ServerlessSpec
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity

from app.config import get_settings
from app.schemas.rag import (
    RagDocumentSummary,
    RagIngestRequest,
    RagIngestResponse,
    RagQueryRequest,
    RagQueryResponse,
    RagStatsResponse,
    RetrievedChunk,
)


@dataclass
class _Chunk:
    doc_id: str
    title: str
    source_type: str
    text: str


class RagService:
    """RAG service supporting Pinecone + dense embeddings with local TF-IDF fallback."""

    def __init__(self) -> None:
        self._chunks: list[_Chunk] = []
        self._vectorizer: TfidfVectorizer | None = None
        self._matrix = None
        self._seed_local_knowledge()

    def _seed_local_knowledge(self) -> None:
        kb_dir = Path(__file__).resolve().parent.parent / "data" / "knowledge_base"
        if not kb_dir.exists():
            return
        for path in sorted(kb_dir.glob("*.md")):
            content = path.read_text(encoding="utf-8")
            self._ingest_local(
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

    def _rebuild_local_index(self) -> None:
        if not self._chunks:
            self._vectorizer = None
            self._matrix = None
            return
        corpus = [f"{c.title}\n{c.text}" for c in self._chunks]
        self._vectorizer = TfidfVectorizer(stop_words="english", ngram_range=(1, 2))
        self._matrix = self._vectorizer.fit_transform(corpus)

    def _ingest_local(self, req: RagIngestRequest, rebuild: bool = True) -> int:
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
        if rebuild:
            self._rebuild_local_index()
        return len(pieces)

    def ingest_local_batch(self, reqs: list[RagIngestRequest]) -> int:
        """Index multiple documents in one pass and rebuild TF-IDF once."""
        total_chunks = 0
        for req in reqs:
            total_chunks += self._ingest_local(req, rebuild=False)
        if total_chunks > 0:
            self._rebuild_local_index()
        return total_chunks

    @staticmethod
    def _has_pinecone_and_embeddings() -> bool:
        s = get_settings()
        return bool(s.pinecone_api_key and (s.gemini_api_key or s.openai_api_key))

    async def _embed_texts(self, texts: list[str]) -> list[list[float]]:
        s = get_settings()
        if s.gemini_api_key:
            model = s.embedding_model or "text-embedding-004"
            url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:batchEmbedContents?key={s.gemini_api_key}"
            requests_body = [
                {"model": f"models/{model}", "content": {"parts": [{"text": t}]}}
                for t in texts
            ]
            async with httpx.AsyncClient(timeout=30.0) as client:
                resp = await client.post(url, json={"requests": requests_body})
                resp.raise_for_status()
                return [item["values"] for item in resp.json()["embeddings"]]

        if s.openai_api_key:
            model = s.embedding_model if "text-embedding-" in s.embedding_model else "text-embedding-3-small"
            async with httpx.AsyncClient(timeout=30.0) as client:
                resp = await client.post(
                    "https://api.openai.com/v1/embeddings",
                    headers={"Authorization": f"Bearer {s.openai_api_key}"},
                    json={"model": model, "input": texts},
                )
                resp.raise_for_status()
                return [item["embedding"] for item in resp.json()["data"]]

        raise RuntimeError("No LLM API key configured for embeddings.")

    def _get_pinecone_index(self, dimension: int):
        s = get_settings()
        pc = Pinecone(api_key=s.pinecone_api_key)
        existing = {idx.name for idx in pc.list_indexes()}
        if s.pinecone_index_name not in existing:
            pc.create_index(
                name=s.pinecone_index_name,
                dimension=dimension,
                metric="cosine",
                spec=ServerlessSpec(cloud=s.pinecone_cloud, region=s.pinecone_region),
            )
        return pc.Index(s.pinecone_index_name)

    async def ingest(self, req: RagIngestRequest) -> RagIngestResponse:
        chunk_count = self._ingest_local(req)
        vector_store = "local-tfidf"

        if self._has_pinecone_and_embeddings() and chunk_count > 0:
            doc_chunks = [c for c in self._chunks if c.doc_id == req.doc_id]
            vectors = await self._embed_texts([c.text for c in doc_chunks])
            index = self._get_pinecone_index(dimension=len(vectors[0]))
            s = get_settings()
            upserts = [
                {
                    "id": f"{c.doc_id}::chunk-{i}",
                    "values": vec,
                    "metadata": {
                        "doc_id": c.doc_id,
                        "title": c.title,
                        "source_type": c.source_type,
                        "text": c.text,
                    },
                }
                for i, (c, vec) in enumerate(zip(doc_chunks, vectors))
            ]
            index.upsert(vectors=upserts, namespace=s.pinecone_namespace)
            vector_store = "pinecone"

        return RagIngestResponse(
            doc_id=req.doc_id,
            chunks_indexed=chunk_count,
            total_documents=len(self.list_documents()),
            vector_store=vector_store,
        )

    async def sync_knowledge_base_to_pinecone(self) -> dict[str, int | str]:
        """Push all currently loaded documents into Pinecone."""
        if not self._has_pinecone_and_embeddings():
            return {"status": "skipped", "reason": "Set PINECONE_API_KEY and GEMINI_API_KEY or OPENAI_API_KEY in .env"}

        vectors = await self._embed_texts([c.text for c in self._chunks])
        index = self._get_pinecone_index(dimension=len(vectors[0]))
        s = get_settings()
        upserts = [
            {
                "id": f"{c.doc_id}::chunk-{i}",
                "values": vec,
                "metadata": {
                    "doc_id": c.doc_id,
                    "title": c.title,
                    "source_type": c.source_type,
                    "text": c.text,
                },
            }
            for i, (c, vec) in enumerate(zip(self._chunks, vectors))
        ]
        index.upsert(vectors=upserts, namespace=s.pinecone_namespace)
        return {"status": "synced", "vectors_upserted": len(upserts), "index": s.pinecone_index_name}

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

    def get_stats(self) -> RagStatsResponse:
        s = get_settings()
        total_vectors = len(self._chunks)
        vector_store = "local-tfidf"

        if s.pinecone_api_key:
            try:
                pc = Pinecone(api_key=s.pinecone_api_key)
                existing = {idx.name for idx in pc.list_indexes()}
                if s.pinecone_index_name in existing:
                    stats = pc.Index(s.pinecone_index_name).describe_index_stats()
                    ns_stats = stats.get("namespaces", {}).get(s.pinecone_namespace, {})
                    total_vectors = int(ns_stats.get("vector_count", stats.get("total_vector_count", 0)))
                    vector_store = "pinecone"
            except Exception:
                pass

        return RagStatsResponse(
            vector_store=vector_store,
            pinecone_configured=bool(s.pinecone_api_key),
            llm_configured=bool(s.groq_api_key or s.gemini_api_key or s.openai_api_key),
            index_name=s.pinecone_index_name,
            namespace=s.pinecone_namespace,
            total_vectors=total_vectors,
            total_documents=len(self.list_documents()),
        )

    def _retrieve_local(self, query: str, top_k: int) -> list[RetrievedChunk]:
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

    async def _retrieve_pinecone(self, query: str, top_k: int) -> list[RetrievedChunk]:
        s = get_settings()
        q_vec = (await self._embed_texts([query]))[0]
        index = self._get_pinecone_index(dimension=len(q_vec))
        res = index.query(
            vector=q_vec,
            top_k=top_k,
            include_metadata=True,
            namespace=s.pinecone_namespace,
        )
        results: list[RetrievedChunk] = []
        for match in res.get("matches", []):
            meta = match.get("metadata", {})
            results.append(
                RetrievedChunk(
                    doc_id=meta.get("doc_id", "unknown"),
                    title=meta.get("title", "Untitled"),
                    source_type=meta.get("source_type", "documentation"),
                    score=round(float(match.get("score", 0.0)), 4),
                    excerpt=meta.get("text", ""),
                )
            )
        return results

    async def _synthesize_with_llm(self, question: str, sources: list[RetrievedChunk], project_context: str | None) -> str | None:
        settings = get_settings()
        context_block = "\n\n".join(f"[{s.doc_id} | {s.title}]\n{s.excerpt}" for s in sources)
        if project_context:
            context_block += f"\n\n[Live Project Context]\n{project_context}"

        prompt = (
            "You are the AIOS RAG Copilot. Answer the user's question concisely using ONLY the provided context. "
            "Never suggest bypassing Kubernetes safety gates or letting an LLM directly mutate infrastructure.\n\n"
            f"Context:\n{context_block}\n\nQuestion: {question}"
        )

        try:
            if settings.groq_api_key:
                async with httpx.AsyncClient(timeout=25.0) as client:
                    resp = await client.post(
                        "https://api.groq.com/openai/v1/chat/completions",
                        headers={"Authorization": f"Bearer {settings.groq_api_key}"},
                        json={
                            "model": settings.llm_model or "openai/gpt-oss-120b",
                            "messages": [{"role": "user", "content": prompt}],
                            "temperature": 0.2,
                        },
                    )
                    resp.raise_for_status()
                    data = resp.json()
                    return data["choices"][0]["message"]["content"].strip()

            if settings.gemini_api_key:
                url = (
                    f"https://generativelanguage.googleapis.com/v1beta/models/"
                    f"{settings.llm_model}:generateContent?key={settings.gemini_api_key}"
                )
                async with httpx.AsyncClient(timeout=20.0) as client:
                    resp = await client.post(url, json={"contents": [{"parts": [{"text": prompt}]}]})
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
        vector_store = "local-tfidf"
        if self._has_pinecone_and_embeddings():
            try:
                sources = await self._retrieve_pinecone(req.question, top_k=req.top_k)
                vector_store = "pinecone"
            except Exception:
                sources = self._retrieve_local(req.question, top_k=req.top_k)
        else:
            sources = self._retrieve_local(req.question, top_k=req.top_k)

        llm_answer = await self._synthesize_with_llm(req.question, sources, req.project_context)
        if llm_answer:
            return RagQueryResponse(
                question=req.question,
                answer=llm_answer,
                mode="llm",
                vector_store=vector_store,
                sources=sources,
            )

        if not sources:
            answer = "No matching cloud architectural guidelines found in the knowledge base."
        else:
            bullets = "\n".join(f"- **{s.title}**: {s.excerpt}" for s in sources)
            ctx_note = f"\n\nProject context: {req.project_context}" if req.project_context else ""
            answer = f"Based on cloud architecture and pricing guidelines:\n{bullets}{ctx_note}"

        return RagQueryResponse(
            question=req.question,
            answer=answer,
            mode="local-extractive",
            vector_store=vector_store,
            sources=sources,
        )

    def retrieve(self, query: str, top_k: int = 4) -> list[RetrievedChunk]:
        """Safely retrieve local knowledge base chunks."""
        try:
            return self._retrieve_local(query, top_k=top_k)
        except Exception:
            return []

    async def stream_query(self, req: RagQueryRequest):
        """Stream the AI answer token-by-token, feeding project context directly to the LLM."""
        settings = get_settings()

        sources = self.retrieve(req.question, top_k=req.top_k)
        kb_context = "\n\n".join(f"[{s.title}]\n{s.excerpt}" for s in sources) if sources else ""

        # Build prompt feeding all active project context directly to Groq
        prompt_parts = [
            "You are the AIOS Actionable Cloud Ops-Agent.",
            "Your job is to answer user questions about their project, its architecture, traffic capacity, budget cap, security checks, and cloud infrastructure.",
            "Answer directly, concisely, and accurately using the live project numbers, What-If simulation, FinOps audit, and plan acceptance/rejection statuses provided.",
            "If the user asks for an alternative plan, asks to fit under a specific budget, or says they have less CPU/RAM, ALSO include a single fenced JSON block labeled ```plan-card with keys: "
            '{"tier": "Custom Economy", "monthly_cost_usd": 36, "vcpu": 0.5, "ram_gb": 0.75, "replicas": "1-2", "max_rps": 140, "est_p95_ms": 180, "cloud_sku": "AWS t4g.small / DO $12", "status": "Fits Budget", "reason": "One-sentence explanation"}.',
            "If the user asks you to run a test/simulation, apply FinOps tuned specs, fix FinOps security checks, enable GreenOps low-carbon region, view/run the architecture flow, or validate/export the bundle, ALSO include a fenced JSON block labeled ```action-card with one of these actions: "
            '{"action": "launch_sandbox", "label": "Run 2.5x Burst in Kubernetes Sandbox", "surge": 2.5, "profile": "burst", "driver": "kubernetes"} (ALWAYS copy the user\'s requested surge number, profile steady/ramp/burst, and driver kubernetes/docker/simulator!) OR '
            '{"action": "apply_tuned_plan", "label": "Apply FinOps Tuned Plan"} OR '
            '{"action": "fix_finops_rule", "label": "Fix Security & Cost Checks", "rule_id": "all"} (rule_id can be "all", "pdb", "non_root", "resource_quota", or "finops_labels") OR '
            '{"action": "enable_greenops", "label": "Enable GreenOps Low-Carbon Region"} OR '
            '{"action": "open_architecture", "label": "Open Interactive Architecture Flow Studio"} OR '
            '{"action": "open_export", "label": "Go to Validate & Export"}.',
            "Do not invent metrics that contradict the provided live context."
        ]
        if req.project_context:
            prompt_parts.append(f"\n[PROJECT CODEBASE & ARCHITECTURE CONTEXT]:\n{req.project_context}")
        if kb_context:
            prompt_parts.append(f"\n[CLOUD SIZING & PRICING RULES]:\n{kb_context}")

        prompt_parts.append(f"\n[USER QUESTION]:\n{req.question}")
        prompt = "\n".join(prompt_parts)

        streamed_any = False
        if settings.groq_api_key:
            try:
                async with httpx.AsyncClient(timeout=35.0) as client:
                    async with client.stream(
                        "POST",
                        "https://api.groq.com/openai/v1/chat/completions",
                        headers={"Authorization": f"Bearer {settings.groq_api_key}"},
                        json={
                            "model": settings.llm_model or "openai/gpt-oss-120b",
                            "messages": [{"role": "user", "content": prompt}],
                            "temperature": 0.2,
                            "stream": True,
                        },
                    ) as response:
                        if response.status_code == 200:
                            async for line in response.aiter_lines():
                                if line.startswith("data: ") and not line.startswith("data: [DONE]"):
                                    try:
                                        payload = json.loads(line[6:])
                                        delta = payload["choices"][0].get("delta", {}).get("content", "")
                                        if delta:
                                            streamed_any = True
                                            yield f"data: {json.dumps({'text': delta})}\n\n"
                                    except Exception:
                                        continue
            except Exception as e:
                yield f"data: {json.dumps({'text': f'Error contacting Groq API: {str(e)}'})}\n\n"
                streamed_any = True

        # Fallback if streaming didn't fire
        if not streamed_any:
            fallback_text = (
                f"Based on the project context provided:\n"
                f"{req.project_context or 'No project context loaded yet.'}"
            )
            import asyncio
            for word in fallback_text.split(" "):
                yield f"data: {json.dumps({'text': word + ' '})}\n\n"
                await asyncio.sleep(0.01)

        yield "data: [DONE]\n\n"


rag_service = RagService()
