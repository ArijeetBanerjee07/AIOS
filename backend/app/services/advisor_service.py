"""AI Cloud Advisor service: stack-aware sizing, forecasting, cost estimation, and What-If simulation."""

import csv
import io
import json
import math
import numpy as np
from sklearn.linear_model import LinearRegression
from sqlalchemy.orm import Session

from app.schemas.advisor import (
    AdvisorAnalyzeRequest,
    AdvisorAnalyzeResponse,
    ForecastPoint,
    MetricsUploadResponse,
    OptimizationPlan,
    ProjectWhatIfRequest,
    WhatIfRequest,
)
from app.schemas.project import ProjectRecord, SLATarget, WorkloadProfile
from app.services import project_service

# Configurable unit cost table (USD/month per 1000m CPU and per 1024 MB RAM)
COST_PER_VCPU_MONTH = 24.0
COST_PER_GB_RAM_MONTH = 4.5


def estimate_monthly_cost(cpu_millicores: int, memory_mb: int, replicas: int) -> float:
    """Estimate monthly compute cost from Kubernetes requests and replica count."""
    vcpus = cpu_millicores / 1000.0
    gb_ram = memory_mb / 1024.0
    per_pod = (vcpus * COST_PER_VCPU_MONTH) + (gb_ram * COST_PER_GB_RAM_MONTH)
    return round(per_pod * replicas, 2)


def _clamp_int(value: float, minimum: int, step: int = 50) -> int:
    rounded = int(round(value / step) * step)
    return max(minimum, rounded)


def _assess_sla_risk(est_latency: float, max_latency: float) -> str:
    ratio = est_latency / max(max_latency, 1.0)
    if ratio <= 0.78:
        return "Low"
    if ratio <= 1.0:
        return "Medium"
    return "High"


def _score_plan(cost: float, budget: float, est_latency: float, max_latency: float, tier_bonus: float) -> float:
    cost_score = max(0.0, min(40.0, 40.0 * (1.0 - (cost / max(budget * 1.5, 1.0)))))
    latency_score = max(0.0, min(45.0, 45.0 * (1.0 - (est_latency / max(max_latency * 1.3, 1.0)))))
    return round(min(100.0, cost_score + latency_score + tier_bonus), 1)


def _map_cloud_sku(cpu_millicores: int, memory_mb: int) -> str:
    """Map pod CPU/RAM requirements to realistic cloud instance families."""
    if cpu_millicores <= 350 and memory_mb <= 512:
        return "AWS t4g.micro / DO $6 Droplet"
    if cpu_millicores <= 650 and memory_mb <= 1024:
        return "AWS t4g.small / GCP e2-small"
    if cpu_millicores <= 1100 and memory_mb <= 2048:
        return "AWS t4g.medium / GCP e2-medium"
    if cpu_millicores <= 1800 and memory_mb <= 4096:
        return "AWS c6g.large / GCP e2-standard-2"
    return "AWS m6g.large / GCP n2-standard-2"


