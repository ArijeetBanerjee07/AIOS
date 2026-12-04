"""Real codebase + Kubernetes topology scanner for the Interactive System Architecture & Flow Studio."""

from __future__ import annotations

import json
import re
from pathlib import Path

from sqlalchemy.orm import Session

from app.db.models import FinopsPolicyModel, SandboxRunModel
from app.schemas.architecture import (
    ArchEdge,
    ArchitectureGraphResponse,
    ArchNode,
    ArchRouteItem,
)
from app.services import k8s_manifest_service, project_service

_SKIP_DIRS = {".git", "node_modules", ".venv", "venv", "__pycache__", ".next", "dist", "build"}
_CODE_EXTS = {".py", ".ts", ".tsx", ".js", ".jsx", ".mjs"}


def _scan_project_workspace(project_id: str) -> dict:
    """Inspect real extracted repository/ZIP files to extract routes, env vars, imports, and code files."""
    base = Path(__file__).resolve().parent.parent.parent / "data"
    roots = [r for r in (base / "projects" / project_id, base / "uploads" / project_id) if r.exists()]

    routes: list[ArchRouteItem] = []
    env_vars: set[str] = set()
    code_files: list[str] = []
    detected_deps: set[str] = set()
    scanned_count = 0

    route_py_re = re.compile(r'@(?:app|router)\.(get|post|put|delete|patch)\(\s*["\']([^"\']+)["\']', re.IGNORECASE)
    route_js_re = re.compile(r'(?:app|router)\.(get|post|put|delete|patch)\(\s*["\']([^"\']+)["\']', re.IGNORECASE)
    env_py_re = re.compile(r'os\.(?:getenv|environ\.get)\(\s*["\']([A-Z0-9_]+)["\']')
    env_js_re = re.compile(r'process\.env\.([A-Z0-9_]+)')

    for root in roots:
        for fp in root.rglob("*"):
            if not fp.is_file():
                continue
            if any(part in _SKIP_DIRS for part in fp.parts):
                continue
            scanned_count += 1
            rel = str(fp.relative_to(root)).replace("\\", "/")
            low_name = fp.name.lower()

            if fp.suffix.lower() in _CODE_EXTS:
                code_files.append(rel)

            if scanned_count > 180 or fp.stat().st_size > 200_000:
                continue

            if fp.suffix.lower() in _CODE_EXTS or low_name in (".env.example", "requirements.txt", "package.json", "dockerfile"):
                text = fp.read_text(encoding="utf-8", errors="ignore")
                low_text = text.lower()

                for m in route_py_re.finditer(text):
                    if len(routes) < 18:
                        routes.append(ArchRouteItem(method=m.group(1).upper(), path=m.group(2), source_file=rel))
                for m in route_js_re.finditer(text):
                    if len(routes) < 18:
                        routes.append(ArchRouteItem(method=m.group(1).upper(), path=m.group(2), source_file=rel))

                for m in env_py_re.finditer(text):
                    env_vars.add(m.group(1))
                for m in env_js_re.finditer(text):
                    env_vars.add(m.group(1))
                if low_name == ".env.example":
                    for line in text.splitlines():
                        line = line.strip()
                        if line and not line.startswith("#") and "=" in line:
                            k = line.split("=", 1)[0].strip()
                            if re.match(r"^[A-Z0-9_]+$", k):
                                env_vars.add(k)

                if any(k in low_text for k in ("psycopg", "sqlalchemy", "postgresql", "postgres", "prisma", "typeorm")):
                    detected_deps.add("postgres")
                if any(k in low_text for k in ("redis", "bullmq", "celery", "ioredis")):
                    detected_deps.add("redis")
                if any(k in low_text for k in ("pinecone", "chroma", "qdrant", "pgvector", "faiss")):
                    detected_deps.add("vector")
                if any(k in low_text for k in ("groq", "openai", "gemini", "langchain", "anthropic")):
                    detected_deps.add("llm")
                if "sqlite" in low_text:
                    detected_deps.add("sqlite")

    return {
        "scanned_count": scanned_count,
        "code_files": code_files[:14],
        "routes": routes,
        "env_vars": sorted(env_vars)[:18],
        "deps": detected_deps,
    }


