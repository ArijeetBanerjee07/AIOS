"""Kubernetes manifest, Auto-Dockerfile, Workload Twin, and ZIP bundle compiler."""

from __future__ import annotations

import io
import json
import math
import re
import zipfile
from pathlib import Path

from sqlalchemy.orm import Session

from app.db.models import FinopsPolicyModel, Project, SavedPlanModel
from app.schemas.advisor import OptimizationPlan
from app.schemas.project import ProjectRecord
from app.schemas.sandbox import SandboxBundleResponse
from app.services import advisor_service, project_service

WORKLOAD_TWIN_APP_PY = '''"""StrataKube Workload Twin HTTP/1.1 server for real K8s/Docker cgroup & HPA validation."""
import hashlib
import json
import os
import resource
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

DEFAULT_WORK_MS = float(os.getenv("TWIN_CPU_MS", "1.4"))
DEFAULT_MEM_KB = int(os.getenv("TWIN_MEM_KB", "128"))

_LOCK = threading.Lock()
_REQ_COUNT = 0
_LAST_WALL = time.perf_counter()
_LAST_PROC = time.process_time()


class TwinHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def _send_json(self, code: int, body: bytes) -> None:
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Connection", "keep-alive")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        global _REQ_COUNT, _LAST_WALL, _LAST_PROC
        parsed = urlparse(self.path)
        if parsed.path == "/health":
            self._send_json(200, b'{"status":"ok"}')
            return

        if parsed.path == "/stats":
            with _LOCK:
                now_w = time.perf_counter()
                now_p = time.process_time()
                dw = max(0.05, now_w - _LAST_WALL)
                dp = max(0.0, now_p - _LAST_PROC)
                cpu_cores_used = dp / dw
                _LAST_WALL = now_w
                _LAST_PROC = now_p
                count = _REQ_COUNT
            rss_kb = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
            payload = json.dumps({
                "requests_total": count,
                "cpu_cores_used": round(cpu_cores_used, 3),
                "memory_mb": round(rss_kb / 1024.0, 1),
            }).encode("utf-8")
            self._send_json(200, payload)
            return

        qs = parse_qs(parsed.query)
        cpu_ms = float(qs.get("cpu_ms", [DEFAULT_WORK_MS])[0])
        mem_kb = int(qs.get("mem_kb", [DEFAULT_MEM_KB])[0])

        with _LOCK:
            _REQ_COUNT += 1

        buf = bytearray(max(0, min(mem_kb, 32768)) * 1024)
        if len(buf) > 0:
            buf[0] = 1
            buf[-1] = 1

        deadline = time.perf_counter() + min(cpu_ms, 80.0) / 1000.0
        acc = b"stratakube"
        while time.perf_counter() < deadline:
            acc = hashlib.sha256(acc).digest()

        self._send_json(200, b'{"service":"stratakube-workload-twin","ok":true}')

    def log_message(self, format, *args):
        return


if __name__ == "__main__":
    port = int(os.getenv("PORT", "8000"))
    server = ThreadingHTTPServer(("0.0.0.0", port), TwinHandler)
    server.serve_forever()
'''