def _build_forecast_series(
    base_rps: float,
    base_cpu_pct: float,
    multiplier: float = 1.0,
    uploaded_series: list[dict] | None = None,
) -> tuple[list[ForecastPoint], float, float]:
    """Generate a 9-point 24h forecast series with confidence intervals."""
    labels = ["00:00", "03:00", "06:00", "09:00", "12:00", "15:00", "18:00", "21:00", "24:00"]

    if uploaded_series and len(uploaded_series) >= 3:
        rps_vals = np.array([float(r["rps"]) for r in uploaded_series], dtype=float)
        cpu_vals = np.array([float(r["cpu_pct"]) for r in uploaded_series], dtype=float)
        x = np.arange(len(rps_vals)).reshape(-1, 1)
        model = LinearRegression().fit(x, rps_vals)
        std_err = float(np.std(rps_vals - model.predict(x))) if len(rps_vals) > 2 else base_rps * 0.12
        band = max(base_rps * 0.08, std_err * 1.25)

        points: list[ForecastPoint] = []
        n = len(labels)
        for idx, label in enumerate(labels):
            sample_pos = int(round((idx / max(n - 1, 1)) * (len(rps_vals) - 1)))
            diurnal = 0.78 + 0.42 * math.sin(max(0.0, (idx - 1) / (n - 1)) * math.pi)
            pred = max(5.0, float(model.predict([[sample_pos]])[0]) * 0.65 + base_rps * diurnal * 0.35) * multiplier
            cpu_est = min(99.0, max(10.0, float(cpu_vals[sample_pos]) * (0.7 + 0.3 * multiplier)))
            points.append(
                ForecastPoint(
                    time_label=label,
                    predicted_rps=round(pred, 1),
                    lower_rps=round(max(1.0, pred - band * multiplier), 1),
                    upper_rps=round(pred + band * multiplier, 1),
                    cpu_pct=round(cpu_est, 1),
                )
            )
        peak_rps = max(p.predicted_rps for p in points)
        return points, round(peak_rps, 1), 94.0

    # Diurnal synthetic workload curve anchored on stack-inferred RPS
    weights = [0.55, 0.48, 0.62, 0.95, 1.35, 1.48, 1.22, 0.88, 0.64]
    points = []
    for label, w in zip(labels, weights):
        pred = max(5.0, base_rps * w * multiplier)
        band = pred * 0.14
        cpu_est = min(99.0, max(8.0, base_cpu_pct * w * (0.65 + 0.35 * multiplier)))
        points.append(
            ForecastPoint(
                time_label=label,
                predicted_rps=round(pred, 1),
                lower_rps=round(max(1.0, pred - band), 1),
                upper_rps=round(pred + band, 1),
                cpu_pct=round(cpu_est, 1),
            )
        )
    peak_rps = max(p.predicted_rps for p in points)
    return points, round(peak_rps, 1), 86.0


def infer_stack_profile(project: ProjectRecord) -> tuple[WorkloadProfile, list[str], str, list[dict] | None]:
    """Derive realistic baseline sizing from the project's scanned codebase or uploaded metrics."""
    intel = project.context_data or {}
    uploaded_series = intel.get("uploaded_metrics_series")
    metrics_source = "uploaded-metrics" if uploaded_series else "stack-inferred"

    frameworks = intel.get("detected_frameworks") or []
    languages = intel.get("detected_languages") or []
    deps = intel.get("detected_dependencies") or []
    stack_tags = list(dict.fromkeys([*frameworks, *languages]))[:8]

    # If real metrics were uploaded, respect the stored WorkloadProfile directly
    if uploaded_series:
        return project.workload, stack_tags, metrics_source, uploaded_series

    # Otherwise infer realistic resource profile from detected codebase stack
    lower_tokens = " ".join([*frameworks, *languages, *deps]).lower()
    cpu_m = 450
    mem_mb = 512
    replicas = 2
    avg_cpu_util = 32.0
    avg_mem_util = 42.0
    rps = 140.0
    p95_lat = 110.0

    if any(k in lower_tokens for k in ("torch", "tensorflow", "transformers", "llm", "rag", "pinecone", "chroma")):
        cpu_m += 400
        mem_mb += 768
        replicas = 3
        avg_cpu_util = 38.0
        avg_mem_util = 48.0
        rps = 220.0
        p95_lat = 165.0

    if any(k in lower_tokens for k in ("playwright", "selenium", "puppeteer", "browser")):
        cpu_m += 300
        mem_mb += 512
        p95_lat += 35.0

    if any(k in lower_tokens for k in ("next.js", "react", "typescript")):
        cpu_m += 200
        mem_mb += 256
        rps += 80.0

    if any(k in lower_tokens for k in ("fastapi", "flask", "django", "express", "nest", "spring")):
        cpu_m += 150
        mem_mb += 256
        rps += 60.0

    if any(k in lower_tokens for k in ("celery", "redis", "kafka", "boto3")):
        mem_mb += 256

    inferred = WorkloadProfile(
        cpu_millicores=cpu_m,
        memory_mb=mem_mb,
        replicas=replicas,
        avg_cpu_utilization=avg_cpu_util,
        avg_memory_utilization=avg_mem_util,
        requests_per_second=rps,
        p95_latency_ms=p95_lat,
    )
    return inferred, stack_tags, metrics_source, None


