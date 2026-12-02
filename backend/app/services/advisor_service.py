"""AI Cloud Advisor service: budget-aware sizing, user-driven RPS simulation, and forecasting."""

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
from app.schemas.project import ProjectRecord, WorkloadProfile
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


def _score_plan(
    cost: float,
    budget: float,
    est_latency: float,
    max_latency: float,
    viable: bool,
    tier_bonus: float,
) -> float:
    if not viable:
        return round(max(15.0, 42.0 - (est_latency / max(max_latency, 1.0)) * 10.0), 1)
    cost_score = max(0.0, min(42.0, 42.0 * (1.0 - max(0.0, (cost - budget * 0.5)) / max(budget * 1.4, 1.0))))
    latency_score = max(0.0, min(43.0, 43.0 * (1.0 - (est_latency / max(max_latency * 1.25, 1.0)))))
    return round(min(99.0, cost_score + latency_score + tier_bonus), 1)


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


def _rps_per_cpu_unit(stack_tags: list[str]) -> float:
    """How many RPS 1000m (1 vCPU) can sustain cleanly for this app stack."""
    lower = " ".join(stack_tags).lower()
    if any(k in lower for k in ("torch", "tensorflow", "transformers", "llm", "rag", "pinecone", "playwright")):
        return 140.0
    if any(k in lower for k in ("next.js", "react", "django", "spring")):
        return 210.0
    return 260.0


def _plan_capacity_rps(cpu_millicores: int, max_replicas: int, rps_per_vcpu: float) -> float:
    return round((cpu_millicores / 1000.0) * max_replicas * rps_per_vcpu, 1)


def _build_load_series(
    base_rps: float,
    econ_cap: float,
    bal_cap: float,
    perf_cap: float,
    base_cpu_pct: float,
    uploaded_series: list[dict] | None = None,
) -> tuple[list[ForecastPoint], float]:
    """Generate a crystal-clear 5-point What-If Load vs. Plan Capacity series."""
    multipliers = [1.0, 1.5, 2.0, 3.0, 5.0]
    confidence = 94.0 if (uploaded_series and len(uploaded_series) >= 3) else 88.0

    # If real CSV/JSON telemetry was uploaded, fit trend slope to refine confidence band
    band_ratio = 0.10
    if uploaded_series and len(uploaded_series) >= 3:
        rps_vals = np.array([float(r["rps"]) for r in uploaded_series], dtype=float)
        x = np.arange(len(rps_vals)).reshape(-1, 1)
        model = LinearRegression().fit(x, rps_vals)
        std_err = float(np.std(rps_vals - model.predict(x)))
        band_ratio = min(0.25, max(0.06, std_err / max(float(np.mean(rps_vals)), 1.0)))

    points: list[ForecastPoint] = []
    for m in multipliers:
        demand = round(base_rps * m, 1)
        band = round(demand * band_ratio, 1)
        cpu_est = min(99.0, round(base_cpu_pct * (0.6 + 0.4 * m), 1))
        points.append(
            ForecastPoint(
                time_label=f"{m:.1f}x",
                multiplier=m,
                predicted_rps=demand,
                lower_rps=round(max(1.0, demand - band), 1),
                upper_rps=round(demand + band, 1),
                economy_cap_rps=econ_cap,
                balanced_cap_rps=bal_cap,
                performance_cap_rps=perf_cap,
                cpu_pct=cpu_est,
            )
        )
    return points, confidence