IN_CLUSTER_LOADGEN_PY = '''"""In-cluster Kubernetes HTTP/1.1 load generator (bypasses kubectl port-forward)."""
import http.client
import json
import math
import os
import time
from concurrent.futures import ThreadPoolExecutor

TARGET_HOST = os.environ["TARGET_HOST"]
BASELINE_HOST = os.getenv("BASELINE_HOST", "")
BASE_RPS = float(os.getenv("BASE_RPS", "100"))
SURGE = float(os.getenv("SURGE", "1.0"))
PROFILE = os.getenv("TRAFFIC_PROFILE", "ramp")
STEPS = int(os.getenv("STEPS", "6"))
MAX_CAP_RPS = float(os.getenv("MAX_CAP_RPS", "200"))


def mult_at(idx: int) -> float:
    frac = idx / max(STEPS - 1, 1)
    if PROFILE == "steady":
        return 1.0
    if PROFILE == "ramp":
        return 1.0 + (SURGE - 1.0) * frac
    if 0.3 <= frac <= 0.75:
        return SURGE
    return 1.0 + (SURGE - 1.0) * 0.2


def pct(vals: list[float], p: float) -> float:
    if not vals:
        return 0.0
    s = sorted(vals)
    i = min(len(s) - 1, max(0, int(math.ceil((p / 100.0) * len(s))) - 1))
    return round(s[i], 2)


def run_burst(host: str, target_rps: float, cpu_ms: float) -> tuple[list[float], int, int, float, float]:
    n_reqs = max(20, min(120, int(round(target_rps * 0.45))))
    lats: list[float] = []
    errs = 0
    ok = 0

    def worker(batch_size: int) -> tuple[list[float], int, int]:
        conn = http.client.HTTPConnection(host, 80, timeout=2.5)
        w_lats: list[float] = []
        w_ok = 0
        w_err = 0
        path = f"/?cpu_ms={cpu_ms:.2f}"
        for _ in range(batch_size):
            t0 = time.perf_counter()
            try:
                conn.request("GET", path, headers={"Connection": "keep-alive"})
                resp = conn.getresponse()
                resp.read()
                ms = (time.perf_counter() - t0) * 1000.0
                w_lats.append(ms)
                if resp.status >= 500:
                    w_err += 1
                else:
                    w_ok += 1
            except Exception:
                w_lats.append((time.perf_counter() - t0) * 1000.0)
                w_err += 1
                try:
                    conn.close()
                except Exception:
                    pass
                conn = http.client.HTTPConnection(host, 80, timeout=2.5)
        try:
            conn.close()
        except Exception:
            pass
        return w_lats, w_ok, w_err

    conns = 6
    per = max(1, n_reqs // conns)
    with ThreadPoolExecutor(max_workers=conns) as pool:
        futs = [pool.submit(worker, per) for _ in range(conns)]
        for f in futs:
            wl, wo, we = f.result()
            lats.extend(wl)
            ok += wo
            errs += we

    # Fetch live CPU/RAM from pod /stats inside cluster
    cpu_used = 0.0
    mem_mb = 28.0
    try:
        sc = http.client.HTTPConnection(host, 80, timeout=1.5)
        sc.request("GET", "/stats")
        sr = sc.getresponse()
        if sr.status == 200:
            sd = json.loads(sr.read().decode("utf-8"))
            cpu_used = float(sd.get("cpu_cores_used", 0.0))
            mem_mb = float(sd.get("memory_mb", 28.0))
        sc.close()
    except Exception:
        pass

    return lats, ok, errs, cpu_used, mem_mb


# Wait briefly for DNS readiness inside cluster
time.sleep(0.5)

for idx in range(STEPS):
    m = mult_at(idx)
    t_rps = round(BASE_RPS * m, 1)
    ratio = t_rps / max(MAX_CAP_RPS, 1.0)
    cpu_ms = 1.2 if ratio <= 0.95 else min(25.0, 1.2 + (ratio - 0.95) * 12.0)
    lats, ok, errs, cpu_used, mem_mb = run_burst(TARGET_HOST, t_rps, cpu_ms)
    total = ok + errs
    tick = {
        "type": "tick",
        "idx": idx,
        "target_rps": t_rps,
        "ok": ok,
        "errs": errs,
        "err_pct": round((errs / max(total, 1)) * 100.0, 2),
        "p50_ms": pct(lats, 50),
        "p95_ms": pct(lats, 95),
        "p99_ms": pct(lats, 99),
        "cpu_cores_used": cpu_used,
        "memory_mb": mem_mb,
    }
    print(json.dumps(tick), flush=True)
    time.sleep(0.4)

if BASELINE_HOST:
    b_rps = round(BASE_RPS * SURGE, 1)
    b_lats, b_ok, b_errs, _, _ = run_burst(BASELINE_HOST, b_rps, 1.2)
    b_tot = b_ok + b_errs
    ab = {
        "type": "baseline",
        "p50_ms": pct(b_lats, 50),
        "p95_ms": pct(b_lats, 95),
        "p99_ms": pct(b_lats, 99),
        "err_pct": round((b_errs / max(b_tot, 1)) * 100.0, 2),
        "ok": b_ok,
        "errs": b_errs,
    }
    print(json.dumps(ab), flush=True)
'''