def analyze_workload(
    req: AdvisorAnalyzeRequest,
    multiplier: float = 1.0,
    metrics_source: str = "stack-inferred",
    uploaded_series: list[dict] | None = None,
) -> AdvisorAnalyzeResponse:
    """Analyze current workload and produce Economy, Balanced, and Performance plans."""
    w = req.workload
    sla = req.sla

    baseline_cost = estimate_monthly_cost(w.cpu_millicores, w.memory_mb, w.replicas)
    over_provisioned = w.avg_cpu_utilization < 45.0 and w.avg_memory_utilization < 55.0
    waste_pct = round(max(0.0, 100.0 - ((w.avg_cpu_utilization + w.avg_memory_utilization) / 2.0) * 1.4), 1)

    findings: list[str] = []
    if req.detected_stack:
        findings.append(f"Stack-aware sizing applied for: {', '.join(req.detected_stack[:5])}.")
    if over_provisioned:
        findings.append(
            f"Over-provisioning detected (~{waste_pct:.0f}% headroom waste): average CPU is {w.avg_cpu_utilization:.1f}% "
            f"and memory is {w.avg_memory_utilization:.1f}%."
        )
    else:
        findings.append(
            f"Resource utilization is active (CPU {w.avg_cpu_utilization:.1f}%, Memory {w.avg_memory_utilization:.1f}%)."
        )

    if baseline_cost > sla.monthly_budget_usd:
        findings.append(
            f"Baseline cost (${baseline_cost:.2f}/mo) exceeds your ${sla.monthly_budget_usd:.2f}/mo budget cap."
        )
    if w.p95_latency_ms > sla.max_p95_latency_ms:
        findings.append(
            f"Projected P95 latency ({w.p95_latency_ms:.1f} ms) breaches SLA limit ({sla.max_p95_latency_ms:.1f} ms)."
        )

    # Compute utilization-adjusted base CPU/RAM
    cpu_util_factor = max(0.45, min(1.60, (w.avg_cpu_utilization / 62.0)))
    mem_util_factor = max(0.50, min(1.50, (w.avg_memory_utilization / 68.0)))

    tier_specs = [
        ("Economy", 0.80, 0.80, max(1, w.replicas - 1), max(2, w.replicas + 1), 1.15, 10.0,
         "Minimizes monthly cloud spend by trimming idle CPU/RAM headroom; ideal for dev/staging or lean budgets."),
        ("Balanced", 1.00, 1.00, max(2, w.replicas), max(4, w.replicas + 3), 0.88, 15.0,
         "Balances cost savings with zero-downtime 2+ pod redundancy and safe burst headroom under SLA."),
        ("Performance", 1.35, 1.25, max(3, w.replicas + 1), max(6, w.replicas + 5), 0.68, 12.0,
         "Maximizes throughput and minimizes tail latency with compute-optimized nodes and high replica headroom."),
    ]

    plans: list[OptimizationPlan] = []
    for tier, cpu_mult, mem_mult, min_rep, max_rep, lat_mult, bonus, rationale in tier_specs:
        cand_cpu = _clamp_int(w.cpu_millicores * cpu_util_factor * cpu_mult, minimum=150, step=50)
        cand_mem = _clamp_int(w.memory_mb * mem_util_factor * mem_mult, minimum=192, step=64)
        est_cost = estimate_monthly_cost(cand_cpu, cand_mem, min_rep)
        savings_pct = round(((est_cost - baseline_cost) / max(baseline_cost, 1.0)) * 100.0, 1)
        est_lat = round(w.p95_latency_ms * lat_mult, 1)
        risk = _assess_sla_risk(est_lat, sla.max_p95_latency_ms)
        score = _score_plan(est_cost, sla.monthly_budget_usd, est_lat, sla.max_p95_latency_ms, bonus)

        plans.append(
            OptimizationPlan(
                tier=tier,  # type: ignore[arg-type]
                cpu_millicores=cand_cpu,
                memory_mb=cand_mem,
                min_replicas=min_rep,
                max_replicas=max_rep,
                estimated_monthly_cost_usd=est_cost,
                savings_pct=savings_pct,
                estimated_p95_latency_ms=est_lat,
                sla_risk=risk,  # type: ignore[arg-type]
                cloud_sku=_map_cloud_sku(cand_cpu, cand_mem),
                score=score,
                rationale=rationale,
            )
        )

    forecast_series, peak_rps, confidence = _build_forecast_series(
        base_rps=w.requests_per_second / max(multiplier, 0.1),
        base_cpu_pct=w.avg_cpu_utilization / max(0.6 + 0.4 * multiplier, 0.2),
        multiplier=multiplier,
        uploaded_series=uploaded_series,
    )

    return AdvisorAnalyzeResponse(
        project_id=req.project_id,
        service_name=req.service_name,
        detected_stack=req.detected_stack,
        baseline_monthly_cost_usd=baseline_cost,
        over_provisioned=over_provisioned,
        over_provisioned_pct=waste_pct,
        predicted_peak_rps=peak_rps,
        forecast_confidence=confidence,
        sla_target_ms=sla.max_p95_latency_ms,
        metrics_source=metrics_source,
        findings=findings,
        forecast_series=forecast_series,
        plans=plans,
    )


