"""Kubernetes Sandbox runner: Pre-Flight validation, Safety Gate, K8s/Docker/Simulator drivers, A/B duel & rollback."""

from __future__ import annotations

import json
import math
import shutil
import socket
import subprocess
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import httpx
from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from app.db.models import SandboxRunModel
from app.db.session import SessionLocal
from app.schemas.advisor import OptimizationPlan
from app.schemas.project import ProjectRecord
from app.schemas.sandbox import (
    ABComparisonResult,
    ClusterProofData,
    ContainerSource,
    DriverMode,
    PodStateItem,
    SafetyCheckItem,
    SandboxPreflightResponse,
    SandboxRunCreate,
    SandboxRunRecord,
    TelemetryPoint,
    TrafficProfile,
)
from app.services import advisor_service, project_service
from app.services.k8s_manifest_service import (
    WORKLOAD_TWIN_APP_PY,
    WORKLOAD_TWIN_DOCKERFILE,
    build_baseline_k8s_yaml,
    build_loadgen_k8s_yaml,
    compile_sandbox_bundle,
    find_repo_dockerfile,
    get_active_plan_for_project,
    sanitize_k8s_name,
)

PROTECTED_NAMESPACES = {"default", "kube-system", "kube-public", "kube-node-lease"}
WORKLOAD_TWIN_IMAGE = "stratakube/workload-twin:v3"
_ABORT_EVENTS: dict[str, threading.Event] = {}


def _run_cli(args: list[str], timeout: float = 5.0, stdin_text: str | None = None) -> tuple[int, str, str]:
    try:
        proc = subprocess.run(
            args,
            input=stdin_text,
            capture_output=True,
            text=True,
            timeout=timeout,
        )
        return proc.returncode, (proc.stdout or "").strip(), (proc.stderr or "").strip()
    except subprocess.TimeoutExpired:
        return 124, "", "Command timed out"
    except FileNotFoundError:
        return 127, "", f"{args[0]} CLI not found"
    except Exception as exc:
        return 1, "", str(exc)


def _find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def run_preflight(db: Session, project_id: str) -> SandboxPreflightResponse:
    """Inspect Docker Engine, Kubernetes cluster, Metrics Server, and repo Dockerfile independently."""
    project = project_service.get_project(db, project_id)
    stack_tags = (project.context_data or {}).get("detected_frameworks", []) + (
        project.context_data or {}
    ).get("detected_languages", [])

    docker_code, docker_out, _ = _run_cli(["docker", "info", "--format", "{{.ServerVersion}}"], timeout=4.0)
    docker_running = docker_code == 0 and bool(docker_out)
    docker_msg = (
        f"Docker Engine v{docker_out} running"
        if docker_running
        else "Docker Desktop is not running. Start Docker Desktop first."
    )

    ctx_code, ctx_out, _ = _run_cli(["kubectl", "config", "current-context"], timeout=3.0)
    k8s_ready = False
    k8s_msg = "Kubernetes cluster not enabled. Turn on Kubernetes inside Docker Desktop settings."
    if ctx_code == 0 and ctx_out:
        info_code, _, _ = _run_cli(["kubectl", "get", "namespaces"], timeout=4.0)
        if info_code == 0:
            k8s_ready = True
            k8s_msg = f"Kubernetes cluster ready (context: {ctx_out})"
        else:
            k8s_msg = f"Context '{ctx_out}' found, but cluster API is unreachable. Ensure Docker Desktop Kubernetes is running."

    metrics_ready = False
    metrics_msg = "Not probed (Kubernetes cluster offline)"
    if k8s_ready:
        m_code, m_out, _ = _run_cli(
            ["kubectl", "get", "apiservice", "v1beta1.metrics.k8s.io", "-o", "jsonpath={.status.conditions[0].status}"],
            timeout=3.0,
        )
        metrics_ready = m_code == 0 and "True" in m_out
        metrics_msg = (
            "Metrics Server active (live pod CPU/RAM & HPA supported)"
            if metrics_ready
            else "Metrics Server optional — Workload Twin reports live pod CPU & RAM directly."
        )

    repo_df = find_repo_dockerfile(project.id)
    detected_df_rel = str(repo_df.name) if repo_df else None
    if repo_df:
        try:
            proj_root = Path(__file__).resolve().parent.parent.parent / "data" / "projects" / project.id
            detected_df_rel = str(repo_df.relative_to(proj_root)).replace("\\", "/")
        except Exception:
            detected_df_rel = repo_df.name

    rec_source: ContainerSource = "workload_twin"
    rec_driver: DriverMode = "kubernetes" if k8s_ready else ("docker" if docker_running else "simulator")

    setup_steps: list[str] = []
    if not docker_running:
        setup_steps.append("1. Open Docker Desktop on Windows and wait until 'Engine running' appears at bottom-left.")
    if not k8s_ready:
        setup_steps.append(
            "2. Inside Docker Desktop, go to Settings → Kubernetes → check 'Enable Kubernetes' → click 'Apply & Restart'."
        )
    if not repo_df and not project.docker_image:
        setup_steps.append(
            "No Dockerfile detected in this repo — StrataKube AI automatically synthesized one and runs real pods via Workload Twin."
        )

    return SandboxPreflightResponse(
        docker_running=docker_running,
        docker_version=docker_out if docker_running else None,
        docker_message=docker_msg,
        k8s_ready=k8s_ready,
        k8s_context=ctx_out if ctx_code == 0 else None,
        k8s_message=k8s_msg,
        metrics_server_ready=metrics_ready,
        metrics_server_message=metrics_msg,
        detected_dockerfile_path=detected_df_rel,
        project_docker_image=project.docker_image,
        detected_stack=stack_tags[:8],
        recommended_container_source=rec_source,
        recommended_driver=rec_driver,
        setup_steps=setup_steps,
    )


def evaluate_safety_gate(
    namespace: str,
    plan: OptimizationPlan,
    duration_seconds: int,
) -> tuple[bool, list[SafetyCheckItem]]:
    """Run hard pre-flight Policy & Safety Gate checks before starting any container or cluster work."""
    checks: list[SafetyCheckItem] = [
        SafetyCheckItem(
            rule="Namespace Isolation",
            passed=namespace not in PROTECTED_NAMESPACES and namespace.startswith("aios-sandbox-"),
            detail=f"Target namespace '{namespace}' isolated from production namespaces",
        ),
        SafetyCheckItem(
            rule="Max Replica Ceiling",
            passed=plan.max_replicas <= 12,
            detail=f"HPA max {plan.max_replicas} pods (hard safety cap <= 12 pods)",
        ),
        SafetyCheckItem(
            rule="Per-Pod Resource Cap",
            passed=plan.cpu_millicores <= 4000 and plan.memory_mb <= 8192,
            detail=f"{plan.cpu_millicores}m CPU / {plan.memory_mb}Mi RAM within sandbox ceiling (<= 4000m / 8192Mi)",
        ),
        SafetyCheckItem(
            rule="Bounded Run Window",
            passed=2 <= duration_seconds <= 60,
            detail=f"Run duration {duration_seconds}s within sandbox window (<= 60s)",
        ),
    ]
    return all(c.passed for c in checks), checks


def _multiplier_at_step(profile: TrafficProfile, surge: float, step_idx: int, total_steps: int) -> float:
    frac = step_idx / max(total_steps - 1, 1)
    if profile == "steady":
        return 1.0
    if profile == "ramp":
        return 1.0 + (surge - 1.0) * frac
    if 0.3 <= frac <= 0.75:
        return surge
    return 1.0 + (surge - 1.0) * 0.2


