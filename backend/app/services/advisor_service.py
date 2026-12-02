"""AI Cloud Advisor service: multi-cloud pricing, budget-aware sizing, forecasting, and Neon plan persistence."""

import csv
import io
import json
import math
import numpy as np
from sklearn.linear_model import LinearRegression
from sqlalchemy.orm import Session

from app.db.models import Project, SavedPlanModel
from app.schemas.advisor import (
    AdvisorAnalyzeRequest,
    AdvisorAnalyzeResponse,
    CloudProvider,
    ForecastPoint,
    MetricsUploadResponse,
    OptimizationPlan,
    ProjectWhatIfRequest,
    SavedPlanCreate,
    SavedPlanRecord,
    WhatIfRequest,
)
from app.schemas.project import ProjectRecord, WorkloadProfile
from app.services import pricing_service, project_service


def estimate_monthly_cost(
    cpu_millicores: int,
    memory_mb: int,
    replicas: int,
    cloud_provider: CloudProvider = "aws",
    use_spot: bool = False,
    provider_cfg: dict | None = None,
    include_control_plane: bool = False,
) -> float:
    """Estimate monthly compute (+ optional control plane) cost from live/verified provider rates."""
    cfg = provider_cfg or pricing_service.VERIFIED_PROVIDER_CATALOG.get(
        cloud_provider, pricing_service.VERIFIED_PROVIDER_CATALOG["aws"]
    )
    vcpus = cpu_millicores / 1000.0
    gb_ram = memory_mb / 1024.0
    per_pod = (vcpus * float(cfg["vcpu"])) + (gb_ram * float(cfg["ram_gb"]))
    if use_spot and cfg.get("spot_supported", True):
        per_pod *= float(cfg["spot_mult"])
    cp_fee = float(cfg.get("control_plane_monthly_usd", 0.0)) if include_control_plane else 0.0
    return round(per_pod * replicas + cp_fee, 2)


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