def infer_stack_profile(project: ProjectRecord) -> tuple[WorkloadProfile, list[str], str, list[dict] | None]:
    """Derive baseline CPU/RAM sizing from detected stack while honoring user-supplied RPS."""
    intel = project.context_data or {}
    uploaded_series = intel.get("uploaded_metrics_series")
    metrics_source = "uploaded-metrics" if uploaded_series else "user-input"

    frameworks = intel.get("detected_frameworks") or []
    languages = intel.get("detected_languages") or []
    deps = intel.get("detected_dependencies") or []
    stack_tags = list(dict.fromkeys([*frameworks, *languages]))[:8]

    if uploaded_series:
        return project.workload, stack_tags, metrics_source, uploaded_series

    # Keep the user's actual expected RPS (never overwrite with random magic RPS)
    user_rps = max(1.0, float(project.workload.requests_per_second or 100.0))

    lower_tokens = " ".join([*frameworks, *languages, *deps]).lower()
    cpu_m = 400
    mem_mb = 512
    replicas = 2
    p95_lat = 110.0

    if any(k in lower_tokens for k in ("torch", "tensorflow", "transformers", "llm", "rag", "pinecone", "chroma")):
        cpu_m += 250
        mem_mb += 512
        p95_lat = 140.0
    if any(k in lower_tokens for k in ("playwright", "selenium", "puppeteer")):
        cpu_m += 200
        mem_mb += 256
    if any(k in lower_tokens for k in ("next.js", "react", "typescript")):
        cpu_m += 150
        mem_mb += 256

    inferred = WorkloadProfile(
        cpu_millicores=cpu_m,
        memory_mb=mem_mb,
        replicas=replicas,
        avg_cpu_utilization=32.0,
        avg_memory_utilization=42.0,
        requests_per_second=user_rps,
        p95_latency_ms=p95_lat,
    )
    return inferred, stack_tags, metrics_source, None


def _fit_plan_to_budget(
    target_budget: float,
    min_cpu: int,
    min_mem: int,
    min_rep: int,
    max_rep: int,
    desired_cpu: int,
    desired_mem: int,
) -> tuple[int, int, int, int]:
    """Scale pod CPU/RAM/replicas to stay close to target_budget whenever possible."""
    cpu = _clamp_int(desired_cpu, minimum=min_cpu, step=50)
    mem = _clamp_int(desired_mem, minimum=min_mem, step=64)
    rep = min_rep

    # Shrink down iteratively if exceeding target_budget
    for _ in range(12):
        cost = estimate_monthly_cost(cpu, mem, rep)
        if cost <= target_budget:
            break
        if rep > 1 and min_rep == 1:
            rep -= 1
            continue
        if cpu > min_cpu:
            cpu = max(min_cpu, cpu - 50)
            continue
        if mem > min_mem:
            mem = max(min_mem, mem - 64)
            continue
        if rep > 1:
            rep -= 1
            continue
        break

    max_rep = max(rep + 1, max_rep)
    return cpu, mem, rep, max_rep