def _ensure_workload_twin_image() -> tuple[bool, str]:
    """Build local stratakube/workload-twin:v2 once if missing from Docker Desktop."""
    code, out, _ = _run_cli(["docker", "images", "-q", WORKLOAD_TWIN_IMAGE], timeout=4.0)
    if code == 0 and out:
        return True, f"Using cached {WORKLOAD_TWIN_IMAGE}"

    # Check if previous twin image or python:3.12-slim is already local to avoid remote DockerHub auth calls
    base_image = "python:3.12-slim"
    for candidate in ("stratakube/workload-twin:v2", "stratakube/workload-twin:latest"):
        prev_code, prev_out, _ = _run_cli(["docker", "images", "-q", candidate], timeout=4.0)
        if prev_code == 0 and prev_out:
            base_image = candidate
            break

    tmpdir = Path(tempfile.mkdtemp(prefix="aios-twin-"))
    try:
        (tmpdir / "twin_server.py").write_text(WORKLOAD_TWIN_APP_PY, encoding="utf-8")
        dockerfile_src = WORKLOAD_TWIN_DOCKERFILE.replace("FROM python:3.12-slim", f"FROM {base_image}")
        (tmpdir / "Dockerfile").write_text(dockerfile_src, encoding="utf-8")
        b_code, _, b_err = _run_cli(
            ["docker", "build", "--pull=false", "-t", WORKLOAD_TWIN_IMAGE, str(tmpdir)],
            timeout=90.0,
        )
        if b_code == 0:
            return True, f"Built {WORKLOAD_TWIN_IMAGE} on Docker Desktop"
        return False, f"Failed to build workload twin image: {b_err}"
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)


def _prepare_container_image(
    project: ProjectRecord,
    container_source: str,
    logs: list[str],
) -> tuple[bool, str]:
    """Resolve or build container image according to the selected 3-layer source strategy."""
    repo_df = find_repo_dockerfile(project.id)
    slug = sanitize_k8s_name(project.name)

    if container_source == "project_image":
        if project.docker_image:
            logs.append(f"[Image] Using project image: {project.docker_image}")
            return True, project.docker_image
        if repo_df:
            tag = f"stratakube/{slug}:sandbox"
            logs.append(f"[Image] Building repository Dockerfile at {repo_df}...")
            code, _, err = _run_cli(["docker", "build", "-f", str(repo_df), "-t", tag, str(repo_df.parent)], timeout=120.0)
            if code == 0:
                logs.append(f"[Image] Built {tag} successfully.")
                return True, tag
            logs.append(f"[Image] Repo Dockerfile build failed ({err[:160]}); using Workload Twin.")
    elif container_source == "auto_dockerfile":
        logs.append("[Image] Using Auto-Generated stack Dockerfile with Workload Twin runtime.")

    ok, msg = _ensure_workload_twin_image()
    logs.append(f"[Image] {msg}")
    return ok, WORKLOAD_TWIN_IMAGE


def _fire_http_burst(url: str, target_rps: float, max_rps: float) -> tuple[list[float], int, int]:
    """Send paced HTTP keep-alive requests using httpx so port-forward never stalls from connection storms."""
    # Scale probe batch smoothly proportionally to target RPS without overwhelming single local tunnel
    load_ratio = target_rps / max(max_rps, 1.0)
    total_requests = max(6, min(32, int(round(target_rps / 12.0))))
    latencies_ms: list[float] = []
    errors = 0

    # Extra per-request workload query when load pushes toward/past saturation
    cpu_ms_param = 1.2 if load_ratio <= 0.9 else min(18.0, 1.2 + (load_ratio - 0.9) * 10.0)
    target = f"{url}?cpu_ms={cpu_ms_param:.1f}"

    limits = httpx.Limits(max_connections=4, max_keepalive_connections=4)
    with httpx.Client(timeout=3.0, limits=limits) as client:
        def single_call() -> tuple[float, bool]:
            t0 = time.perf_counter()
            try:
                r = client.get(target)
                return (time.perf_counter() - t0) * 1000.0, r.status_code >= 500
            except Exception:
                return (time.perf_counter() - t0) * 1000.0, True

        with ThreadPoolExecutor(max_workers=4) as pool:
            futures = [pool.submit(single_call) for _ in range(total_requests)]
            for fut in futures:
                ms, is_err = fut.result()
                latencies_ms.append(ms)
                if is_err:
                    errors += 1

    return latencies_ms, errors, total_requests


def _fetch_pod_runtime_stats(stats_url: str) -> tuple[float, float] | None:
    """Query Workload Twin /stats for real in-container CPU cores used & RSS memory MB."""
    try:
        with httpx.Client(timeout=1.5) as c:
            r = c.get(stats_url)
            if r.status_code == 200:
                d = r.json()
                return float(d.get("cpu_cores_used", 0.0)), float(d.get("memory_mb", 0.0))
    except Exception:
        pass
    return None


def _percentile(vals: list[float], pct: float) -> float:
    if not vals:
        return 0.0
    ordered = sorted(vals)
    idx = min(len(ordered) - 1, max(0, int(math.ceil((pct / 100.0) * len(ordered))) - 1))
    return round(ordered[idx], 1)


def _compute_ab_comparison(
    project: ProjectRecord,
    plan: OptimizationPlan,
    provider: str,
    candidate_p95: float,
    candidate_err_pct: float,
    candidate_pods_peak: int,
    surge_multiplier: float,
    base_rps: float,
    measured_baseline_p95: float | None = None,
    measured_baseline_err: float | None = None,
) -> ABComparisonResult:
    """Compute side-by-side Baseline vs Candidate validation scorecard."""
    baseline_cost = advisor_service.estimate_monthly_cost(
        project.workload.cpu_millicores,
        project.workload.memory_mb,
        project.workload.replicas,
        cloud_provider=provider,  # type: ignore[arg-type]
    )
    if measured_baseline_p95 is not None and measured_baseline_err is not None:
        baseline_p95 = round(measured_baseline_p95, 1)
        baseline_err = round(measured_baseline_err, 2)
    else:
        baseline_cap_rps = max(10.0, (project.workload.cpu_millicores / 1000.0) * project.workload.replicas * 220.0)
        demand = base_rps * surge_multiplier
        baseline_load_ratio = demand / baseline_cap_rps
        baseline_p95 = round(project.workload.p95_latency_ms * (0.65 + 0.4 * (baseline_load_ratio ** 1.35)), 1)
        baseline_err = round(max(0.0, (baseline_load_ratio - 1.05) * 14.0), 2) if baseline_load_ratio > 1.05 else 0.0

    savings_pct = round(((baseline_cost - plan.estimated_monthly_cost_usd) / max(baseline_cost, 1.0)) * 100.0, 1)
    sla = project.sla.max_p95_latency_ms

    if candidate_err_pct <= 2.0 and candidate_p95 <= sla and (
        plan.estimated_monthly_cost_usd <= baseline_cost or baseline_p95 > sla
    ):
        winner = "candidate"
        summary = (
            f"{plan.tier} wins: {abs(savings_pct):.0f}% {'cheaper' if savings_pct >= 0 else 'higher cost'} "
            f"(${plan.estimated_monthly_cost_usd:.0f} vs ${baseline_cost:.0f}/mo) with "
            f"{candidate_p95:.1f}ms vs {baseline_p95:.1f}ms p95 under {surge_multiplier:.1f}x surge."
        )
    elif baseline_p95 <= sla and candidate_p95 > sla:
        winner = "baseline"
        summary = (
            f"Baseline outperformed under {surge_multiplier:.1f}x load ({baseline_p95:.1f}ms vs "
            f"{candidate_p95:.1f}ms p95); {plan.tier} needs extra pod capacity or CPU."
        )
    else:
        winner = "tie"
        summary = f"Both configs tracked closely ({candidate_p95:.1f}ms vs {baseline_p95:.1f}ms p95)."

    return ABComparisonResult(
        baseline_monthly_cost_usd=baseline_cost,
        baseline_cpu_millicores=project.workload.cpu_millicores,
        baseline_memory_mb=project.workload.memory_mb,
        baseline_replicas=project.workload.replicas,
        baseline_p95_ms=baseline_p95,
        baseline_error_pct=baseline_err,
        candidate_tier=plan.tier,
        candidate_monthly_cost_usd=plan.estimated_monthly_cost_usd,
        candidate_cpu_millicores=plan.cpu_millicores,
        candidate_memory_mb=plan.memory_mb,
        candidate_replicas_peak=candidate_pods_peak,
        candidate_p95_ms=candidate_p95,
        candidate_error_pct=candidate_err_pct,
        cost_savings_pct=savings_pct,
        winner=winner,
        summary=summary,
    )