def _map_cloud_sku(
    cpu_millicores: int,
    memory_mb: int,
    cloud_provider: CloudProvider = "aws",
    use_spot: bool = False,
    provider_cfg: dict | None = None,
) -> str:
    """Map pod CPU/RAM requirements to provider-specific cloud instances."""
    cfg = provider_cfg or pricing_service.VERIFIED_PROVIDER_CATALOG.get(
        cloud_provider, pricing_service.VERIFIED_PROVIDER_CATALOG["aws"]
    )
    sku_name = cfg["skus"][-1][2]
    for max_cpu, max_mem, label in cfg["skus"]:
        if cpu_millicores <= max_cpu and memory_mb <= max_mem:
            sku_name = label
            break
    if use_spot and cfg.get("spot_supported", True):
        return f"{sku_name} (Spot)"
    return sku_name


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
    """Generate a 5-point What-If Load vs. Plan Capacity series."""
    multipliers = [1.0, 1.5, 2.0, 3.0, 5.0]
    confidence = 94.0 if (uploaded_series and len(uploaded_series) >= 3) else 88.0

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
    cloud_provider: CloudProvider,
    use_spot: bool,
    provider_cfg: dict | None = None,
    include_control_plane: bool = False,
) -> tuple[int, int, int, int]:
    """Scale pod CPU/RAM/replicas to stay close to target_budget for the chosen provider."""
    cpu = _clamp_int(desired_cpu, minimum=min_cpu, step=50)
    mem = _clamp_int(desired_mem, minimum=min_mem, step=64)
    rep = min_rep

    for _ in range(14):
        cost = estimate_monthly_cost(
            cpu,
            mem,
            rep,
            cloud_provider=cloud_provider,
            use_spot=use_spot,
            provider_cfg=provider_cfg,
            include_control_plane=include_control_plane,
        )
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
    db: Session | None = None,
) -> AdvisorAnalyzeResponse:
    """Analyze workload with live/verified multi-cloud pricing, budget-constrained sizing, and clear plan statuses."""
    w = req.workload
    sla = req.sla
    provider = req.cloud_provider
    provider_cfg = pricing_service.get_provider_pricing(provider, db=db)
    spot_supported = bool(provider_cfg.get("spot_supported", True))
    use_spot = bool(req.use_spot and spot_supported)
    include_cp = bool(req.include_control_plane)
    cp_monthly = float(provider_cfg.get("control_plane_monthly_usd", 0.0))
    cp_cost = cp_monthly if include_cp else 0.0

    budget = max(5.0, float(sla.monthly_budget_usd))
    base_rps = max(1.0, round(w.requests_per_second / max(multiplier, 0.1), 1))
    demand_rps = round(w.requests_per_second, 1)
    rps_per_vcpu = _rps_per_cpu_unit(req.detected_stack)

    baseline_cost = estimate_monthly_cost(
        w.cpu_millicores,
        w.memory_mb,
        w.replicas,
        cloud_provider=provider,
        use_spot=False,
        provider_cfg=provider_cfg,
        include_control_plane=include_cp,
    )
    over_provisioned = w.avg_cpu_utilization < 45.0 and w.avg_memory_utilization < 55.0
    waste_pct = round(max(0.0, 100.0 - ((w.avg_cpu_utilization + w.avg_memory_utilization) / 2.0) * 1.4), 1)

    needed_total_vcpus = max(0.25, demand_rps / rps_per_vcpu)

    econ_budget_target = max(8.0, budget * 0.85)
    econ_cpu, econ_mem, econ_min_rep, econ_max_rep = _fit_plan_to_budget(
        target_budget=econ_budget_target,
        min_cpu=200,
        min_mem=256,
        min_rep=1,
        max_rep=2,
        desired_cpu=_clamp_int((needed_total_vcpus * 1000) * 0.55, minimum=200, step=50),
        desired_mem=_clamp_int(w.memory_mb * 0.55, minimum=256, step=64),
        cloud_provider=provider,
        use_spot=use_spot,
        provider_cfg=provider_cfg,
        include_control_plane=include_cp,
    )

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
        cloud_provider=provider,
        use_spot=use_spot,
        provider_cfg=provider_cfg,
        include_control_plane=include_cp,
    )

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
        est_cost = estimate_monthly_cost(
            cpu_m,
            mem_mb,
            min_rep,
            cloud_provider=provider,
            use_spot=use_spot,
            provider_cfg=provider_cfg,
            include_control_plane=include_cp,
        )
        savings_pct = round(((est_cost - baseline_cost) / max(baseline_cost, 1.0)) * 100.0, 1)
        cap_rps = _plan_capacity_rps(cpu_m, max_rep, rps_per_vcpu)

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
                tier=tier,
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
                cloud_sku=_map_cloud_sku(
                cpu_m,
                mem_mb,
                cloud_provider=provider,
                use_spot=use_spot,
                provider_cfg=provider_cfg,
            ),
                score=score,
                rationale=rationale,
            )
        )

    findings: list[str] = []
    if req.detected_stack:
        findings.append(f"Stack-aware sizing applied for: {', '.join(req.detected_stack[:5])}.")
    findings.append(
        f"Provider: {provider.upper()} {'(Spot/Preemptible)' if use_spot else '(On-Demand)'} • "
        f"Evaluating {demand_rps:.0f} RPS under ${budget:.0f}/mo cap."
    )

    for rp in [p for p in plans if not p.viable]:
        findings.append(f"{rp.tier} rejected at {demand_rps:.0f} RPS: {rp.rejection_reason}")

    viable_in_budget = [p for p in plans if p.viable and p.within_budget]
    if viable_in_budget:
        best = max(viable_in_budget, key=lambda x: x.score)
        findings.append(
            f"{best.tier} (${best.estimated_monthly_cost_usd:.0f}/mo) fits within your ${budget:.0f}/mo cap and sustains up to {best.max_supported_rps:.0f} RPS."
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
        cloud_provider=provider,
        use_spot=use_spot,
        spot_supported=spot_supported,
        include_control_plane=include_cp,
        control_plane_cost_usd=cp_cost,
        control_plane_label=str(provider_cfg.get("control_plane_label", "Control Plane ($0)")),
        pricing_source=str(provider_cfg.get("pricing_source", "Verified 2026 List Rates")),
        pricing_is_live=bool(provider_cfg.get("pricing_is_live", False)),
        pricing_fetched_at=provider_cfg.get("fetched_at"),
        provider_note=provider_cfg["note"],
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


def analyze_project(
    db: Session,
    project_id: str,
    cloud_provider: CloudProvider = "aws",
    use_spot: bool = False,
    include_control_plane: bool = False,
) -> AdvisorAnalyzeResponse:
    """Analyze a registered Neon DB project using its scanned codebase stack & user RPS."""
    project = project_service.get_project(db, project_id)
    inferred_workload, stack_tags, metrics_source, uploaded_series = infer_stack_profile(project)
    req = AdvisorAnalyzeRequest(
        project_id=project.id,
        service_name=project.name,
        workload=inferred_workload,
        sla=project.sla,
        detected_stack=stack_tags,
        cloud_provider=cloud_provider,
        use_spot=use_spot,
        include_control_plane=include_control_plane,
    )
    return analyze_workload(
        req,
        multiplier=1.0,
        metrics_source=metrics_source,
        uploaded_series=uploaded_series,
        db=db,
    )


def run_what_if(
    req: WhatIfRequest,
    metrics_source: str = "user-input",
    uploaded_series: list[dict] | None = None,
    db: Session | None = None,
) -> AdvisorAnalyzeResponse:
    """Re-run optimization under user-driven base RPS, cloud provider, traffic multipliers, and budget cap."""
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
        cloud_provider=req.cloud_provider,
        use_spot=req.use_spot,
        include_control_plane=req.include_control_plane,
    )
    result = analyze_workload(
        sim_req,
        multiplier=req.traffic_multiplier,
        metrics_source=metrics_source,
        uploaded_series=uploaded_series,
        db=db,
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
        cloud_provider=sim.cloud_provider,
        use_spot=sim.use_spot,
        include_control_plane=sim.include_control_plane,
    )
    return run_what_if(req, metrics_source=metrics_source, uploaded_series=uploaded_series, db=db)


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


