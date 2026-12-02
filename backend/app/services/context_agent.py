"""Dynamic Context Ingestion & Intelligence Agent for any project type.

Handles:
- Any GitHub/Git repository (downloads, parses file tree, analyzes dependencies)
- Any uploaded source code zip archive (extracts, inspects code and manifests)
- Multiple uploaded files (PDFs via pypdf, YAML, JSON, Markdown, text)
- Deep dependency and tech stack extraction across Python, Node.js, Go, Java, Rust, Docker, K8s
- Automatic ingestion of all extracted files into the RAG Vector Knowledge Base
"""

from dataclasses import asdict, dataclass, field
import io
import json
from pathlib import Path
import re
import shutil
import zipfile
import httpx
from pypdf import PdfReader

from app.schemas.rag import RagIngestRequest
from app.services.rag_service import rag_service

IGNORE_DIRS = {
    ".git", ".github", ".vscode", ".idea", "node_modules", "__pycache__",
    ".venv", "venv", "env", ".next", "dist", "build", "target", "vendor",
    ".pytest_cache", ".coverage", "coverage", ".turbo"
}

IGNORE_EXTENSIONS = {
    ".png", ".jpg", ".jpeg", ".gif", ".ico", ".svg", ".woff", ".woff2",
    ".ttf", ".eot", ".mp4", ".mp3", ".wav", ".exe", ".dll", ".so", ".dylib",
    ".bin", ".pyc", ".pyo", ".lock", ".class", ".jar"
}

LANGUAGE_MAP = {
    ".py": "Python",
    ".js": "JavaScript",
    ".jsx": "JavaScript (React)",
    ".ts": "TypeScript",
    ".tsx": "TypeScript (React)",
    ".go": "Go",
    ".java": "Java",
    ".kt": "Kotlin",
    ".rs": "Rust",
    ".cpp": "C++",
    ".c": "C",
    ".cs": "C#",
    ".rb": "Ruby",
    ".php": "PHP",
    ".scala": "Scala",
    ".swift": "Swift",
    ".dart": "Dart",
}


@dataclass
class ContextIntelligence:
    project_id: str
    detected_languages: list[str] = field(default_factory=list)
    detected_frameworks: list[str] = field(default_factory=list)
    detected_dependencies: list[str] = field(default_factory=list)
    infrastructure_files: list[str] = field(default_factory=list)
    document_files: list[str] = field(default_factory=list)
    total_files: int = 0
    file_tree: list[str] = field(default_factory=list)
    architecture_summary: str = ""
    indexed_chunks_count: int = 0

    def to_dict(self) -> dict:
        return asdict(self)