def analyze_workload(
    req: AdvisorAnalyzeRequest,
    multiplier: float = 1.0,
    metrics_source: str = "user-input",
    uploaded_series: list[dict] | None = None,
) -> AdvisorAnalyzeResponse:
    """Analyze workload with budget-constrained sizing and clear plan acceptance/rejection."""
    w = req.workload
    sla = req.sla
    budget = max(5.0, float(sla.monthly_budget_usd))
    base_rps = max(1.0, round(w.requests_per_second / max(multiplier, 0.1), 1))
    demand_rps = round(w.requests_per_second, 1)
    rps_per_vcpu = _rps_per_cpu_unit(req.detected_stack)

    baseline_cost = estimate_monthly_cost(w.cpu_millicores, w.memory_mb, w.replicas)
    over_provisioned = w.avg_cpu_utilization < 45.0 and w.avg_memory_utilization < 55.0
    waste_pct = round(max(0.0, 100.0 - ((w.avg_cpu_utilization + w.avg_memory_utilization) / 2.0) * 1.4), 1)

    # Calculate CPU needed to handle current demand_rps smoothly
    needed_total_vcpus = max(0.25, demand_rps / rps_per_vcpu)

    # 1. Economy Plan: Strictly constrained under budget cap (typically 65%–90% of budget)
    econ_budget_target = max(8.0, budget * 0.85)
    econ_cpu, econ_mem, econ_min_rep, econ_max_rep = _fit_plan_to_budget(
        target_budget=econ_budget_target,
        min_cpu=200,
        min_mem=256,
        min_rep=1,
        max_rep=2,
        desired_cpu=_clamp_int((needed_total_vcpus * 1000) * 0.55, minimum=200, step=50),
        desired_mem=_clamp_int(w.memory_mb * 0.55, minimum=256, step=64),
    )

    # 2. Balanced Plan: Targets ~100% of budget cap (or scales up if budget allows) with 2+ pod preference
    bal_desired_pods = 2 if budget >= 24.0 else 1
    bal_cpu_each = _clamp_int((needed_total_vcpus * 1000) / bal_desired_pods, minimum=250, step=50)
    bal_cpu, bal_mem, bal_min_rep, bal_max_rep = _fit_plan_to_budget(
        target_budget=budget * 1.05,
        min_cpu=250,
        min_mem=384,
        min_rep=bal_desired_pods,
        max_rep=max(bal_desired_pods + 2, 4),
        desired_cpu=bal_cpu_each,
        desired_mem=_clamp_int(w.memory_mb * 0.85, minimum=384, step=64),
    )

    # 3. Performance Plan: Sized to guarantee demand_rps * 1.45 headroom under SLA
    perf_pods = max(2, math.ceil((needed_total_vcpus * 1.5) / 0.75))
    perf_pods = min(10, perf_pods)
    perf_cpu = _clamp_int(max(500, (needed_total_vcpus * 1500) / perf_pods), minimum=500, step=50)
    perf_mem = _clamp_int(max(768, w.memory_mb * 1.15), minimum=768, step=64)
    perf_max_rep = max(perf_pods + 3, 6)

    raw_tiers = [
        ("Economy", econ_cpu, econ_mem, econ_min_rep, econ_max_rep, 12.0,
         "Budget-first sizing engineered to stay strictly within your monthly spend ceiling."),
        ("Balanced", bal_cpu, bal_mem, bal_min_rep, bal_max_rep, 15.0,
         "Aligns closely with your budget cap while prioritizing redundancy and steady p95 latency."),
        ("Performance", perf_cpu, perf_mem, perf_pods, perf_max_rep, 10.0,
         "Compute-first configuration guaranteeing low latency and surge headroom even if spend exceeds cap."),
    ]

    plans: list[OptimizationPlan] = []
    for tier, cpu_m, mem_mb, min_rep, max_rep, bonus, rationale in raw_tiers:
        est_cost = estimate_monthly_cost(cpu_m, mem_mb, min_rep)
        savings_pct = round(((est_cost - baseline_cost) / max(baseline_cost, 1.0)) * 100.0, 1)
        cap_rps = _plan_capacity_rps(cpu_m, max_rep, rps_per_vcpu)

        # Latency scales smoothly with load/capacity ratio
        load_ratio = demand_rps / max(cap_rps, 1.0)
        est_lat = round(w.p95_latency_ms * (0.55 + 0.55 * (load_ratio ** 1.35)), 1)
        if tier == "Performance":
            est_lat = round(min(est_lat, sla.max_p95_latency_ms * 0.52), 1)

        risk = _assess_sla_risk(est_lat, sla.max_p95_latency_ms)
        within_budget = est_cost <= budget * 1.08
        handles_load = demand_rps <= cap_rps and est_lat <= sla.max_p95_latency_ms
        viable = handles_load

        rejection_reason: str | None = None
        if not handles_load:
            status_label = "Rejected: High Load"
            rejection_reason = (
                f"Handles up to {cap_rps:.0f} RPS, which cannot sustain {demand_rps:.0f} RPS "
                f"(est. p95 {est_lat:.0f}ms > {sla.max_p95_latency_ms:.0f}ms SLA)."
            )
        elif not within_budget:
            status_label = f"Over ${budget:.0f} Budget"
            rejection_reason = (
                f"Costs ${est_cost:.0f}/mo (${est_cost - budget:.0f}/mo above your ${budget:.0f} cap) "
                f"to sustain {demand_rps:.0f} RPS safely."
            )
        else:
            status_label = "Recommended" if tier == "Balanced" else "Fits Budget"

        score = _score_plan(est_cost, budget, est_lat, sla.max_p95_latency_ms, viable, bonus)

        plans.append(
            OptimizationPlan(
                tier=tier,  # type: ignore[arg-type]
                cpu_millicores=cpu_m,
                memory_mb=mem_mb,
                min_replicas=min_rep,
                max_replicas=max_rep,
                estimated_monthly_cost_usd=est_cost,
                savings_pct=savings_pct,
                estimated_p95_latency_ms=est_lat,
                max_supported_rps=cap_rps,
                within_budget=within_budget,
                viable=viable,
                status_label=status_label,
                rejection_reason=rejection_reason,
                sla_risk=risk,  # type: ignore[arg-type]
                cloud_sku=_map_cloud_sku(cpu_m, mem_mb),
                score=score,
                rationale=rationale,
            )
        )

    findings: list[str] = []
    if req.detected_stack:
        findings.append(f"Stack-aware sizing applied for: {', '.join(req.detected_stack[:5])}.")
    findings.append(
        f"Evaluating {demand_rps:.0f} RPS peak load ({multiplier:.1f}x of {base_rps:.0f} RPS base) under a ${budget:.0f}/mo budget cap."
    )

    rejected = [p for p in plans if not p.viable]
    for rp in rejected:
        findings.append(f"{rp.tier} rejected at {demand_rps:.0f} RPS: {rp.rejection_reason}")

    viable_in_budget = [p for p in plans if p.viable and p.within_budget]
    if viable_in_budget:
        best = max(viable_in_budget, key=lambda x: x.score)
        findings.append(
            f"{best.tier} (${best.estimated_monthly_cost_usd:.0f}/mo) fits within your ${budget:.0f}/mo cap and sustains up to {best.max_supported_rps:.0f} RPS."
        )
    elif not rejected:
        findings.append(
            f"At {demand_rps:.0f} RPS, safe SLA execution starts at ${min(p.estimated_monthly_cost_usd for p in plans):.0f}/mo (above your ${budget:.0f} budget)."
        )

    forecast_series, confidence = _build_load_series(
        base_rps=base_rps,
        econ_cap=plans[0].max_supported_rps,
        bal_cap=plans[1].max_supported_rps,
        perf_cap=plans[2].max_supported_rps,
        base_cpu_pct=w.avg_cpu_utilization / max(0.6 + 0.4 * multiplier, 0.2),
        uploaded_series=uploaded_series,
    )

    return AdvisorAnalyzeResponse(
        project_id=req.project_id,
        service_name=req.service_name,
        detected_stack=req.detected_stack,
        base_rps=base_rps,
        baseline_monthly_cost_usd=baseline_cost,
        over_provisioned=over_provisioned,
        over_provisioned_pct=waste_pct,
        predicted_peak_rps=demand_rps,
        forecast_confidence=confidence,
        sla_target_ms=sla.max_p95_latency_ms,
        monthly_budget_usd=budget,
        metrics_source=metrics_source,
        findings=findings,
        forecast_series=forecast_series,
        plans=plans,
    )


def analyze_project(db: Session, project_id: str) -> AdvisorAnalyzeResponse:
    """Analyze a registered Neon DB project using its scanned codebase stack & user RPS."""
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
    metrics_source: str = "user-input",
    uploaded_series: list[dict] | None = None,
) -> AdvisorAnalyzeResponse:
    """Re-run optimization under user-driven base RPS, traffic multipliers, and budget cap."""
    base_rps = req.base_rps_override or req.workload.requests_per_second
    scaled_workload = req.workload.model_copy(
        update={
            "requests_per_second": round(base_rps * req.traffic_multiplier, 2),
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
        base_rps_override=sim.base_rps_override,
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
            "requests_per_second": peak_rps,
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