WORKLOAD_TWIN_DOCKERFILE = """FROM python:3.12-slim
WORKDIR /app
COPY twin_server.py /app/twin_server.py
ENV PORT=8000
EXPOSE 8000
CMD ["python", "/app/twin_server.py"]
"""


def sanitize_k8s_name(name: str, fallback: str = "aios-service") -> str:
    slug = re.sub(r"[^a-z0-9-]+", "-", name.lower()).strip("-")
    return (slug or fallback)[:52]


def find_repo_dockerfile(project_id: str) -> Path | None:
    """Locate any Dockerfile extracted inside the project's workspace."""
    base = Path(__file__).resolve().parent.parent.parent / "data"
    candidates: list[Path] = []
    for folder in (base / "projects" / project_id, base / "uploads" / project_id):
        if folder.exists():
            for match in folder.rglob("Dockerfile*"):
                if match.is_file() and match.name.lower() in ("dockerfile", "dockerfile.prod"):
                    candidates.append(match)
    if not candidates:
        return None
    # Prefer top-level or backend/Dockerfile
    candidates.sort(key=lambda p: len(p.parts))
    return candidates[0]


def synthesize_stack_dockerfile(service_slug: str, stack_tags: list[str]) -> str:
    """Generate a tailored production Dockerfile when a repository/ZIP lacks one."""
    joined = " ".join(stack_tags).lower()
    if any(k in joined for k in ("next.js", "react", "express", "node", "typescript", "javascript")):
        return (
            f"# Auto-generated by StrataKube AI for {service_slug} (Node.js / SSR)\n"
            "FROM node:20-alpine AS runtime\n"
            "WORKDIR /app\n"
            "COPY package*.json ./\n"
            "RUN npm ci --omit=dev\n"
            "COPY . .\n"
            "RUN if [ -f next.config.mjs ] || [ -f next.config.js ] || [ -f next.config.ts ]; then npm run build; fi\n"
            "ENV NODE_ENV=production PORT=8000\n"
            "EXPOSE 8000\n"
            "CMD [\"npm\", \"run\", \"start\", \"--\", \"-p\", \"8000\"]\n"
        )
    if "go" in joined or "gin" in joined:
        return (
            f"# Auto-generated by StrataKube AI for {service_slug} (Go)\n"
            "FROM golang:1.23-alpine AS builder\n"
            "WORKDIR /src\n"
            "COPY go.mod go.sum* ./\n"
            "RUN go mod download\n"
            "COPY . .\n"
            "RUN CGO_ENABLED=0 GOOS=linux go build -o /out/app .\n\n"
            "FROM gcr.io/distroless/static-debian12\n"
            "COPY --from=builder /out/app /app\n"
            "ENV PORT=8000\n"
            "EXPOSE 8000\n"
            "ENTRYPOINT [\"/app\"]\n"
        )
    # Default Python (FastAPI / Flask / Django / AI-RAG)
    cmd = (
        'CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]'
        if "fastapi" in joined or "uvicorn" in joined
        else 'CMD ["gunicorn", "-b", "0.0.0.0:8000", "--workers", "2", "app:app"]'
    )
    return (
        f"# Auto-generated by StrataKube AI for {service_slug} (Python / API)\n"
        "FROM python:3.12-slim\n"
        "WORKDIR /app\n"
        "ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PORT=8000\n"
        "COPY requirements*.txt ./\n"
        "RUN pip install --no-cache-dir -r requirements.txt\n"
        "COPY . .\n"
        "EXPOSE 8000\n"
        f"{cmd}\n"
    )