class ContextAgent:
    """Intelligent agent that ingests, extracts, and vector-indexes project context."""

    def __init__(self, projects_root: Path | None = None) -> None:
        self.root = projects_root or Path(__file__).resolve().parent.parent.parent / "data" / "projects"
        self.root.mkdir(parents=True, exist_ok=True)

    def get_project_dir(self, project_id: str) -> Path:
        proj_dir = self.root / project_id
        proj_dir.mkdir(parents=True, exist_ok=True)
        return proj_dir

    async def ingest_github_repo(self, project_id: str, repo_url: str) -> Path:
        """Fetch and extract a GitHub repository dynamically."""
        target_dir = self.get_project_dir(project_id) / "repo"
        target_dir.mkdir(parents=True, exist_ok=True)

        # Parse GitHub owner/repo: https://github.com/owner/repo(.git)
        clean_url = repo_url.rstrip("/").removesuffix(".git")
        match = re.search(r"github\.com/([^/]+)/([^/]+)", clean_url)
        if not match:
            return target_dir

        owner, repo = match.group(1), match.group(2)

        # Try downloading zipball for main, then master (15s cap so UI never hangs)
        for branch in ("main", "master"):
            zip_url = f"https://github.com/{owner}/{repo}/archive/refs/heads/{branch}.zip"
            try:
                async with httpx.AsyncClient(timeout=15.0, follow_redirects=True) as client:
                    resp = await client.get(zip_url)
                    if resp.status_code == 200 and len(resp.content) > 100:
                        with zipfile.ZipFile(io.BytesIO(resp.content)) as zf:
                            # Extract files, stripping the top-level github folder
                            for member in zf.namelist():
                                parts = Path(member).parts
                                if len(parts) > 1:
                                    relative_path = Path(*parts[1:])
                                    dest = target_dir / relative_path
                                    if member.endswith("/"):
                                        dest.mkdir(parents=True, exist_ok=True)
                                    else:
                                        dest.parent.mkdir(parents=True, exist_ok=True)
                                        dest.write_bytes(zf.read(member))
                        return target_dir
            except Exception:
                continue

        return target_dir

    def extract_zip(self, project_id: str, zip_path: Path) -> Path:
        """Extract an uploaded zip archive safely into the project directory."""
        target_dir = self.get_project_dir(project_id) / "source"
        target_dir.mkdir(parents=True, exist_ok=True)

        try:
            with zipfile.ZipFile(zip_path, "r") as zf:
                zf.extractall(target_dir)
        except Exception:
            pass
        return target_dir

    def extract_pdf_text(self, pdf_path: Path) -> str:
        """Extract text from all pages of an uploaded PDF."""
        try:
            reader = PdfReader(str(pdf_path))
            pages_text = []
            for i, page in enumerate(reader.pages):
                text = page.extract_text() or ""
                if text.strip():
                    pages_text.append(f"--- Page {i + 1} ---\n{text.strip()}")
            return "\n\n".join(pages_text)
        except Exception:
            return ""

    async def analyze_and_index_project(
        self,
        project_id: str,
        project_name: str,
        repo_url: str | None = None,
        uploaded_files: list[Path] | None = None,
    ) -> ContextIntelligence:
        """Perform comprehensive dynamic analysis of any project and ingest into RAG."""
        proj_dir = self.get_project_dir(project_id)
        intel = ContextIntelligence(project_id=project_id)

        # 1. Ingest GitHub URL if provided
        if repo_url and "github.com" in repo_url:
            await self.ingest_github_repo(project_id, repo_url)

        # 2. Extract any uploaded zip files
        if uploaded_files:
            for f in uploaded_files:
                if f.suffix.lower() == ".zip":
                    self.extract_zip(project_id, f)

        # 3. Collect and classify all files across the project workspace
        all_files: list[Path] = []
        for p in proj_dir.rglob("*"):
            if p.is_file() and not any(part in IGNORE_DIRS for part in p.parts):
                all_files.append(p)

        intel.total_files = len(all_files)

        # Build clean relative file tree (up to 35 key entries)
        tree_entries: list[str] = []
        languages_set: set[str] = set()
        infra_set: set[str] = set()
        docs_set: set[str] = set()
        frameworks_set: set[str] = set()
        dependencies_set: set[str] = set()

        rag_reqs: list[RagIngestRequest] = []
        skip_lockfiles = {"package-lock.json", "yarn.lock", "pnpm-lock.yaml", "poetry.lock", "cargo.lock"}

        for file_path in all_files:
            rel = file_path.relative_to(proj_dir).as_posix()
            if len(tree_entries) < 35:
                tree_entries.append(rel)

            ext = file_path.suffix.lower()
            name = file_path.name.lower()

            # Classify language
            if ext in LANGUAGE_MAP:
                languages_set.add(LANGUAGE_MAP[ext])

            # Classify infrastructure & manifests
            if name in ("dockerfile", "docker-compose.yml", "docker-compose.yaml") or ext in (".yaml", ".yml"):
                infra_set.add(rel)
            elif name == "procfile" or "k8s" in name or "helm" in name:
                infra_set.add(rel)

            # Classify documentation
            if ext in (".md", ".rst", ".txt", ".pdf") or "readme" in name:
                docs_set.add(rel)

            # Deep Dependency & Framework Inspection across ecosystems:
            # A) Python (requirements.txt, pyproject.toml, Pipfile)
            if name == "requirements.txt" or name == "pipfile":
                try:
                    raw_bytes = file_path.read_bytes()
                    # Handle utf-16 or utf-8
                    if b"\x00" in raw_bytes:
                        try: content = raw_bytes.decode("utf-16")
                        except Exception: content = raw_bytes.decode("utf-8", errors="ignore").replace("\x00", "")
                    else:
                        content = raw_bytes.decode("utf-8", errors="ignore")

                    for line in content.splitlines():
                        line = line.strip().split("==")[0].split(">=")[0].split("<=")[0].strip()
                        if line and not line.startswith("#"):
                            dependencies_set.add(line)
                            lower_dep = line.lower()
                            if any(k in lower_dep for k in ("langchain", "chroma", "pinecone", "rag", "llama-index", "sentence-transformers")):
                                frameworks_set.add("RAG / Vector Search (" + line + ")")
                            if "fastapi" in lower_dep: frameworks_set.add("FastAPI")
                            if "flask" in lower_dep: frameworks_set.add("Flask")
                            if "django" in lower_dep: frameworks_set.add("Django")
                            if "torch" in lower_dep or "pytorch" in lower_dep: frameworks_set.add("PyTorch")
                            if "tensorflow" in lower_dep or "keras" in lower_dep: frameworks_set.add("TensorFlow")
                            if "transformers" in lower_dep: frameworks_set.add("HuggingFace Transformers")
                            if "celery" in lower_dep: frameworks_set.add("Celery (Distributed Tasks)")
                            if "redis" in lower_dep: frameworks_set.add("Redis")
                except Exception:
                    pass

            # B) Node.js / TypeScript (package.json)
            if name == "package.json":
                try:
                    pkg = json.loads(file_path.read_text(encoding="utf-8", errors="ignore"))
                    deps = {**pkg.get("dependencies", {}), **pkg.get("devDependencies", {})}
                    for dep in list(deps.keys())[:25]:
                        dependencies_set.add(dep)
                        lower_dep = dep.lower()
                        if "next" in lower_dep: frameworks_set.add("Next.js")
                        if "react" in lower_dep: frameworks_set.add("React")
                        if "express" in lower_dep: frameworks_set.add("Express.js")
                        if "nestjs" in lower_dep or "@nestjs" in lower_dep: frameworks_set.add("NestJS")
                        if "vue" in lower_dep: frameworks_set.add("Vue")
                        if "tailwind" in lower_dep: frameworks_set.add("Tailwind CSS")
                        if "prisma" in lower_dep: frameworks_set.add("Prisma ORM")
                except Exception:
                    pass

            # C) Go (go.mod)
            if name == "go.mod":
                try:
                    content = file_path.read_text(encoding="utf-8", errors="ignore")
                    for line in content.splitlines():
                        if "require (" in line or "module " in line: continue
                        parts = line.strip().split()
                        if parts:
                            dependencies_set.add(parts[0])
                            if "gin-gonic" in parts[0]: frameworks_set.add("Gin")
                            if "fiber" in parts[0]: frameworks_set.add("Fiber")
                except Exception:
                    pass

            # D) Rust (Cargo.toml)
            if name == "cargo.toml":
                try:
                    content = file_path.read_text(encoding="utf-8", errors="ignore")
                    if "actix" in content: frameworks_set.add("Actix Web")
                    if "axum" in content: frameworks_set.add("Axum")
                    if "tokio" in content: frameworks_set.add("Tokio (Async)")
                except Exception:
                    pass

            # E) Java (pom.xml)
            if name == "pom.xml":
                try:
                    content = file_path.read_text(encoding="utf-8", errors="ignore")
                    if "spring-boot" in content: frameworks_set.add("Spring Boot")
                    if "quarkus" in content: frameworks_set.add("Quarkus")
                except Exception:
                    pass

            # 4. Collect key docs & manifests for batch RAG indexing (skip giant lockfiles)
            should_index = (
                name not in skip_lockfiles
                and (
                    ext in (".md", ".txt", ".rst", ".yaml", ".yml", ".json")
                    or name in ("dockerfile", "requirements.txt", "package.json", "go.mod", "cargo.toml")
                    or (ext == ".pdf")
                )
            )
            if should_index and ext not in IGNORE_EXTENSIONS:
                try:
                    if ext == ".pdf":
                        doc_text = self.extract_pdf_text(file_path)
                    else:
                        raw = file_path.read_bytes()
                        if b"\x00" in raw:
                            try: doc_text = raw.decode("utf-16")
                            except Exception: doc_text = raw.decode("utf-8", errors="ignore").replace("\x00", "")
                        else:
                            doc_text = raw.decode("utf-8", errors="ignore")

                    if doc_text.strip() and len(doc_text) > 20:
                        doc_id = f"{project_id}::{rel}"
                        title = f"{project_name}: {rel}"
                        rag_reqs.append(
                            RagIngestRequest(
                                doc_id=doc_id,
                                title=title,
                                content=doc_text[:8000],
                                source_type="project_source",
                            )
                        )
                except Exception:
                    pass

        rag_chunks_count = rag_service.ingest_local_batch(rag_reqs) if rag_reqs else 0

        intel.detected_languages = sorted(list(languages_set))
        intel.detected_frameworks = sorted(list(frameworks_set))
        intel.detected_dependencies = sorted(list(dependencies_set))[:30]
        intel.infrastructure_files = sorted(list(infra_set))[:15]
        intel.document_files = sorted(list(docs_set))[:15]
        intel.file_tree = tree_entries
        intel.indexed_chunks_count = rag_chunks_count

        # 5. Build rich architecture summary
        summary_parts = [
            f"Project: {project_name}",
            f"Languages: {', '.join(intel.detected_languages) if intel.detected_languages else 'Generic / Unspecified'}",
            f"Frameworks & Key Tech: {', '.join(intel.detected_frameworks) if intel.detected_frameworks else 'Standard Web Service'}",
            f"Key Dependencies: {', '.join(intel.detected_dependencies[:12]) if intel.detected_dependencies else 'None detected'}",
            f"Infrastructure Manifests: {', '.join(intel.infrastructure_files) if intel.infrastructure_files else 'No Dockerfile/K8s manifests found'}",
            f"Total Files Scanned: {intel.total_files} ({intel.indexed_chunks_count} knowledge chunks indexed in RAG)",
        ]
        intel.architecture_summary = "\n".join(summary_parts)

        return intel


context_agent = ContextAgent()