def _persist_run_state(
    db: Session,
    run_id: str,
    status_val: str,
    progress_pct: int,
    verdict: str,
    verdict_reason: str | None,
    result_payload: dict[str, Any],
    completed: bool = False,
) -> None:
    row = db.query(SandboxRunModel).filter(SandboxRunModel.id == run_id).first()
    if not row:
        return
    row.status = status_val
    row.progress_pct = progress_pct
    row.verdict = verdict
    row.verdict_reason = verdict_reason
    row.result_json = json.dumps(result_payload)
    if completed:
        row.completed_at = datetime.now(timezone.utc)
    db.commit()


def _execute_simulator_run(
    db: Session,
    run_id: str,
    project: ProjectRecord,
    plan: OptimizationPlan,
    provider: str,
    base_rps: float,
    payload: SandboxRunCreate,
    safety_checks: list[SafetyCheckItem],
    abort_event: threading.Event,
) -> None:
    """Calibrated M/M/c + HPA sandbox simulation loop (fast_mode keeps pytest under ~1s)."""
    total_steps = 5 if payload.fast_mode else max(6, min(15, payload.duration_seconds // 2))
    sleep_sec = 0.04 if payload.fast_mode else max(0.75, payload.duration_seconds / total_steps)
    sla = project.sla.max_p95_latency_ms

    logs = [
        f"[Safety Gate] All {len(safety_checks)} pre-flight rules passed.",
        f"[Simulator] Staging {plan.tier} ({plan.cpu_millicores}m CPU, {plan.memory_mb}Mi, {plan.min_replicas}-{plan.max_replicas} pods).",
        f"[Load Generator] Starting {payload.traffic_profile.upper()} traffic profile ({base_rps:.0f} RPS -> {payload.surge_multiplier:.1f}x surge).",
    ]
    timeline: list[dict] = []
    all_p95s: list[float] = []
    all_errs: list[float] = []
    peak_pods = plan.min_replicas
    oom_kills = 0
    service_slug = sanitize_k8s_name(project.name)
    live_pods: list[dict] = []

    for idx in range(total_steps):
        if abort_event.is_set():
            logs.append("[Abort] Run aborted cleanly by user.")
            _persist_run_state(
                db,
                run_id,
                "aborted",
                int((idx / total_steps) * 100),
                "ABORTED",
                "Run aborted manually by user.",
                {
                    "current_stage": "Aborted",
                    "predicted_p95_ms": plan.estimated_p95_latency_ms,
                    "sla_target_ms": sla,
                    "base_rps": base_rps,
                    "safety_checks": [c.model_dump() for c in safety_checks],
                    "timeline": timeline,
                    "live_pods": [],
                    "logs": logs,
                },
                completed=True,
            )
            return

        time.sleep(sleep_sec)
        mult = _multiplier_at_step(payload.traffic_profile, payload.surge_multiplier, idx, total_steps)
        target_rps = round(base_rps * mult, 1)

        per_pod_cap = max(20.0, plan.max_supported_rps / max(plan.max_replicas, 1))
        desired_pods = max(plan.min_replicas, min(plan.max_replicas, math.ceil(target_rps / (per_pod_cap * 0.8))))
        active_pods = desired_pods
        peak_pods = max(peak_pods, active_pods)

        load_ratio = target_rps / max(plan.max_supported_rps, 1.0)
        avg_cpu_pct = min(99.0, round((target_rps / (active_pods * per_pod_cap)) * 72.0, 1))
        est_p95 = round(plan.estimated_p95_latency_ms * max(0.95, 0.55 + 0.45 * (load_ratio ** 1.45)), 1)
        actual_p95 = round(est_p95 * (1.02 if load_ratio <= 1.0 else 1.18 + (load_ratio - 1.0) * 0.45), 1)
        err_pct = round(max(0.0, (load_ratio - 1.02) * 12.5), 2) if load_ratio > 1.02 else 0.0

        if plan.memory_mb < 320 and load_ratio > 1.25 and oom_kills == 0:
            oom_kills = 1
            logs.append(f"[Watchdog] Simulated pod {service_slug}-pod-{active_pods} hit OOMKilled under {target_rps:.0f} RPS!")

        live_pods = []
        for p_idx in range(1, active_pods + 1):
            is_oom = oom_kills > 0 and p_idx == active_pods
            is_scaling = p_idx == active_pods and idx > 0 and active_pods > plan.min_replicas and p_idx > (timeline[-1]["pods_active"] if timeline else plan.min_replicas)
            pod_status = "OOMKilled" if is_oom else ("Scaling" if is_scaling else "Running")
            live_pods.append(
                PodStateItem(
                    name=f"{service_slug}-{p_idx}",
                    status=pod_status,  # type: ignore[arg-type]
                    cpu_pct=round(min(99.5, avg_cpu_pct + (p_idx % 2) * 3.5), 1),
                    memory_mb=round(plan.memory_mb * (0.98 if is_oom else min(0.85, 0.35 + load_ratio * 0.30)), 1),
                    restarts=1 if is_oom else 0,
                ).model_dump()
            )

        achieved_rps = round(target_rps * (1.0 - err_pct / 100.0), 1)
        timeline.append(
            TelemetryPoint(
                elapsed_sec=int((idx + 1) * max(1, payload.duration_seconds // total_steps)),
                target_rps=target_rps,
                achieved_rps=achieved_rps,
                predicted_p95_ms=est_p95,
                actual_p95_ms=actual_p95,
                error_rate_pct=err_pct,
                pods_active=active_pods,
                avg_cpu_pct=avg_cpu_pct,
            ).model_dump()
        )
        all_p95s.append(actual_p95)
        all_errs.append(err_pct)

        if idx == 0 or (len(timeline) > 1 and active_pods != timeline[-2]["pods_active"]):
            logs.append(
                f"[HPA] Replicas active: {active_pods}/{plan.max_replicas} pods • {target_rps:.0f} RPS • p95 {actual_p95}ms"
            )

        progress = 20 + int(((idx + 1) / total_steps) * 75)
        _persist_run_state(
            db,
            run_id,
            "running",
            progress,
            "PENDING",
            None,
            {
                "current_stage": "Running Load Test",
                "predicted_p95_ms": plan.estimated_p95_latency_ms,
                "actual_p50_ms": round(actual_p95 * 0.62, 1),
                "actual_p95_ms": actual_p95,
                "actual_p99_ms": round(actual_p95 * 1.24, 1),
                "achieved_rps": achieved_rps,
                "error_rate_pct": err_pct,
                "pods_peak": peak_pods,
                "oom_kills": oom_kills,
                "sla_target_ms": sla,
                "base_rps": base_rps,
                "safety_checks": [c.model_dump() for c in safety_checks],
                "live_pods": live_pods,
                "timeline": timeline,
                "logs": logs,
            },
        )

    final_p95 = round(max(all_p95s) if payload.traffic_profile == "burst" else sum(all_p95s[-2:]) / max(len(all_p95s[-2:]), 1), 1)
    final_err = round(max(all_errs), 2)
    final_achieved = timeline[-1]["achieved_rps"] if timeline else base_rps

    breached_sla = final_p95 > sla
    breached_err = final_err > 5.0
    if oom_kills > 0 or breached_sla or breached_err:
        verdict = "ROLLBACK"
        status_final = "rolled_back"
        reasons = []
        if oom_kills > 0:
            reasons.append(f"{oom_kills} pod OOMKill detected")
        if breached_sla:
            reasons.append(f"p95 latency reached {final_p95}ms (> {sla:.0f}ms SLA)")
        if breached_err:
            reasons.append(f"error rate reached {final_err}% (> 5% limit)")
        verdict_reason = f"Safety Gate triggered rollback: {', '.join(reasons)}."
        logs.append(f"[Validator] {verdict_reason}")
    else:
        verdict = "KEEP"
        status_final = "completed"
        verdict_reason = (
            f"Validated smoothly: {final_p95}ms p95 (< {sla:.0f}ms SLA), {final_err}% errors, "
            f"scaled {plan.min_replicas}→{peak_pods} pods cleanly."
        )
        logs.append(f"[Validator] KEEP — {verdict_reason}")

    ab_result = None
    if payload.compare_baseline:
        ab_result = _compute_ab_comparison(
            project, plan, provider, final_p95, final_err, peak_pods, payload.surge_multiplier, base_rps
        ).model_dump()

    _persist_run_state(
        db,
        run_id,
        status_final,
        100,
        verdict,
        verdict_reason,
        {
            "current_stage": "Completed" if verdict == "KEEP" else "Rolled Back",
            "predicted_p95_ms": plan.estimated_p95_latency_ms,
            "actual_p50_ms": round(final_p95 * 0.62, 1),
            "actual_p95_ms": final_p95,
            "actual_p99_ms": round(final_p95 * 1.24, 1),
            "achieved_rps": final_achieved,
            "error_rate_pct": final_err,
            "pods_peak": peak_pods,
            "oom_kills": oom_kills,
            "sla_target_ms": sla,
            "base_rps": base_rps,
            "safety_checks": [c.model_dump() for c in safety_checks],
            "live_pods": live_pods,
            "timeline": timeline,
            "ab_comparison": ab_result,
            "logs": logs,
        },
        completed=True,
    )


def _fetch_k8s_pods(ns: str, service_slug: str, fallback_cpu_pct: float, fallback_mem_mb: float, plan_cpu_m: int) -> tuple[list[dict], int, int]:
    """Read live Pod IPs, Nodes, Statuses & Metrics Server CPU/RAM directly via kubectl."""
    top_map: dict[str, tuple[float, float]] = {}
    t_code, t_out, _ = _run_cli(["kubectl", "top", "pods", "-n", ns, "--no-headers"], timeout=3.0)
    if t_code == 0 and t_out:
        for line in t_out.splitlines():
            parts = line.split()
            if len(parts) >= 3:
                try:
                    c_pct = round(min(100.0, (float(parts[1].rstrip("m")) / max(plan_cpu_m, 50)) * 100.0), 1)
                    top_map[parts[0]] = (c_pct, float(parts[2].rstrip("Mi")))
                except ValueError:
                    pass

    p_code, p_out, _ = _run_cli(["kubectl", "get", "pods", "-n", ns, "-o", "json"], timeout=4.0)
    pods: list[dict] = []
    candidate_count = 0
    ooms = 0
    if p_code == 0 and p_out:
        items = json.loads(p_out).get("items", [])
        for item in items:
            labels = item.get("metadata", {}).get("labels", {})
            if labels.get("app") == "aios-loadgen":
                continue
            pname = item.get("metadata", {}).get("name", service_slug)
            role = "baseline" if labels.get("aios-role") == "baseline" else "candidate"
            if role == "candidate":
                candidate_count += 1
            status_obj = item.get("status", {})
            phase = status_obj.get("phase", "Running")
            pod_ip = status_obj.get("podIP")
            node_name = item.get("spec", {}).get("nodeName")
            c_statuses = status_obj.get("containerStatuses", [{}])
            restarts = int(c_statuses[0].get("restartCount", 0)) if c_statuses else 0
            last_term = (c_statuses[0].get("lastState", {}).get("terminated", {}) if c_statuses else {})
            is_oom = last_term.get("reason") == "OOMKilled"
            if is_oom:
                ooms += 1
            pod_st = "OOMKilled" if is_oom else ("Running" if phase == "Running" else "Pending")
            pod_cpu, pod_mem = top_map.get(pname, (fallback_cpu_pct, fallback_mem_mb))
            pods.append(
                PodStateItem(
                    name=pname,
                    status=pod_st,  # type: ignore[arg-type]
                    cpu_pct=pod_cpu,
                    memory_mb=pod_mem,
                    restarts=restarts,
                    pod_ip=pod_ip,
                    node_name=node_name,
                    role=role,  # type: ignore[arg-type]
                ).model_dump()
            )
    return pods, max(1, candidate_count), ooms


def _fetch_k8s_events(ns: str) -> list[str]:
    """Fetch recent human-readable Kubernetes cluster events from the sandbox namespace."""
    code, out, _ = _run_cli(
        [
            "kubectl",
            "get",
            "events",
            "-n",
            ns,
            "--sort-by=.lastTimestamp",
            "-o",
            "custom-columns=REASON:.reason,OBJECT:.involvedObject.name,MESSAGE:.message",
            "--no-headers",
        ],
        timeout=4.0,
    )
    if code != 0 or not out:
        return []
    lines = [re_line.strip() for re_line in out.splitlines() if re_line.strip()]
    return lines[-8:]


def _execute_kubernetes_incluster_run(
    db: Session,
    run_id: str,
    project: ProjectRecord,
    plan: OptimizationPlan,
    provider: str,
    base_rps: float,
    payload: SandboxRunCreate,
    safety_checks: list[SafetyCheckItem],
    abort_event: threading.Event,
) -> None:
    """Real In-Cluster Kubernetes Sandbox: deploys Candidate (+ Baseline A/B) and runs LoadGen Pod over cluster DNS."""
    sla = project.sla.max_p95_latency_ms
    service_slug = sanitize_k8s_name(project.name)
    ns = f"aios-sandbox-{project.id[:8]}"
    logs = [
        f"[Safety Gate] All {len(safety_checks)} pre-flight rules passed.",
        f"[KUBERNETES] Preparing container image ({payload.container_source})...",
    ]

    def update_stage(stage_label: str, pct: int, extra: dict[str, Any] | None = None) -> None:
        base_payload: dict[str, Any] = {
            "current_stage": stage_label,
            "predicted_p95_ms": plan.estimated_p95_latency_ms,
            "sla_target_ms": sla,
            "base_rps": base_rps,
            "safety_checks": [c.model_dump() for c in safety_checks],
            "logs": logs,
        }
        if extra:
            base_payload.update(extra)
        _persist_run_state(db, run_id, "running", pct, "PENDING", None, base_payload)

    update_stage("Container Build", 15)
    ok_img, img_name = _prepare_container_image(project, payload.container_source, logs)
    if not ok_img:
        _persist_run_state(
            db,
            run_id,
            "failed",
            100,
            "ROLLBACK",
            f"Image preparation failed: {img_name}",
            {"current_stage": "Failed", "logs": logs, "safety_checks": [c.model_dump() for c in safety_checks], "sla_target_ms": sla, "base_rps": base_rps},
            completed=True,
        )
        return

    # Also ensure workload twin image exists for the lightweight in-cluster LoadGen Pod
    ok_twin, twin_msg = _ensure_workload_twin_image()
    if not ok_twin:
        _persist_run_state(
            db,
            run_id,
            "failed",
            100,
            "ROLLBACK",
            twin_msg,
            {"current_stage": "Failed", "logs": logs, "safety_checks": [c.model_dump() for c in safety_checks], "sla_target_ms": sla, "base_rps": base_rps},
            completed=True,
        )
        return

    should_cleanup = True
    loadgen_pod = f"aios-loadgen-{run_id[:8]}"
    loadgen_cm = f"aios-loadgen-script-{run_id[:8]}"
    target_dns = f"{service_slug}-svc.{ns}.svc.cluster.local"
    baseline_dns = f"{service_slug}-baseline-svc.{ns}.svc.cluster.local" if payload.compare_baseline else ""
    timeline: list[dict] = []
    live_pods: list[dict] = []
    all_p50s: list[float] = []
    all_p95s: list[float] = []
    all_p99s: list[float] = []
    all_errs: list[float] = []
    total_sent = 0
    total_ok = 0
    total_errs = 0
    peak_pods = plan.min_replicas
    oom_kills = 0
    measured_baseline_p95: float | None = None
    measured_baseline_err: float | None = None

    try:
        update_stage("Deploying Pods", 30)
        # Reclaim cluster memory from stale kept-alive sandbox namespaces of other projects
        ns_code, ns_out, _ = _run_cli(["kubectl", "get", "namespaces", "-o", "name"], timeout=6.0)
        if ns_code == 0 and ns_out:
            stale = [
                line.replace("namespace/", "").strip()
                for line in ns_out.splitlines()
                if line.strip().startswith("namespace/aios-sandbox-") and line.replace("namespace/", "").strip() != ns
            ]
            if stale:
                logs.append(f"[Cleanup] Clearing {len(stale)} older sandbox namespace(s) ({', '.join(stale)}) to free cluster RAM...")
                _run_cli(["kubectl", "delete", "namespace", *stale, "--ignore-not-found", "--timeout=38s"], timeout=40.0)

        bundle = compile_sandbox_bundle(db, project.id, image_override=img_name, plan_override=plan)
        manifests = [bundle.namespace_yaml, bundle.deployment_yaml, bundle.service_yaml, bundle.hpa_yaml]
        if bundle.pdb_yaml:
            manifests.append(bundle.pdb_yaml)
        if payload.compare_baseline:
            manifests.append(
                build_baseline_k8s_yaml(
                    service_slug=service_slug,
                    sandbox_ns=ns,
                    image_name=img_name,
                    cpu_millicores=project.workload.cpu_millicores,
                    memory_mb=project.workload.memory_mb,
                    replicas=project.workload.replicas,
                )
            )
            logs.append(f"[kubectl] Deploying Candidate + Baseline services into '{ns}' for real A/B test...")
        else:
            logs.append(f"[kubectl] Deploying Candidate pods & HPA into '{ns}'...")

        c, _, err = _run_cli(["kubectl", "apply", "-f", "-"], timeout=18.0, stdin_text="\n---\n".join(manifests))
        if c != 0:
            raise RuntimeError(f"kubectl apply failed: {err}")

        update_stage("Waiting for Pods", 42)
        logs.append("[kubectl] Waiting for Kubernetes pods to pass readinessProbe...")
        r_code, _, r_err = _run_cli(
            ["kubectl", "wait", "--for=condition=available", f"deployment/{service_slug}", "-n", ns, "--timeout=50s"],
            timeout=55.0,
        )
        if r_code != 0:
            _, ev_out, _ = _run_cli(
                ["kubectl", "get", "events", "-n", ns, "--field-selector=type!=Normal", "-o", "custom-columns=REASON:.reason,MSG:.message", "--no-headers"],
                timeout=5.0,
            )
            if ev_out:
                logs.append(f"[kubectl Events] {ev_out.splitlines()[-1]}")
                raise RuntimeError(f"Candidate pods failed to become ready ({ev_out.splitlines()[-1]})")
            raise RuntimeError(f"Candidate pods failed to become ready: {r_err}")
        if payload.compare_baseline:
            _run_cli(
                ["kubectl", "wait", "--for=condition=available", f"deployment/{service_slug}-baseline", "-n", ns, "--timeout=40s"],
                timeout=45.0,
            )

        # Launch In-Cluster Load Generator Pod (hits internal cluster DNS directly — NO port-forward!)
        total_steps = max(5, min(10, payload.duration_seconds // 2))
        loadgen_pod, lg_yaml = build_loadgen_k8s_yaml(
            run_id=run_id,
            sandbox_ns=ns,
            twin_image=WORKLOAD_TWIN_IMAGE,
            target_host=target_dns,
            baseline_host=baseline_dns,
            base_rps=base_rps,
            surge=payload.surge_multiplier,
            profile=payload.traffic_profile,
            steps=total_steps,
            max_cap_rps=plan.max_supported_rps,
        )
        _run_cli(["kubectl", "delete", "pod", loadgen_pod, "-n", ns, "--ignore-not-found"], timeout=5.0)
        lg_c, _, lg_err = _run_cli(["kubectl", "apply", "-f", "-"], timeout=10.0, stdin_text=lg_yaml)
        if lg_c != 0:
            raise RuntimeError(f"Failed to start in-cluster load generator Pod: {lg_err}")

        logs.append(f"[In-Cluster LoadGen] Pod '{loadgen_pod}' targeting http://{target_dns}/ directly via kube-proxy.")
        update_stage("Running Load Test", 50)

        seen_ticks: set[int] = set()
        pod_vcpu_alloc = max(0.1, plan.cpu_millicores / 1000.0)
        deadline = time.time() + max(45, payload.duration_seconds + 35)

        while time.time() < deadline:
            if abort_event.is_set():
                logs.append("[Abort] Teardown triggered by user.")
                break

            # Read streaming JSON lines from LoadGen Pod logs
            _, lg_logs, _ = _run_cli(["kubectl", "logs", loadgen_pod, "-n", ns], timeout=4.0)
            if lg_logs:
                for raw_line in lg_logs.splitlines():
                    raw_line = raw_line.strip()
                    if not raw_line.startswith("{"):
                        continue
                    try:
                        evt = json.loads(raw_line)
                    except Exception:
                        continue
                    if evt.get("type") == "tick":
                        idx = int(evt.get("idx", 0))
                        if idx in seen_ticks:
                            continue
                        seen_ticks.add(idx)
                        t_rps = float(evt["target_rps"])
                        ok_n = int(evt["ok"])
                        err_n = int(evt["errs"])
                        total_sent += ok_n + err_n
                        total_ok += ok_n
                        total_errs += err_n
                        p50_v = float(evt["p50_ms"])
                        p95_v = float(evt["p95_ms"])
                        p99_v = float(evt["p99_ms"])
                        err_p = float(evt["err_pct"])
                        cores_used = float(evt.get("cpu_cores_used", 0.0))
                        rss_mb = float(evt.get("memory_mb", 28.0))
                        cpu_pct = round(min(100.0, max(3.0, (cores_used / pod_vcpu_alloc) * 100.0)), 1)

                        live_pods, active_cands, oom_cnt = _fetch_k8s_pods(ns, service_slug, cpu_pct, rss_mb, plan.cpu_millicores)
                        oom_kills = max(oom_kills, oom_cnt)
                        peak_pods = max(peak_pods, active_cands)

                        all_p50s.append(p50_v)
                        all_p95s.append(p95_v)
                        all_p99s.append(p99_v)
                        all_errs.append(err_p)

                        timeline.append(
                            TelemetryPoint(
                                elapsed_sec=int((idx + 1) * max(1, payload.duration_seconds // total_steps)),
                                target_rps=t_rps,
                                achieved_rps=round(t_rps * (1.0 - err_p / 100.0), 1),
                                predicted_p95_ms=plan.estimated_p95_latency_ms,
                                actual_p95_ms=p95_v,
                                error_rate_pct=err_p,
                                pods_active=active_cands,
                                avg_cpu_pct=cpu_pct,
                            ).model_dump()
                        )
                        update_stage(
                            "Running Load Test",
                            50 + int((len(seen_ticks) / total_steps) * 44),
                            {
                                "actual_p50_ms": p50_v,
                                "actual_p95_ms": p95_v,
                                "actual_p99_ms": p99_v,
                                "achieved_rps": timeline[-1]["achieved_rps"],
                                "error_rate_pct": err_p,
                                "pods_peak": peak_pods,
                                "oom_kills": oom_kills,
                                "live_pods": live_pods,
                                "timeline": timeline,
                            },
                        )
                    elif evt.get("type") == "baseline":
                        measured_baseline_p95 = float(evt["p95_ms"])
                        measured_baseline_err = float(evt["err_pct"])

            # Check if LoadGen Pod has Succeeded or Failed
            _, phase_out, _ = _run_cli(
                ["kubectl", "get", "pod", loadgen_pod, "-n", ns, "-o", "jsonpath={.status.phase}"],
                timeout=3.0,
            )
            if phase_out == "Succeeded":
                # Final log drain so the trailing {"type": "baseline"} JSON line is always captured
                _, final_lg_logs, _ = _run_cli(["kubectl", "logs", loadgen_pod, "-n", ns], timeout=4.0)
                if final_lg_logs:
                    for raw_line in final_lg_logs.splitlines():
                        raw_line = raw_line.strip()
                        if raw_line.startswith("{"):
                            try:
                                evt = json.loads(raw_line)
                                if evt.get("type") == "baseline":
                                    measured_baseline_p95 = float(evt["p95_ms"])
                                    measured_baseline_err = float(evt["err_pct"])
                            except Exception:
                                pass
                break
            if phase_out == "Failed":
                raise RuntimeError(f"Load generator Pod '{loadgen_pod}' failed inside cluster.")
            time.sleep(0.8)

        # Clean up temporary loadgen Pod + ConfigMap so only clean app pods remain if kept alive
        _run_cli(["kubectl", "delete", "pod", loadgen_pod, "-n", ns, "--ignore-not-found", "--wait=false"], timeout=4.0)
        _run_cli(["kubectl", "delete", "configmap", loadgen_cm, "-n", ns, "--ignore-not-found"], timeout=4.0)

        final_p50 = round(sum(all_p50s) / max(len(all_p50s), 1), 1)
        # Sustained Argo-style SLA evaluation (median across sustained steps avoids 1 fluke spike)
        sorted_p95 = sorted(all_p95s)
        final_p95 = round(sorted_p95[len(sorted_p95) // 2] if sorted_p95 else 0.0, 1)
        final_p99 = round(max(all_p99s) if all_p99s else 0.0, 1)
        final_err = round(max(all_errs) if all_errs else 0.0, 2)

        if abort_event.is_set():
            verdict = "ABORTED"
            status_val = "aborted"
            reason = "Aborted manually; cluster resources cleaned up."
        elif oom_kills > 0 or final_p95 > sla or final_err > 5.0:
            verdict = "ROLLBACK"
            status_val = "rolled_back"
            reason = f"p95 latency reached {final_p95}ms (limit < {sla:.0f}ms) or errors {final_err}% / OOMs {oom_kills}."
        else:
            verdict = "KEEP"
            status_val = "completed"
            reason = (
                f"In-cluster Kubernetes validation passed cleanly: p95 {final_p95}ms "
                f"(SLA < {sla:.0f}ms), {final_err}% errors across {total_sent} requests."
            )
            if payload.keep_alive:
                should_cleanup = False
                logs.append(f"[Kept Alive] Namespace '{ns}' kept running for inspection in Docker Desktop.")

        k8s_events = _fetch_k8s_events(ns)
        proof = ClusterProofData(
            namespace=ns,
            target_service_dns=f"http://{target_dns}/",
            loadgen_pod=loadgen_pod,
            total_requests_sent=total_sent,
            http_200_count=total_ok,
            http_error_count=total_errs,
            kubectl_events=k8s_events,
            note="Executed directly inside Kubernetes cluster networking (no kubectl port-forward overhead).",
        ).model_dump()

        ab_result = None
        if payload.compare_baseline and timeline:
            ab_result = _compute_ab_comparison(
                project,
                plan,
                provider,
                final_p95,
                final_err,
                peak_pods,
                payload.surge_multiplier,
                base_rps,
                measured_baseline_p95=measured_baseline_p95,
                measured_baseline_err=measured_baseline_err,
            ).model_dump()

        logs.append(f"[Validator] {verdict}: {reason}")
        _persist_run_state(
            db,
            run_id,
            status_val,
            100,
            verdict,
            reason,
            {
                "current_stage": "Completed" if verdict == "KEEP" else "Rolled Back",
                "pods_kept_alive": not should_cleanup,
                "active_namespace": ns if not should_cleanup else None,
                "predicted_p95_ms": plan.estimated_p95_latency_ms,
                "actual_p50_ms": final_p50,
                "actual_p95_ms": final_p95,
                "actual_p99_ms": final_p99,
                "achieved_rps": timeline[-1]["achieved_rps"] if timeline else base_rps,
                "error_rate_pct": final_err,
                "pods_peak": peak_pods,
                "oom_kills": oom_kills,
                "sla_target_ms": sla,
                "base_rps": base_rps,
                "safety_checks": [c.model_dump() for c in safety_checks],
                "live_pods": live_pods,
                "timeline": timeline,
                "ab_comparison": ab_result,
                "cluster_proof": proof,
                "logs": logs,
            },
            completed=True,
        )
    except Exception as exc:
        logs.append(f"[Error] {exc}")
        _persist_run_state(
            db,
            run_id,
            "failed",
            100,
            "ROLLBACK",
            str(exc),
            {"current_stage": "Failed", "logs": logs, "safety_checks": [c.model_dump() for c in safety_checks], "sla_target_ms": sla, "base_rps": base_rps},
            completed=True,
        )
    finally:
        if should_cleanup:
            _run_cli(["kubectl", "delete", "namespace", ns, "--ignore-not-found", "--wait=false"], timeout=8.0)


def _execute_real_docker_or_k8s_run(
    db: Session,
    run_id: str,
    project: ProjectRecord,
    plan: OptimizationPlan,
    provider: str,
    base_rps: float,
    payload: SandboxRunCreate,
    safety_checks: list[SafetyCheckItem],
    abort_event: threading.Event,
) -> None:
    """Dispatch real Kubernetes In-Cluster runner or Standalone Docker Container runner."""
    if payload.driver_mode == "kubernetes":
        _execute_kubernetes_incluster_run(db, run_id, project, plan, provider, base_rps, payload, safety_checks, abort_event)
        return

    sla = project.sla.max_p95_latency_ms
    ns = f"aios-sandbox-{project.id[:8]}"
    logs = [
        f"[Safety Gate] All {len(safety_checks)} pre-flight rules passed.",
        f"[DOCKER] Preparing container image ({payload.container_source})...",
    ]

    def update_stage(stage_label: str, pct: int, extra: dict[str, Any] | None = None) -> None:
        base_payload: dict[str, Any] = {
            "current_stage": stage_label,
            "predicted_p95_ms": plan.estimated_p95_latency_ms,
            "sla_target_ms": sla,
            "base_rps": base_rps,
            "safety_checks": [c.model_dump() for c in safety_checks],
            "logs": logs,
        }
        if extra:
            base_payload.update(extra)
        _persist_run_state(db, run_id, "running", pct, "PENDING", None, base_payload)

    update_stage("Container Build", 15)
    ok_img, img_name = _prepare_container_image(project, payload.container_source, logs)
    if not ok_img:
        _persist_run_state(
            db,
            run_id,
            "failed",
            100,
            "ROLLBACK",
            f"Image preparation failed: {img_name}",
            {"current_stage": "Failed", "logs": logs, "safety_checks": [c.model_dump() for c in safety_checks], "sla_target_ms": sla, "base_rps": base_rps},
            completed=True,
        )
        return

    container_name = f"aios-docker-{project.id[:8]}"
    timeline: list[dict] = []
    live_pods: list[dict] = []
    all_p95s: list[float] = []
    all_errs: list[float] = []
    peak_pods = 1
    oom_kills = 0
    should_cleanup = True

    try:
        local_port = _find_free_port()
        update_stage("Starting Container", 35)
        _run_cli(["docker", "rm", "-f", container_name], timeout=4.0)
        cpus = max(0.2, round(plan.cpu_millicores / 1000.0, 2))
        mem_m = max(128, int(plan.memory_mb))
        logs.append(f"[Docker] Starting '{container_name}' (--cpus={cpus}, --memory={mem_m}m) on port {local_port}...")
        c, _, err = _run_cli(
            ["docker", "run", "-d", "--name", container_name, f"--cpus={cpus}", f"--memory={mem_m}m", "-p", f"{local_port}:8000", img_name],
            timeout=15.0,
        )
        if c != 0:
            raise RuntimeError(f"docker run failed: {err}")
        time.sleep(1.5)

        target_url = f"http://127.0.0.1:{local_port}/"
        stats_url = f"http://127.0.0.1:{local_port}/stats"
        logs.append(f"[Load Test] Streaming {payload.traffic_profile.upper()} HTTP load ({base_rps:.0f} RPS → {payload.surge_multiplier:.1f}x)...")

        total_steps = max(5, min(12, payload.duration_seconds // 2))
        pod_vcpu_alloc = max(0.1, plan.cpu_millicores / 1000.0)

        for idx in range(total_steps):
            if abort_event.is_set():
                logs.append("[Abort] Teardown triggered by user.")
                break

            mult = _multiplier_at_step(payload.traffic_profile, payload.surge_multiplier, idx, total_steps)
            target_rps = round(base_rps * mult, 1)
            lats, err_count, total_sent = _fire_http_burst(target_url, target_rps, plan.max_supported_rps)
            p95_val = _percentile(lats, 95) if lats else 999.0
            err_pct = round((err_count / max(total_sent, 1)) * 100.0, 2)
            all_p95s.append(p95_val)
            all_errs.append(err_pct)

            # Fetch real CPU cores & memory from in-pod /stats (works even without metrics-server!)
            runtime_stats = _fetch_pod_runtime_stats(stats_url)
            measured_cpu_pct = 0.0
            measured_mem_mb = 28.0
            if runtime_stats:
                cores_used, rss_mb = runtime_stats
                measured_cpu_pct = round(min(100.0, max(2.0, (cores_used / pod_vcpu_alloc) * 100.0)), 1)
                measured_mem_mb = round(max(12.0, rss_mb), 1)
            else:
                measured_cpu_pct = round(min(98.0, (target_rps / max(plan.max_supported_rps, 1.0)) * 75.0), 1)

            insp_c, insp_out, _ = _run_cli(["docker", "inspect", container_name, "--format", "{{.State.OOMKilled}}"], timeout=3.0)
            is_oom = insp_c == 0 and "true" in insp_out.lower()
            if is_oom:
                oom_kills += 1
            live_pods = [
                PodStateItem(
                    name=container_name,
                    status="OOMKilled" if is_oom else "Running",
                    cpu_pct=measured_cpu_pct,
                    memory_mb=measured_mem_mb,
                    restarts=1 if is_oom else 0,
                ).model_dump()
            ]
            active_pods = 1

            peak_pods = max(peak_pods, active_pods)
            timeline.append(
                TelemetryPoint(
                    elapsed_sec=int((idx + 1) * max(1, payload.duration_seconds // total_steps)),
                    target_rps=target_rps,
                    achieved_rps=round(target_rps * (1.0 - err_pct / 100.0), 1),
                    predicted_p95_ms=plan.estimated_p95_latency_ms,
                    actual_p95_ms=p95_val,
                    error_rate_pct=err_pct,
                    pods_active=active_pods,
                    avg_cpu_pct=measured_cpu_pct,
                ).model_dump()
            )
            update_stage(
                "Running Load Test",
                50 + int(((idx + 1) / total_steps) * 45),
                {
                    "actual_p50_ms": _percentile(lats, 50),
                    "actual_p95_ms": p95_val,
                    "actual_p99_ms": _percentile(lats, 99),
                    "achieved_rps": timeline[-1]["achieved_rps"],
                    "error_rate_pct": err_pct,
                    "pods_peak": peak_pods,
                    "oom_kills": oom_kills,
                    "live_pods": live_pods,
                    "timeline": timeline,
                },
            )
            time.sleep(0.6)

        final_p95 = round(max(all_p95s) if all_p95s else 0.0, 1)
        final_err = round(max(all_errs) if all_errs else 0.0, 2)
        if abort_event.is_set():
            verdict = "ABORTED"
            status_val = "aborted"
            reason = "Aborted manually; cluster/container resources cleaned up."
        elif oom_kills > 0 or final_p95 > sla or final_err > 5.0:
            verdict = "ROLLBACK"
            status_val = "rolled_back"
            reason = f"Safety Gate rollback: p95 {final_p95}ms (SLA < {sla:.0f}ms), errors {final_err}%, OOMs {oom_kills}."
        else:
            verdict = "KEEP"
            status_val = "completed"
            reason = f"Live validation passed: p95 {final_p95}ms (< {sla:.0f}ms SLA), errors {final_err}%, OOMs 0."
            if payload.keep_alive:
                should_cleanup = False
                logs.append(f"[Container Kept Alive] '{container_name}' kept running so you can inspect it in Docker Desktop.")

        ab_result = None
        if payload.compare_baseline and timeline:
            ab_result = _compute_ab_comparison(
                project, plan, provider, final_p95, final_err, peak_pods, payload.surge_multiplier, base_rps
            ).model_dump()

        logs.append(f"[Validator] {verdict}: {reason}")
        _persist_run_state(
            db,
            run_id,
            status_val,
            100,
            verdict,
            reason,
            {
                "current_stage": "Completed" if verdict == "KEEP" else "Rolled Back",
                "pods_kept_alive": not should_cleanup,
                "active_namespace": None,
                "predicted_p95_ms": plan.estimated_p95_latency_ms,
                "actual_p50_ms": round(final_p95 * 0.65, 1),
                "actual_p95_ms": final_p95,
                "actual_p99_ms": round(final_p95 * 1.25, 1),
                "achieved_rps": timeline[-1]["achieved_rps"] if timeline else base_rps,
                "error_rate_pct": final_err,
                "pods_peak": peak_pods,
                "oom_kills": oom_kills,
                "sla_target_ms": sla,
                "base_rps": base_rps,
                "safety_checks": [c.model_dump() for c in safety_checks],
                "live_pods": live_pods,
                "timeline": timeline,
                "ab_comparison": ab_result,
                "logs": logs,
            },
            completed=True,
        )
    except Exception as exc:
        logs.append(f"[Error] {exc}")
        _persist_run_state(
            db,
            run_id,
            "failed",
            100,
            "ROLLBACK",
            str(exc),
            {"current_stage": "Failed", "logs": logs, "safety_checks": [c.model_dump() for c in safety_checks], "sla_target_ms": sla, "base_rps": base_rps},
            completed=True,
        )
    finally:
        if should_cleanup:
            _run_cli(["docker", "rm", "-f", container_name], timeout=6.0)


def _background_worker(run_id: str, project: ProjectRecord, plan: OptimizationPlan, provider: str, base_rps: float, payload: SandboxRunCreate, safety_checks: list[SafetyCheckItem]) -> None:
    db = SessionLocal()
    abort_event = _ABORT_EVENTS.setdefault(run_id, threading.Event())
    try:
        if payload.driver_mode == "simulator":
            _execute_simulator_run(db, run_id, project, plan, provider, base_rps, payload, safety_checks, abort_event)
        else:
            _execute_real_docker_or_k8s_run(db, run_id, project, plan, provider, base_rps, payload, safety_checks, abort_event)
    finally:
        _ABORT_EVENTS.pop(run_id, None)
        db.close()


def _model_to_record(row: SandboxRunModel) -> SandboxRunRecord:
    data = json.loads(row.result_json or "{}")
    return SandboxRunRecord(
        id=row.id,
        project_id=row.project_id,
        saved_plan_id=row.saved_plan_id,
        plan_tier=row.plan_tier,
        cloud_provider=row.cloud_provider,
        driver_mode=row.driver_mode,  # type: ignore[arg-type]
        container_source=row.container_source,
        traffic_profile=row.traffic_profile,  # type: ignore[arg-type]
        surge_multiplier=row.surge_multiplier,
        duration_seconds=row.duration_seconds,
        compare_baseline=bool(row.compare_baseline),
        status=row.status,  # type: ignore[arg-type]
        current_stage=str(data.get("current_stage", row.status.title())),
        progress_pct=row.progress_pct,
        pods_kept_alive=bool(data.get("pods_kept_alive", False)),
        active_namespace=data.get("active_namespace"),
        safety_gate_passed=bool(row.safety_gate_passed),
        verdict=row.verdict,  # type: ignore[arg-type]
        verdict_reason=row.verdict_reason,
        predicted_p95_ms=float(data.get("predicted_p95_ms", 0.0)),
        actual_p50_ms=float(data.get("actual_p50_ms", 0.0)),
        actual_p95_ms=float(data.get("actual_p95_ms", 0.0)),
        actual_p99_ms=float(data.get("actual_p99_ms", 0.0)),
        achieved_rps=float(data.get("achieved_rps", 0.0)),
        error_rate_pct=float(data.get("error_rate_pct", 0.0)),
        pods_peak=int(data.get("pods_peak", 1)),
        oom_kills=int(data.get("oom_kills", 0)),
        sla_target_ms=float(data.get("sla_target_ms", 250.0)),
        base_rps=float(data.get("base_rps", 100.0)),
        safety_checks=[SafetyCheckItem(**c) for c in data.get("safety_checks", [])],
        live_pods=[PodStateItem(**p) for p in data.get("live_pods", [])],
        timeline=[TelemetryPoint(**t) for t in data.get("timeline", [])],
        ab_comparison=ABComparisonResult(**data["ab_comparison"]) if data.get("ab_comparison") else None,
        cluster_proof=ClusterProofData(**data["cluster_proof"]) if data.get("cluster_proof") else None,
        logs=list(data.get("logs", [])),
        created_at=row.created_at,
        completed_at=row.completed_at,
    )


def start_sandbox_run(db: Session, project_id: str, payload: SandboxRunCreate) -> SandboxRunRecord:
    """Validate preflight & safety gate cleanly, create Neon DB row, and launch background sandbox test."""
    project = project_service.get_project(db, project_id)
    plan, provider, saved_plan_id, _, base_rps = get_active_plan_for_project(db, project)

    if payload.driver_mode in ("kubernetes", "docker"):
        pre = run_preflight(db, project_id)
        if payload.driver_mode == "kubernetes" and not pre.k8s_ready:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Kubernetes driver unavailable: {pre.k8s_message}",
            )
        if payload.driver_mode == "docker" and not pre.docker_running:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Docker driver unavailable: {pre.docker_message}",
            )

    ns = f"aios-sandbox-{project.id[:8]}"
    gate_ok, checks = evaluate_safety_gate(ns, plan, payload.duration_seconds)

    row = SandboxRunModel(
        project_id=project.id,
        saved_plan_id=saved_plan_id,
        plan_tier=plan.tier,
        cloud_provider=provider,
        driver_mode=payload.driver_mode,
        container_source=payload.container_source,
        traffic_profile=payload.traffic_profile,
        surge_multiplier=payload.surge_multiplier,
        duration_seconds=payload.duration_seconds,
        compare_baseline=1 if payload.compare_baseline else 0,
        status="queued" if gate_ok else "failed",
        progress_pct=5 if gate_ok else 100,
        safety_gate_passed=1 if gate_ok else 0,
        verdict="PENDING" if gate_ok else "ROLLBACK",
        verdict_reason=None if gate_ok else "Blocked by Safety & Policy Gate.",
        result_json=json.dumps(
            {
                "current_stage": "Safety Gate",
                "predicted_p95_ms": plan.estimated_p95_latency_ms,
                "sla_target_ms": project.sla.max_p95_latency_ms,
                "base_rps": base_rps,
                "safety_checks": [c.model_dump() for c in checks],
                "logs": ["[Safety Gate] Pre-flight check recorded."],
            }
        ),
    )
    db.add(row)
    db.commit()
    db.refresh(row)

    if gate_ok:
        _ABORT_EVENTS[row.id] = threading.Event()
        thread = threading.Thread(
            target=_background_worker,
            args=(row.id, project, plan, provider, base_rps, payload, checks),
            daemon=True,
        )
        thread.start()

    return _model_to_record(row)


def get_sandbox_run(db: Session, run_id: str) -> SandboxRunRecord:
    row = db.query(SandboxRunModel).filter(SandboxRunModel.id == run_id).first()
    if not row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Sandbox run '{run_id}' not found")
    return _model_to_record(row)


def list_sandbox_runs(db: Session, project_id: str) -> list[SandboxRunRecord]:
    rows = (
        db.query(SandboxRunModel)
        .filter(SandboxRunModel.project_id == project_id)
        .order_by(SandboxRunModel.created_at.desc())
        .limit(20)
        .all()
    )
    return [_model_to_record(r) for r in rows]


def abort_sandbox_run(db: Session, run_id: str) -> SandboxRunRecord:
    row = db.query(SandboxRunModel).filter(SandboxRunModel.id == run_id).first()
    if not row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Sandbox run '{run_id}' not found")
    ev = _ABORT_EVENTS.get(run_id)
    if ev:
        ev.set()
    if row.status in ("queued", "running"):
        row.status = "aborted"
        row.verdict = "ABORTED"
        row.verdict_reason = "Run aborted by user; resources torn down."
        row.completed_at = datetime.now(timezone.utc)
        db.commit()
        db.refresh(row)
    return _model_to_record(row)


def cleanup_project_resources(db: Session, project_id: str) -> dict[str, str]:
    """Manually delete kept-alive sandbox Kubernetes namespace & Docker containers."""
    ns = f"aios-sandbox-{project_id[:8]}"
    container_name = f"aios-docker-{project_id[:8]}"
    _run_cli(["kubectl", "delete", "namespace", ns, "--ignore-not-found", "--wait=false"], timeout=8.0)
    _run_cli(["docker", "rm", "-f", container_name], timeout=6.0)

    # Mark any runs for this project as cleaned up
    rows = db.query(SandboxRunModel).filter(SandboxRunModel.project_id == project_id).all()
    for r in rows:
        try:
            d = json.loads(r.result_json or "{}")
            if d.get("pods_kept_alive"):
                d["pods_kept_alive"] = False
                d["active_namespace"] = None
                logs = list(d.get("logs", []))
                logs.append(f"[Cleanup] Deleted sandbox namespace '{ns}' & container '{container_name}'.")
                d["logs"] = logs
                r.result_json = json.dumps(d)
        except Exception:
            pass
    db.commit()
    return {"status": "cleaned", "namespace": ns}
