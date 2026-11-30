"""AI Cloud Advisor service: cost estimation, waste detection, and multi-plan generation."""

from app.schemas.advisor import (
    AdvisorAnalyzeRequest,
    AdvisorAnalyzeResponse,
    OptimizationPlan,
    WhatIfRequest,
)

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
    if ratio <= 0.75:
        return "Low"
    if ratio <= 1.0:
        return "Medium"
    return "High"


def _score_plan(cost: float, budget: float, est_latency: float, max_latency: float, tier_bonus: float) -> float:
    cost_score = max(0.0, min(40.0, 40.0 * (1.0 - (cost / max(budget * 1.5, 1.0)))))
    latency_score = max(0.0, min(45.0, 45.0 * (1.0 - (est_latency / max(max_latency * 1.3, 1.0)))))
    return round(min(100.0, cost_score + latency_score + tier_bonus), 1)


def analyze_workload(req: AdvisorAnalyzeRequest) -> AdvisorAnalyzeResponse:
    """Analyze current workload and produce Economy, Balanced, and Performance plans."""
    w = req.workload
    sla = req.sla

    baseline_cost = estimate_monthly_cost(w.cpu_millicores, w.memory_mb, w.replicas)
    over_provisioned = w.avg_cpu_utilization < 45.0 and w.avg_memory_utilization < 55.0

    findings: list[str] = []
    if over_provisioned:
        findings.append(
            f"Over-provisioning detected: average CPU is {w.avg_cpu_utilization:.1f}% "
            f"and memory is {w.avg_memory_utilization:.1f}%."
        )
    else:
        findings.append(
            f"Resource utilization is healthy (CPU {w.avg_cpu_utilization:.1f}%, "
            f"Memory {w.avg_memory_utilization:.1f}%)."
        )

    if baseline_cost > sla.monthly_budget_usd:
        findings.append(
            f"Baseline cost (${baseline_cost:.2f}/mo) exceeds budget (${sla.monthly_budget_usd:.2f}/mo)."
        )
    if w.p95_latency_ms > sla.max_p95_latency_ms:
        findings.append(
            f"Observed P95 latency ({w.p95_latency_ms:.1f} ms) breaches SLA target ({sla.max_p95_latency_ms:.1f} ms)."
        )

    # Compute utilization-adjusted base CPU/RAM
    cpu_util_factor = max(0.35, min(1.35, (w.avg_cpu_utilization / 65.0)))
    mem_util_factor = max(0.40, min(1.30, (w.avg_memory_utilization / 70.0)))

    tier_specs = [
        ("Economy", 0.85, 0.85, max(1, w.replicas - 1), max(2, w.replicas), 1.12, 10.0,
         "Minimizes monthly cloud spend by trimming idle CPU/RAM headroom while keeping autoscaling bounds."),
        ("Balanced", 1.00, 1.00, max(1, w.replicas), max(3, w.replicas + 2), 0.92, 15.0,
         "Balances cost efficiency with safe burst headroom to keep P95 latency comfortably under SLA."),
        ("Performance", 1.30, 1.25, max(2, w.replicas + 1), max(4, w.replicas + 4), 0.72, 12.0,
         "Prioritizes low P95 latency and spike resilience with higher per-pod requests and replica headroom."),
    ]

    plans: list[OptimizationPlan] = []
    for tier, cpu_mult, mem_mult, min_rep, max_rep, lat_mult, bonus, rationale in tier_specs:
        cand_cpu = _clamp_int(w.cpu_millicores * cpu_util_factor * cpu_mult, minimum=100, step=50)
        cand_mem = _clamp_int(w.memory_mb * mem_util_factor * mem_mult, minimum=128, step=64)
        est_cost = estimate_monthly_cost(cand_cpu, cand_mem, min_rep)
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
                estimated_p95_latency_ms=est_lat,
                sla_risk=risk,  # type: ignore[arg-type]
                score=score,
                rationale=rationale,
            )
        )

    return AdvisorAnalyzeResponse(
        service_name=req.service_name,
        baseline_monthly_cost_usd=baseline_cost,
        over_provisioned=over_provisioned,
        findings=findings,
        plans=plans,
    )


def run_what_if(req: WhatIfRequest) -> AdvisorAnalyzeResponse:
    """Re-run optimization under simulated traffic multipliers and constraint overrides."""
    scaled_workload = req.workload.model_copy(
        update={
            "requests_per_second": round(req.workload.requests_per_second * req.traffic_multiplier, 2),
            "avg_cpu_utilization": min(98.0, round(req.workload.avg_cpu_utilization * (0.6 + 0.4 * req.traffic_multiplier), 1)),
            "p95_latency_ms": round(req.workload.p95_latency_ms * (0.75 + 0.25 * req.traffic_multiplier), 1),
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
    )
    result = analyze_workload(sim_req)
    result.findings.insert(0, f"What-If simulation applied: {req.traffic_multiplier}x traffic multiplier.")
    return result