def get_active_plan_for_project(
    db: Session,
    project: ProjectRecord,
) -> tuple[OptimizationPlan, str, str | None, str, float]:
    """Return active SavedPlan (or default Balanced advisor plan) + provider + saved_plan_id + base_rps."""
    saved_row = (
        db.query(SavedPlanModel)
        .filter(SavedPlanModel.project_id == project.id)
        .order_by(SavedPlanModel.is_active.desc(), SavedPlanModel.created_at.desc())
        .first()
    )
    analysis = advisor_service.analyze_project(db, project.id)
    if saved_row:
        try:
            plan = OptimizationPlan(**json.loads(saved_row.plan_json))
            return plan, saved_row.cloud_provider, saved_row.id, str(saved_row.base_rps), float(saved_row.base_rps)
        except Exception:
            pass

    balanced = next((p for p in analysis.plans if p.tier == "Balanced"), analysis.plans[0])
    return balanced, analysis.cloud_provider, None, str(analysis.base_rps), float(analysis.base_rps)


def build_policy_manifests(
    service_slug: str,
    sandbox_ns: str,
    plan: OptimizationPlan,
    cost_center: str,
    environment: str,
    base_rps: float,
) -> tuple[str, str, str]:
    """Generate PDB, ResourceQuota, and KEDA ScaledObject YAML strings from active plan & FinOps policy."""
    pdb_yaml = (
        "apiVersion: policy/v1\n"
        "kind: PodDisruptionBudget\n"
        "metadata:\n"
        f"  name: {service_slug}-pdb\n"
        f"  namespace: {sandbox_ns}\n"
        "  labels:\n"
        f"    cost-center: {cost_center}\n"
        f"    environment: {environment}\n"
        "spec:\n"
        "  minAvailable: 1\n"
        "  selector:\n"
        "    matchLabels:\n"
        f"      app: {service_slug}\n"
    )
    quota_cpu = max(2, math.ceil((plan.cpu_millicores * plan.max_replicas) / 1000.0) + 1)
    quota_mem_gi = max(2, math.ceil((plan.memory_mb * plan.max_replicas) / 1024.0) + 1)
    resource_quota_yaml = (
        "apiVersion: v1\n"
        "kind: ResourceQuota\n"
        "metadata:\n"
        "  name: aios-budget-guardrail\n"
        f"  namespace: {sandbox_ns}\n"
        "  labels:\n"
        f"    cost-center: {cost_center}\n"
        f"    environment: {environment}\n"
        "spec:\n"
        "  hard:\n"
        f'    requests.cpu: "{quota_cpu}"\n'
        f'    requests.memory: "{quota_mem_gi}Gi"\n'
        f'    pods: "{max(4, plan.max_replicas + 2)}"\n'
    )
    keda_yaml = (
        "apiVersion: keda.sh/v1alpha1\n"
        "kind: ScaledObject\n"
        "metadata:\n"
        f"  name: {service_slug}-keda\n"
        f"  namespace: {sandbox_ns}\n"
        "  labels:\n"
        f"    cost-center: {cost_center}\n"
        f"    environment: {environment}\n"
        "spec:\n"
        "  scaleTargetRef:\n"
        f"    name: {service_slug}\n"
        "  minReplicaCount: 0  # Scale to zero during idle night/weekend windows\n"
        f"  maxReplicaCount: {plan.max_replicas}\n"
        "  cooldownPeriod: 300\n"
        "  triggers:\n"
        "    - type: prometheus\n"
        "      metadata:\n"
        "        serverAddress: http://prometheus-server.monitoring.svc:9090\n"
        f'        query: sum(rate(http_requests_total{{app="{service_slug}"}}[1m]))\n'
        f'        threshold: "{max(10, int(round(base_rps / max(plan.max_replicas, 1))))}"\n'
    )
    return pdb_yaml, resource_quota_yaml, keda_yaml


FIXABLE_RULE_IDS = ("pdb", "non_root", "resource_quota", "finops_labels")