def build_architecture_graph(db: Session, project_id: str) -> ArchitectureGraphResponse:
    """Assemble live codebase + Kubernetes deployment + Sandbox telemetry architecture graph."""
    project = project_service.get_project(db, project_id)
    plan, provider, _sid, _rps_str, base_rps = k8s_manifest_service.get_active_plan_for_project(db, project)
    bundle = k8s_manifest_service.compile_sandbox_bundle(db, project.id, plan_override=plan)
    policy = db.query(FinopsPolicyModel).filter(FinopsPolicyModel.project_id == project.id).first()

    scan = _scan_project_workspace(project.id)
    stack = list(
        dict.fromkeys(
            (project.context_data or {}).get("detected_frameworks", [])
            + (project.context_data or {}).get("detected_languages", [])
        )
    )
    stack_low = " ".join(stack).lower()
    deps: set[str] = set(scan["deps"])
    if any(k in stack_low for k in ("postgres", "sql", "fastapi", "django")):
        deps.add("postgres")
    if any(k in stack_low for k in ("llm", "rag", "langchain", "ai")):
        deps.add("llm")

    latest_run = (
        db.query(SandboxRunModel)
        .filter(
            SandboxRunModel.project_id == project.id,
            SandboxRunModel.status.in_(["completed", "rolled_back"]),
        )
        .order_by(SandboxRunModel.created_at.desc())
        .first()
    )
    run_p95: float | None = None
    if latest_run:
        try:
            run_p95 = float(json.loads(latest_run.result_json or "{}").get("actual_p95_ms", 0.0))
        except Exception:
            run_p95 = None

    slug = k8s_manifest_service.sanitize_k8s_name(project.name)
    green_region = (getattr(policy, "greenops_region", "") if policy else "") or ""
    green_on = bool(policy and getattr(policy, "greenops_enabled", 0) and green_region)

    nodes: list[ArchNode] = [
        ArchNode(
            id="client",
            label="Users & Load Traffic",
            subtitle=f"{base_rps:.0f} Base RPS • SLA < {project.sla.max_p95_latency_ms:.0f}ms",
            category="client",
            status="active",
            metrics_badge=f"{base_rps:.0f} req/s",
            details=[
                f"Target Baseline Load: {base_rps:.0f} requests/sec",
                f"Latency Ceiling (p95): < {project.sla.max_p95_latency_ms:.0f} ms",
                "Entry protocol: HTTP/1.1 keep-alive -> Port 80",
            ],
        ),
        ArchNode(
            id="service",
            label=f"K8s Service ({slug}-svc)",
            subtitle=f"ClusterIP :80 -> :8000 • {provider.upper()}",
            category="gateway",
            status="ready",
            metrics_badge="Port 80 -> 8000",
            details=[
                f"Namespace: {bundle.sandbox_namespace}",
                "Load-balances across all healthy Ready pods",
                f"Readiness probe: GET /health:8000",
            ],
            files=["k8s/02-service.yaml", "k8s/00-namespace.yaml"],
        ),
        ArchNode(
            id="hpa",
            label="HPA Auto-Scaler",
            subtitle=f"Scale {plan.min_replicas}–{plan.max_replicas} Pods @ 70% CPU",
            category="autoscaler",
            status="ready",
            metrics_badge=f"{plan.min_replicas}–{plan.max_replicas} pods",
            details=[
                f"Min Replicas: {plan.min_replicas} • Max Replicas: {plan.max_replicas}",
                "Target Utilization: 70% average CPU",
                f"KEDA Idle Scale-to-Zero: {'Enabled' if bundle.keda_enabled else 'Always-On HPA'}",
            ],
            files=["k8s/03-hpa.yaml"] + (["k8s/06-keda-scaledobject.yaml"] if bundle.keda_enabled else []),
        ),
        ArchNode(
            id="app_pods",
            label=f"App Pods ({plan.tier})",
            subtitle=f"{plan.cpu_millicores}m CPU • {plan.memory_mb}Mi RAM • ${plan.estimated_monthly_cost_usd:.2f}/mo",
            category="compute",
            status="verified" if (latest_run and latest_run.verdict == "KEEP") else "ready",
            metrics_badge=f"{plan.cpu_millicores}m / {plan.memory_mb}Mi",
            details=[
                f"Stack: {', '.join(stack) or 'Application Service'}",
                f"Image: {bundle.container_image_name} ({bundle.dockerfile_source} Dockerfile)",
                f"Security: {'Non-Root UID 10001 ✓' if bundle.hardened else 'Standard Root (unhardened)'}",
                f"GreenOps Region: {green_region if green_on else 'Default Provider Region'}",
            ],
            files=["k8s/01-deployment.yaml", "Dockerfile"] + scan["code_files"][:4],
        ),
    ]

    edges: list[ArchEdge] = [
        ArchEdge(id="e_client_svc", source="client", target="service", label=f"{base_rps:.0f} RPS", protocol="HTTP"),
        ArchEdge(id="e_svc_pods", source="service", target="app_pods", label="Balanced Traffic", protocol=":8000"),
        ArchEdge(id="e_hpa_pods", source="hpa", target="app_pods", label="70% CPU Watch", protocol="Metrics"),
    ]

    if "postgres" in deps or "sqlite" in deps:
        db_name = "PostgreSQL / Neon DB" if "postgres" in deps else "SQLite Database"
        nodes.append(
            ArchNode(
                id="database",
                label=db_name,
                subtitle="Primary Relational Data Store",
                category="data",
                status="connected",
                metrics_badge="SQL / TLS",
                details=[
                    "Detected via codebase imports / config",
                    "Stores project workspaces, state & persistent history",
                ],
                files=[f for f in scan["code_files"] if any(k in f.lower() for k in ("db", "model", "schema", "sql"))][:4],
            )
        )
        edges.append(ArchEdge(id="e_pods_db", source="app_pods", target="database", label="Queries", protocol="TCP/SSL"))

    if "redis" in deps:
        nodes.append(
            ArchNode(
                id="cache",
                label="Redis Cache / Queue",
                subtitle="In-Memory Cache & Jobs",
                category="data",
                status="connected",
                metrics_badge="Low Latency",
                details=["Detected cache / queue client imports in codebase"],
            )
        )
        edges.append(ArchEdge(id="e_pods_cache", source="app_pods", target="cache", label="Cache R/W", protocol="RESP"))

    if "vector" in deps or "llm" in deps:
        ai_lbl = "External AI & Vector API" if ("vector" in deps and "llm" in deps) else ("External LLM API" if "llm" in deps else "Vector Search Index")
        nodes.append(
            ArchNode(
                id="ai_services",
                label=ai_lbl,
                subtitle="LLM Inference / Embeddings / RAG",
                category="ai",
                status="connected",
                metrics_badge="HTTPS API",
                details=["External model & retrieval calls discovered in code"],
                files=[f for f in scan["code_files"] if any(k in f.lower() for k in ("rag", "ai", "llm", "agent"))][:4],
            )
        )
        edges.append(ArchEdge(id="e_pods_ai", source="app_pods", target="ai_services", label="AI Inference", protocol="HTTPS"))

    guard_details = [
        f"PodDisruptionBudget: {'Included (minAvailable: 1)' if bundle.pdb_yaml else 'Not enabled'}",
        f"ResourceQuota Spend Cap: {'Included' if bundle.resource_quota_yaml else 'Not enabled'}",
        f"Cost Tags: {bundle.cost_center} / {bundle.environment}",
    ]
    nodes.append(
        ArchNode(
            id="guardrails",
            label="FinOps & Security Shield",
            subtitle="Hardened Policy" if bundle.hardened else "Standard Policy",
            category="security",
            status="hardened" if bundle.hardened else "partial",
            metrics_badge="100/100" if bundle.hardened else "Check FinOps",
            details=guard_details,
            files=[f for f, v in [("k8s/04-pdb.yaml", bundle.pdb_yaml), ("k8s/05-resourcequota.yaml", bundle.resource_quota_yaml)] if v],
        )
    )
    edges.append(ArchEdge(id="e_guard_pods", source="guardrails", target="app_pods", label="Enforces Policy", protocol="K8s API"))

    mermaid_lines = ["flowchart LR", f'  client["Users ({base_rps:.0f} RPS)"] --> service["K8s Service :80"]', f'  service --> app["{plan.tier} Pods ({plan.min_replicas}-{plan.max_replicas})"]', '  hpa["HPA 70% CPU"] -.-> app']
    if any(n.id == "database" for n in nodes):
        mermaid_lines.append('  app --> db[("PostgreSQL / DB")]')
    if any(n.id == "cache" for n in nodes):
        mermaid_lines.append('  app --> cache[("Redis Cache")]')
    if any(n.id == "ai_services" for n in nodes):
        mermaid_lines.append('  app --> ai["LLM / Vector API"]')
    mermaid_lines.append('  shield["Security & PDB Shield"] -.-> app')

    return ArchitectureGraphResponse(
        project_id=project.id,
        project_name=project.name,
        cloud_provider=provider,
        plan_tier=plan.tier,
        base_rps=base_rps,
        sla_target_ms=project.sla.max_p95_latency_ms,
        cpu_millicores=plan.cpu_millicores,
        memory_mb=plan.memory_mb,
        min_replicas=plan.min_replicas,
        max_replicas=plan.max_replicas,
        monthly_cost_usd=plan.estimated_monthly_cost_usd,
        hardened=bundle.hardened,
        greenops_region=green_region if green_on else "",
        scanned_files_count=scan["scanned_count"],
        detected_stack=stack,
        discovered_routes=scan["routes"],
        env_vars=scan["env_vars"],
        nodes=nodes,
        edges=edges,
        mermaid_diagram="\n".join(mermaid_lines),
        latest_run_id=latest_run.id if latest_run else None,
        latest_run_verdict=latest_run.verdict if latest_run else None,
        latest_run_p95_ms=round(run_p95, 1) if run_p95 is not None else None,
    )