def analyze_project(db: Session, project_id: str) -> AdvisorAnalyzeResponse:
    """Analyze a registered Neon DB project using its scanned codebase stack or uploaded metrics."""
    project = project_service.get_project(db, project_id)
    inferred_workload, stack_tags, metrics_source, uploaded_series = infer_stack_profile(project)
    req = AdvisorAnalyzeRequest(
        project_id=project.id,
        service_name=project.name,
        workload=inferred_workload,
        sla=project.sla,
        detected_stack=stack_tags,
    )
    return analyze_workload(req, multiplier=1.0, metrics_source=metrics_source, uploaded_series=uploaded_series)


def run_what_if(
    req: WhatIfRequest,
    metrics_source: str = "stack-inferred",
    uploaded_series: list[dict] | None = None,
) -> AdvisorAnalyzeResponse:
    """Re-run optimization under simulated traffic multipliers and constraint overrides."""
    scaled_workload = req.workload.model_copy(
        update={
            "requests_per_second": round(req.workload.requests_per_second * req.traffic_multiplier, 2),
            "avg_cpu_utilization": min(98.0, round(req.workload.avg_cpu_utilization * (0.6 + 0.4 * req.traffic_multiplier), 1)),
            "p95_latency_ms": round(req.workload.p95_latency_ms * (0.72 + 0.28 * req.traffic_multiplier), 1),
        }
    )
    updated_sla = req.sla.model_copy(
        update={
            "monthly_budget_usd": req.budget_override_usd or req.sla.monthly_budget_usd,
            "max_p95_latency_ms": req.max_latency_override_ms or req.sla.max_p95_latency_ms,
        }
    )
    sim_req = AdvisorAnalyzeRequest(
        project_id=req.project_id,
        service_name=req.service_name,
        workload=scaled_workload,
        sla=updated_sla,
        detected_stack=req.detected_stack,
    )
    result = analyze_workload(
        sim_req,
        multiplier=req.traffic_multiplier,
        metrics_source=metrics_source,
        uploaded_series=uploaded_series,
    )
    result.findings.insert(0, f"What-If simulation applied: {req.traffic_multiplier}x traffic multiplier.")
    return result