def get_policy_fixed_rules(policy: FinopsPolicyModel | None) -> set[str]:
    """Resolve active policy check IDs consistently across legacy hardened flag and per-rule JSON."""
    if not policy:
        return set()
    if policy.fixed_rules_json:
        try:
            loaded = json.loads(policy.fixed_rules_json)
            if isinstance(loaded, list):
                return {str(r) for r in loaded if str(r) in FIXABLE_RULE_IDS}
        except Exception:
            pass
    return set(FIXABLE_RULE_IDS) if policy.hardened else set()


def compile_sandbox_bundle(
    db: Session,
    project_id: str,
    image_override: str | None = None,
    plan_override: OptimizationPlan | None = None,
) -> SandboxBundleResponse:
    """Compile Namespace, Deployment, HPA, Service, Dockerfile, and hardened FinOps manifests."""
    project = project_service.get_project(db, project_id)
    plan, _provider, _saved_id, _rps_str, base_rps = get_active_plan_for_project(db, project)
    if plan_override is not None:
        plan = plan_override

    policy = db.query(FinopsPolicyModel).filter(FinopsPolicyModel.project_id == project.id).first()
    fixed_rules = get_policy_fixed_rules(policy)
    hardened = all(r in fixed_rules for r in FIXABLE_RULE_IDS)
    has_labels = "finops_labels" in fixed_rules
    has_non_root = "non_root" in fixed_rules
    has_pdb = "pdb" in fixed_rules
    has_quota = "resource_quota" in fixed_rules
    keda_enabled = bool(policy and policy.keda_enabled)
    greenops_enabled = bool(policy and getattr(policy, "greenops_enabled", 0))
    greenops_region = (getattr(policy, "greenops_region", "") if policy else "") or ""
    cost_center = (policy.cost_center if policy else "aios-platform") or "aios-platform"
    environment = (policy.environment if policy else "production") or "production"

    service_slug = sanitize_k8s_name(project.name)
    sandbox_ns = f"aios-sandbox-{project.id[:8]}"
    stack_tags = (project.context_data or {}).get("detected_frameworks", []) + (
        project.context_data or {}
    ).get("detected_languages", [])

    repo_df = find_repo_dockerfile(project.id)
    if repo_df and repo_df.exists():
        dockerfile_text = repo_df.read_text(encoding="utf-8", errors="ignore")
        dockerfile_source = "repository"
    else:
        dockerfile_text = synthesize_stack_dockerfile(service_slug, stack_tags)
        dockerfile_source = "synthesized"

    image_name = image_override or project.docker_image or f"stratakube/{service_slug}:sandbox"
    cpu_req = max(100, int(plan.cpu_millicores))
    cpu_lim = max(cpu_req + 150, int(round(cpu_req * 1.6 / 50.0) * 50))
    mem_req = max(128, int(plan.memory_mb))
    mem_lim = max(mem_req + 128, int(round(mem_req * 1.35 / 64.0) * 64))

    lower_stack = " ".join(stack_tags).lower()
    twin_cpu_ms = "2.2" if any(k in lower_stack for k in ("torch", "rag", "langchain", "llm")) else "1.2"

    ns_finops_labels = (
        f"    cost-center: {cost_center}\n    environment: {environment}\n" if has_labels else ""
    )
    ns_green_labels = (
        f"    topology.kubernetes.io/region: {greenops_region}\n    greenops.stratakube.ai/enabled: \"true\"\n"
        if greenops_enabled and greenops_region
        else ""
    )
    namespace_yaml = (
        "apiVersion: v1\n"
        "kind: Namespace\n"
        "metadata:\n"
        f"  name: {sandbox_ns}\n"
        "  labels:\n"
        "    app.kubernetes.io/managed-by: stratakube-aios\n"
        f"    aios.project: {service_slug}\n"
        f"{ns_finops_labels}"
        f"{ns_green_labels}"
    )

    pod_sec_ctx = (
        "      securityContext:\n"
        "        runAsNonRoot: true\n"
        "        runAsUser: 10001\n"
        "        runAsGroup: 10001\n"
        "        seccompProfile:\n"
        "          type: RuntimeDefault\n"
        if has_non_root
        else ""
    )
    container_sec_ctx = (
        "          securityContext:\n"
        "            allowPrivilegeEscalation: false\n"
        "            capabilities:\n"
        '              drop: ["ALL"]\n'
        if has_non_root
        else ""
    )
    dep_finops_labels = (
        f"    cost-center: {cost_center}\n    environment: {environment}\n" if has_labels else ""
    )
    dep_green_labels = (
        f"    topology.kubernetes.io/region: {greenops_region}\n    greenops.stratakube.ai/region: {greenops_region}\n"
        if greenops_enabled and greenops_region
        else ""
    )
    pod_finops_labels = (
        f"        cost-center: {cost_center}\n        environment: {environment}\n" if has_labels else ""
    )
    pod_green_labels = (
        f"        topology.kubernetes.io/region: {greenops_region}\n"
        if greenops_enabled and greenops_region
        else ""
    )

    deployment_yaml = (
        "apiVersion: apps/v1\n"
        "kind: Deployment\n"
        "metadata:\n"
        f"  name: {service_slug}\n"
        f"  namespace: {sandbox_ns}\n"
        "  labels:\n"
        f"    app: {service_slug}\n"
        f"    aios-tier: {sanitize_k8s_name(plan.tier, 'custom')}\n"
        f"{dep_finops_labels}"
        f"{dep_green_labels}"
        "spec:\n"
        f"  replicas: {max(1, plan.min_replicas)}\n"
        "  selector:\n"
        "    matchLabels:\n"
        f"      app: {service_slug}\n"
        "  template:\n"
        "    metadata:\n"
        "      labels:\n"
        f"        app: {service_slug}\n"
        f"{pod_finops_labels}"
        f"{pod_green_labels}"
        "    spec:\n"
        f"{pod_sec_ctx}"
        "      containers:\n"
        f"        - name: {service_slug}\n"
        f"          image: {image_name}\n"
        "          imagePullPolicy: IfNotPresent\n"
        f"{container_sec_ctx}"
        "          ports:\n"
        "            - containerPort: 8000\n"
        "          env:\n"
        f'            - name: TWIN_CPU_MS\n              value: "{twin_cpu_ms}"\n'
        "          resources:\n"
        "            requests:\n"
        f'              cpu: "{cpu_req}m"\n'
        f'              memory: "{mem_req}Mi"\n'
        "            limits:\n"
        f'              cpu: "{cpu_lim}m"\n'
        f'              memory: "{mem_lim}Mi"\n'
        "          readinessProbe:\n"
        "            httpGet:\n"
        "              path: /health\n"
        "              port: 8000\n"
        "            initialDelaySeconds: 2\n"
        "            periodSeconds: 3\n"
        "          livenessProbe:\n"
        "            httpGet:\n"
        "              path: /health\n"
        "              port: 8000\n"
        "            initialDelaySeconds: 5\n"
        "            periodSeconds: 10\n"
    )

    hpa_yaml = (
        "apiVersion: autoscaling/v2\n"
        "kind: HorizontalPodAutoscaler\n"
        "metadata:\n"
        f"  name: {service_slug}-hpa\n"
        f"  namespace: {sandbox_ns}\n"
        "spec:\n"
        "  scaleTargetRef:\n"
        "    apiVersion: apps/v1\n"
        "    kind: Deployment\n"
        f"    name: {service_slug}\n"
        f"  minReplicas: {max(1, plan.min_replicas)}\n"
        f"  maxReplicas: {max(plan.min_replicas, plan.max_replicas)}\n"
        "  metrics:\n"
        "    - type: Resource\n"
        "      resource:\n"
        "        name: cpu\n"
        "        target:\n"
        "          type: Utilization\n"
        "          averageUtilization: 70\n"
    )

    service_yaml = (
        "apiVersion: v1\n"
        "kind: Service\n"
        "metadata:\n"
        f"  name: {service_slug}-svc\n"
        f"  namespace: {sandbox_ns}\n"
        "spec:\n"
        "  type: ClusterIP\n"
        "  selector:\n"
        f"    app: {service_slug}\n"
        "  ports:\n"
        "    - name: http\n"
        "      port: 80\n"
        "      targetPort: 8000\n"
    )

    all_pdb, all_quota, all_keda = build_policy_manifests(
        service_slug=service_slug,
        sandbox_ns=sandbox_ns,
        plan=plan,
        cost_center=cost_center,
        environment=environment,
        base_rps=base_rps,
    )

    return SandboxBundleResponse(
        project_id=project.id,
        plan_tier=plan.tier,
        sandbox_namespace=sandbox_ns,
        container_image_name=image_name,
        dockerfile_source=dockerfile_source,
        hardened=hardened,
        keda_enabled=keda_enabled,
        cost_center=cost_center,
        environment=environment,
        namespace_yaml=namespace_yaml,
        deployment_yaml=deployment_yaml,
        hpa_yaml=hpa_yaml,
        service_yaml=service_yaml,
        pdb_yaml=all_pdb if has_pdb else "",
        resource_quota_yaml=all_quota if has_quota else "",
        keda_yaml=all_keda if keda_enabled else "",
        dockerfile=dockerfile_text,
    )