def save_project_plan(db: Session, project_id: str, payload: SavedPlanCreate) -> SavedPlanRecord:
    """Persist a selected or AI-imported plan into Neon PostgreSQL and mark it active."""
    project = db.query(Project).filter(Project.id == project_id).first()
    if not project:
        from fastapi import HTTPException, status
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Project '{project_id}' not found")

    # Mark previous saved plans for this project inactive
    db.query(SavedPlanModel).filter(SavedPlanModel.project_id == project_id).update({"is_active": 0})

    record = SavedPlanModel(
        project_id=project_id,
        tier=payload.plan.tier,
        cloud_provider=payload.cloud_provider,
        source=payload.source,
        plan_json=json.dumps(payload.plan.model_dump()),
        base_rps=payload.base_rps,
        budget_cap_usd=payload.budget_cap_usd,
        is_active=1,
    )
    db.add(record)
    db.commit()
    db.refresh(record)

    return SavedPlanRecord(
        id=record.id,
        project_id=record.project_id,
        tier=record.tier,
        cloud_provider=record.cloud_provider,
        source=record.source,
        base_rps=record.base_rps,
        budget_cap_usd=record.budget_cap_usd,
        is_active=bool(record.is_active),
        plan=OptimizationPlan(**json.loads(record.plan_json)),
        created_at=record.created_at,
    )


def list_saved_plans(db: Session, project_id: str) -> list[SavedPlanRecord]:
    """Retrieve persisted plans for a project from Neon PostgreSQL."""
    rows = (
        db.query(SavedPlanModel)
        .filter(SavedPlanModel.project_id == project_id)
        .order_by(SavedPlanModel.created_at.desc())
        .all()
    )
    return [
        SavedPlanRecord(
            id=r.id,
            project_id=r.project_id,
            tier=r.tier,
            cloud_provider=r.cloud_provider,
            source=r.source,
            base_rps=r.base_rps,
            budget_cap_usd=r.budget_cap_usd,
            is_active=bool(r.is_active),
            plan=OptimizationPlan(**json.loads(r.plan_json)),
            created_at=r.created_at,
        )
        for r in rows
    ]