def run_project_what_if(db: Session, project_id: str, sim: ProjectWhatIfRequest) -> AdvisorAnalyzeResponse:
    """Run What-If simulation directly against a stored project in Neon DB."""
    project = project_service.get_project(db, project_id)
    inferred_workload, stack_tags, metrics_source, uploaded_series = infer_stack_profile(project)
    req = WhatIfRequest(
        project_id=project.id,
        service_name=project.name,
        workload=inferred_workload,
        sla=project.sla,
        detected_stack=stack_tags,
        traffic_multiplier=sim.traffic_multiplier,
        budget_override_usd=sim.budget_override_usd,
        max_latency_override_ms=sim.max_latency_override_ms,
    )
    return run_what_if(req, metrics_source=metrics_source, uploaded_series=uploaded_series)


def _extract_float(row: dict, keys: tuple[str, ...], default: float) -> float:
    lower_map = {str(k).strip().lower(): v for k, v in row.items()}
    for key in keys:
        if key in lower_map and str(lower_map[key]).strip() != "":
            try:
                return float(str(lower_map[key]).strip().rstrip("%"))
            except ValueError:
                continue
    return default


def parse_and_save_metrics(db: Session, project_id: str, filename: str, raw_bytes: bytes) -> MetricsUploadResponse:
    """Parse uploaded CSV or JSON workload history, persist into Neon DB, and return updated forecast."""
    text = raw_bytes.decode("utf-8", errors="ignore").strip()
    rows: list[dict] = []

    if filename.lower().endswith(".json") or text.startswith("[") or text.startswith("{"):
        parsed = json.loads(text)
        if isinstance(parsed, dict):
            parsed = parsed.get("metrics") or parsed.get("data") or [parsed]
        if isinstance(parsed, list):
            rows = [r for r in parsed if isinstance(r, dict)]
    else:
        reader = csv.DictReader(io.StringIO(text))
        rows = [dict(r) for r in reader if r]

    if not rows:
        raise ValueError("Uploaded file contained no parseable metric rows. Expected CSV or JSON array.")

    series: list[dict] = []
    cpus, mems, rpss, lats = [], [], [], []

    for idx, row in enumerate(rows[:200]):
        cpu = max(1.0, min(100.0, _extract_float(row, ("cpu", "cpu_pct", "cpu_utilization", "avg_cpu"), 40.0)))
        mem = max(1.0, min(100.0, _extract_float(row, ("memory", "mem", "ram", "memory_pct", "memory_utilization"), 50.0)))
        rps = max(0.5, _extract_float(row, ("rps", "requests_per_second", "qps", "traffic"), 120.0))
        lat = max(1.0, _extract_float(row, ("p95", "p95_latency", "p95_latency_ms", "latency", "latency_ms"), 120.0))
        ts = str(row.get("timestamp") or row.get("time") or f"T+{idx}")

        cpus.append(cpu)
        mems.append(mem)
        rpss.append(rps)
        lats.append(lat)
        series.append({"timestamp": ts, "cpu_pct": cpu, "memory_pct": mem, "rps": rps, "latency_ms": lat})

    avg_cpu = round(float(np.mean(cpus)), 1)
    avg_mem = round(float(np.mean(mems)), 1)
    avg_rps = round(float(np.mean(rpss)), 1)
    peak_rps = round(float(np.max(rpss)), 1)
    p95_lat = round(float(np.percentile(lats, 95)), 1)

    project = project_service.get_project(db, project_id)
    updated_workload = project.workload.model_copy(
        update={
            "avg_cpu_utilization": avg_cpu,
            "avg_memory_utilization": avg_mem,
            "requests_per_second": avg_rps,
            "p95_latency_ms": p95_lat,
        }
    )
    project_service.update_project_metrics(db, project_id, updated_workload, series)

    analysis = analyze_project(db, project_id)
    return MetricsUploadResponse(
        project_id=project_id,
        rows_parsed=len(series),
        avg_cpu_utilization=avg_cpu,
        avg_memory_utilization=avg_mem,
        avg_rps=avg_rps,
        peak_rps=peak_rps,
        p95_latency_ms=p95_lat,
        forecast_confidence=analysis.forecast_confidence,
        analysis=analysis,
    )