def build_bundle_zip_bytes(bundle: SandboxBundleResponse) -> bytes:
    """Package compiled Kubernetes manifests + Dockerfile into an in-memory ZIP archive."""
    mem = io.BytesIO()
    with zipfile.ZipFile(mem, mode="w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("k8s/00-namespace.yaml", bundle.namespace_yaml)
        zf.writestr("k8s/01-deployment.yaml", bundle.deployment_yaml)
        zf.writestr("k8s/02-service.yaml", bundle.service_yaml)
        zf.writestr("k8s/03-hpa.yaml", bundle.hpa_yaml)
        if bundle.pdb_yaml:
            zf.writestr("k8s/04-pdb.yaml", bundle.pdb_yaml)
        if bundle.resource_quota_yaml:
            zf.writestr("k8s/05-resourcequota.yaml", bundle.resource_quota_yaml)
        if bundle.keda_yaml:
            zf.writestr("k8s/06-keda-scaledobject.yaml", bundle.keda_yaml)
        zf.writestr("Dockerfile", bundle.dockerfile)
        zf.writestr(
            "README.md",
            f"# StrataKube AI Deployable Bundle ({bundle.plan_tier})\n\n"
            f"- Sandbox Namespace: `{bundle.sandbox_namespace}`\n"
            f"- Container Image: `{bundle.container_image_name}`\n"
            f"- Dockerfile Source: `{bundle.dockerfile_source}`\n"
            f"- Production Security & FinOps Fixes Applied: `{'Yes (Non-Root, PDB, Quota, Billing Tags)' if bundle.hardened else 'No'}`\n"
            f"- Off-Peak Scale-to-Zero (KEDA): `{'Enabled' if bundle.keda_enabled else 'Disabled'}`\n\n"
            "## Deploy Locally\n"
            "```bash\n"
            "kubectl apply -f k8s/\n"
            "```\n",
        )
    mem.seek(0)
    return mem.read()


def build_baseline_k8s_yaml(
    service_slug: str,
    sandbox_ns: str,
    image_name: str,
    cpu_millicores: int,
    memory_mb: int,
    replicas: int,
) -> str:
    """Build Unoptimized Baseline Deployment + Service inside the same sandbox namespace for true A/B Duel."""
    base_name = f"{service_slug}-baseline"
    cpu_req = max(100, int(cpu_millicores))
    cpu_lim = max(cpu_req + 150, int(round(cpu_req * 1.5 / 50.0) * 50))
    mem_req = max(128, int(memory_mb))
    mem_lim = max(mem_req + 128, int(round(mem_req * 1.35 / 64.0) * 64))
    reps = max(1, min(4, int(replicas)))

    dep = (
        "apiVersion: apps/v1\n"
        "kind: Deployment\n"
        "metadata:\n"
        f"  name: {base_name}\n"
        f"  namespace: {sandbox_ns}\n"
        "  labels:\n"
        f"    app: {base_name}\n"
        "    aios-role: baseline\n"
        "spec:\n"
        f"  replicas: {reps}\n"
        "  selector:\n"
        "    matchLabels:\n"
        f"      app: {base_name}\n"
        "  template:\n"
        "    metadata:\n"
        "      labels:\n"
        f"        app: {base_name}\n"
        "        aios-role: baseline\n"
        "    spec:\n"
        "      containers:\n"
        f"        - name: {base_name}\n"
        f"          image: {image_name}\n"
        "          imagePullPolicy: IfNotPresent\n"
        "          ports:\n"
        "            - containerPort: 8000\n"
        "          resources:\n"
        "            requests:\n"
        f'              cpu: "{cpu_req}m"\n'
        f'              memory: "{mem_req}Mi"\n'
        "            limits:\n"
        f'              cpu: "{cpu_lim}m"\n'
        f'              memory: "{mem_lim}Mi"\n'
        "          readinessProbe:\n"
        "            httpGet:\n"
        "              path: /health\n"
        "              port: 8000\n"
        "            initialDelaySeconds: 2\n"
        "            periodSeconds: 3\n"
    )
    svc = (
        "apiVersion: v1\n"
        "kind: Service\n"
        "metadata:\n"
        f"  name: {base_name}-svc\n"
        f"  namespace: {sandbox_ns}\n"
        "spec:\n"
        "  type: ClusterIP\n"
        "  selector:\n"
        f"    app: {base_name}\n"
        "  ports:\n"
        "    - name: http\n"
        "      port: 80\n"
        "      targetPort: 8000\n"
    )
    return f"{dep}\n---\n{svc}"


def build_loadgen_k8s_yaml(
    run_id: str,
    sandbox_ns: str,
    twin_image: str,
    target_host: str,
    baseline_host: str,
    base_rps: float,
    surge: float,
    profile: str,
    steps: int,
    max_cap_rps: float,
) -> tuple[str, str]:
    """Build ConfigMap + Pod running in-cluster loadgen.py directly over Kubernetes DNS."""
    pod_name = f"aios-loadgen-{run_id[:8]}"
    cm_name = f"aios-loadgen-script-{run_id[:8]}"
    indented_script = "\n".join(f"    {line}" for line in IN_CLUSTER_LOADGEN_PY.splitlines())

    cm_yaml = (
        "apiVersion: v1\n"
        "kind: ConfigMap\n"
        "metadata:\n"
        f"  name: {cm_name}\n"
        f"  namespace: {sandbox_ns}\n"
        "data:\n"
        "  loadgen.py: |\n"
        f"{indented_script}\n"
    )

    pod_yaml = (
        "apiVersion: v1\n"
        "kind: Pod\n"
        "metadata:\n"
        f"  name: {pod_name}\n"
        f"  namespace: {sandbox_ns}\n"
        "  labels:\n"
        "    app: aios-loadgen\n"
        "spec:\n"
        "  restartPolicy: Never\n"
        "  containers:\n"
        "    - name: loadgen\n"
        f"      image: {twin_image}\n"
        "      imagePullPolicy: IfNotPresent\n"
        '      command: ["python", "-u", "/scripts/loadgen.py"]\n'
        "      env:\n"
        f'        - name: TARGET_HOST\n          value: "{target_host}"\n'
        f'        - name: BASELINE_HOST\n          value: "{baseline_host}"\n'
        f'        - name: BASE_RPS\n          value: "{base_rps}"\n'
        f'        - name: SURGE\n          value: "{surge}"\n'
        f'        - name: TRAFFIC_PROFILE\n          value: "{profile}"\n'
        f'        - name: STEPS\n          value: "{steps}"\n'
        f'        - name: MAX_CAP_RPS\n          value: "{max_cap_rps}"\n'
        "      volumeMounts:\n"
        "        - name: script-vol\n"
        "          mountPath: /scripts\n"
        "  volumes:\n"
        "    - name: script-vol\n"
        "      configMap:\n"
        f"        name: {cm_name}\n"
    )
    return pod_name, f"{cm_yaml}\n---\n{pod_yaml}"
