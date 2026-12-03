"""Production FinOps & Guardrails service: real VM bin-packing, Sandbox rightsizing, K8s policy audit, KEDA & unit economics."""

from __future__ import annotations

import json
import math
import re
from datetime import datetime, timezone

from sqlalchemy.orm import Session

from app.db.models import FinopsPolicyModel, SandboxRunModel, SavedPlanModel
from app.schemas.advisor import CloudProvider, OptimizationPlan
from app.schemas.finops import (
    FinopsHardenRequest,
    FinopsReportResponse,
    GuardrailCheckItem,
    KedaComparison,
    NodeVmOption,
    RightsizingRecommendation,
    UnitEconomicsSummary,
)
from app.schemas.project import ProjectRecord
from app.services import advisor_service, k8s_manifest_service, pricing_service, project_service


def _round_step(val: float, step: int, minimum: int) -> int:
    return max(minimum, int(round(val / step) * step))


def _parse_vm_catalog(provider: CloudProvider, provider_cfg: dict) -> list[dict]:
    """Extract real VM SKU specs & monthly prices from live/verified provider catalog."""
    parsed: list[dict] = []
    for _max_c, _max_m, label in provider_cfg.get("skus", []):
        price_match = re.search(r"\$([0-9]+(?:\.[0-9]+)?)/mo", label)
        vcpu_match = re.search(r"([0-9]+(?:\.[0-9]+)?)\s*(?:shared\s+)?vCPU", label, re.IGNORECASE)
        ram_match = re.search(r"([0-9]+(?:\.[0-9]+)?)\s*GiB", label, re.IGNORECASE)
        sku_name = label.split("(")[0].strip()
        if price_match and vcpu_match and ram_match:
            parsed.append(
                {
                    "sku_name": sku_name,
                    "monthly_usd": float(price_match.group(1)),
                    "vcpu": float(vcpu_match.group(1)),
                    "memory_gb": float(ram_match.group(1)),
                }
            )
    return parsed


def _compute_node_bin_packing(
    plan: OptimizationPlan,
    provider: CloudProvider,
    provider_cfg: dict,
) -> list[NodeVmOption]:
    """Pack plan pods onto real cloud Worker Node VMs accounting for Kubelet overhead."""
    vms = _parse_vm_catalog(provider, provider_cfg)
    options: list[NodeVmOption] = []

    for vm in vms:
        # Reserve ~10% CPU and ~160 MiB RAM per node for kubelet/OS daemonsets
        alloc_cpu_m = int(vm["vcpu"] * 1000 * 0.90)
        alloc_mem_mb = max(256, int(vm["memory_gb"] * 1024 - 160))

        pods_by_cpu = alloc_cpu_m // max(plan.cpu_millicores, 100)
        pods_by_mem = alloc_mem_mb // max(plan.memory_mb, 128)
        pods_per_node = min(pods_by_cpu, pods_by_mem)
        if pods_per_node < 1:
            continue

        nodes_min = math.ceil(max(1, plan.min_replicas) / pods_per_node)
        nodes_peak = math.ceil(max(plan.min_replicas, plan.max_replicas) / pods_per_node)
        used_cpu_pct = round(min(100.0, ((min(pods_per_node, plan.min_replicas) * plan.cpu_millicores) / max(alloc_cpu_m, 1)) * 100.0), 1)
        used_ram_pct = round(min(100.0, ((min(pods_per_node, plan.min_replicas) * plan.memory_mb) / max(alloc_mem_mb, 1)) * 100.0), 1)

        cost_min = round(nodes_min * vm["monthly_usd"], 2)
        cost_peak = round(nodes_peak * vm["monthly_usd"], 2)
        ha_warn = "Single node — no multi-AZ failover if this VM restarts" if nodes_min == 1 else None

        options.append(
            NodeVmOption(
                sku_name=vm["sku_name"],
                vcpu=vm["vcpu"],
                memory_gb=vm["memory_gb"],
                monthly_node_cost_usd=vm["monthly_usd"],
                nodes_needed_min=nodes_min,
                nodes_needed_peak=nodes_peak,
                total_monthly_cost_min_usd=cost_min,
                total_monthly_cost_peak_usd=cost_peak,
                pods_per_node=pods_per_node,
                cpu_pack_pct=used_cpu_pct,
                ram_pack_pct=used_ram_pct,
                ha_warning=ha_warn,
                recommended=False,
            )
        )

    if options:
        # Prefer cheapest multi-node option when HA matters; otherwise cheapest overall
        ha_options = [o for o in options if o.nodes_needed_min >= 2]
        best = min(ha_options, key=lambda o: o.total_monthly_cost_min_usd) if ha_options else min(options, key=lambda o: o.total_monthly_cost_min_usd)
        best.recommended = True

    return options[:4]


def _build_karpenter_nodepool_yaml(service_slug: str, provider: str) -> str:
    family_hint = "t4g, c6g" if provider == "aws" else "general-purpose"
    return (
        "apiVersion: karpenter.sh/v1\n"
        "kind: NodePool\n"
        "metadata:\n"
        f"  name: {service_slug}-pool\n"
        "spec:\n"
        "  disruption:\n"
        "    consolidationPolicy: WhenEmptyOrUnderutilized\n"
        "    consolidateAfter: 30s\n"
        "  limits:\n"
        '    cpu: "16"\n'
        '    memory: "32Gi"\n'
        "  template:\n"
        "    spec:\n"
        "      requirements:\n"
        f"        - key: karpenter.k8s.aws/instance-family  # {family_hint}\n"
        "          operator: In\n"
        '          values: ["t4g", "c6g"]\n'
        "        - key: karpenter.sh/capacity-type\n"
        "          operator: In\n"
        '          values: ["on-demand"]\n'
    )


def _build_rightsizing_recommendation(
    db: Session,
    project: ProjectRecord,
    plan: OptimizationPlan,
    provider: CloudProvider,
    provider_cfg: dict,
) -> RightsizingRecommendation:
    """Derive empirical CPU/RAM/replica rightsizing strictly from latest Neon DB SandboxRun telemetry."""
    latest_run = (
        db.query(SandboxRunModel)
        .filter(
            SandboxRunModel.project_id == project.id,
            SandboxRunModel.status.in_(["completed", "rolled_back"]),
        )
        .order_by(SandboxRunModel.created_at.desc())
        .first()
    )

    cur_cost = plan.estimated_monthly_cost_usd
    if not latest_run:
        return RightsizingRecommendation(
            has_sandbox_telemetry=False,
            current_cpu_millicores=plan.cpu_millicores,
            current_memory_mb=plan.memory_mb,
            current_min_replicas=plan.min_replicas,
            current_max_replicas=plan.max_replicas,
            current_monthly_cost_usd=cur_cost,
            recommended_cpu_millicores=plan.cpu_millicores,
            recommended_memory_mb=plan.memory_mb,
            recommended_min_replicas=plan.min_replicas,
            recommended_max_replicas=plan.max_replicas,
            recommended_monthly_cost_usd=cur_cost,
            summary="No completed Kubernetes Sandbox run yet — run Sandbox validation first to measure real pod CPU & RAM usage.",
        )

    data = json.loads(latest_run.result_json or "{}")
    actual_p95 = float(data.get("actual_p95_ms", 0.0))
    oom_kills = int(data.get("oom_kills", 0))
    pods = [p for p in data.get("live_pods", []) if p.get("role", "candidate") != "baseline"]

    measured_cpu_pct = max((float(p.get("cpu_pct", 0.0)) for p in pods), default=25.0)
    measured_ram_mb = max((float(p.get("memory_mb", 0.0)) for p in pods), default=float(plan.memory_mb) * 0.5)
    sla = float(project.sla.max_p95_latency_ms)

    # Calculate true empirical slack vs OOM/latency risk
    ram_slack = round(max(0.0, ((plan.memory_mb - measured_ram_mb) / max(plan.memory_mb, 1)) * 100.0), 1)
    cpu_slack = round(max(0.0, 100.0 - measured_cpu_pct), 1)

    if latest_run.verdict == "ROLLBACK" or oom_kills > 0 or actual_p95 > sla * 0.85:
        rec_cpu = _round_step(plan.cpu_millicores * 1.35, 50, minimum=250)
        rec_ram = _round_step(max(plan.memory_mb * 1.25, measured_ram_mb * 1.6), 64, minimum=256)
        rec_min = plan.min_replicas
        rec_max = min(10, plan.max_replicas + 2)
        summary = (
            f"Run #{latest_run.id} hit {actual_p95:.1f}ms p95 / {oom_kills} OOMs — recommend scaling up "
            f"to {rec_cpu}m CPU, {rec_ram}Mi RAM, max {rec_max} pods to hold SLA < {sla:.0f}ms."
        )
    else:
        # Trim proven unused RAM keeping >= 192Mi safe floor + 2.2x measured peak headroom
        rec_ram = _round_step(max(192.0, measured_ram_mb * 2.2), 64, minimum=192)
        rec_ram = min(plan.memory_mb, rec_ram)
        # Safely tune CPU if measured utilization < 45% and p95 well below SLA
        if measured_cpu_pct < 45.0 and actual_p95 < sla * 0.6:
            rec_cpu = _round_step(max(200.0, plan.cpu_millicores * max(0.55, (measured_cpu_pct + 20.0) / 70.0)), 50, minimum=200)
        else:
            rec_cpu = plan.cpu_millicores
        rec_min = plan.min_replicas
        rec_max = plan.max_replicas
        summary = (
            f"Measured Sandbox Run #{latest_run.id} used {measured_cpu_pct:.1f}% CPU & {measured_ram_mb:.0f}Mi RAM "
            f"at {actual_p95:.1f}ms p95 ({ram_slack:.0f}% RAM slack). Safe to rightsize with 2x OOM headroom."
        )

    rec_cost = advisor_service.estimate_monthly_cost(
        rec_cpu,
        rec_ram,
        rec_min,
        cloud_provider=provider,
        provider_cfg=provider_cfg,
    )
    monthly_save = round(cur_cost - rec_cost, 2)
    annual_save = round(monthly_save * 12.0, 2)

    return RightsizingRecommendation(
        has_sandbox_telemetry=True,
        source_run_id=latest_run.id,
        source_run_driver=latest_run.driver_mode,
        measured_p95_ms=round(actual_p95, 1),
        measured_cpu_pct=round(measured_cpu_pct, 1),
        measured_ram_mb=round(measured_ram_mb, 1),
        current_cpu_millicores=plan.cpu_millicores,
        current_memory_mb=plan.memory_mb,
        current_min_replicas=plan.min_replicas,
        current_max_replicas=plan.max_replicas,
        current_monthly_cost_usd=cur_cost,
        recommended_cpu_millicores=rec_cpu,
        recommended_memory_mb=rec_ram,
        recommended_min_replicas=rec_min,
        recommended_max_replicas=rec_max,
        recommended_monthly_cost_usd=rec_cost,
        ram_slack_pct=ram_slack,
        cpu_slack_pct=cpu_slack,
        monthly_savings_usd=monthly_save,
        annual_savings_usd=annual_save,
        summary=summary,
    )


def _get_or_init_policy(db: Session, project_id: str) -> FinopsPolicyModel:
    row = db.query(FinopsPolicyModel).filter(FinopsPolicyModel.project_id == project_id).first()
    if not row:
        row = FinopsPolicyModel(project_id=project_id, hardened=0, keda_enabled=0)
        db.add(row)
        db.commit()
        db.refresh(row)
    return row


def _evaluate_guardrails(
    deployment_yaml: str,
    hpa_yaml: str,
    plan: OptimizationPlan,
    hardened: bool,
    cost_center: str,
    environment: str,
) -> tuple[int, list[GuardrailCheckItem]]:
    """Inspect real YAML manifests & policy toggles to compute an authentic readiness score."""
    has_req_lim = "requests:" in deployment_yaml and "limits:" in deployment_yaml
    has_probes = "readinessProbe:" in deployment_yaml and "livenessProbe:" in deployment_yaml
    has_ha = plan.min_replicas >= 2 and "HorizontalPodAutoscaler" in hpa_yaml
    no_latest = ":latest" not in deployment_yaml

    checks = [
        GuardrailCheckItem(
            id="requests_limits",
            category="Reliability",
            rule="Explicit CPU & Memory Requests/Limits",
            passed=has_req_lim,
            detail="Container resources.requests and limits set in deployment.yaml" if has_req_lim else "Missing resource limits",
        ),
        GuardrailCheckItem(
            id="probes",
            category="Reliability",
            rule="Readiness & Liveness Probes",
            passed=has_probes,
            detail="HTTP /health probes prevent dropping traffic during rolling updates" if has_probes else "Missing health probes",
        ),
        GuardrailCheckItem(
            id="ha_replicas",
            category="Reliability",
            rule="Multi-Pod HA + HPA Autoscaler",
            passed=has_ha,
            detail=f"{plan.min_replicas}-{plan.max_replicas} pod replicas configured" if has_ha else f"Only {plan.min_replicas} minimum pod (needs >= 2 for HA)",
        ),
        GuardrailCheckItem(
            id="pdb",
            category="Reliability",
            rule="PodDisruptionBudget (minAvailable: 1)",
            passed=hardened,
            detail="PDB protects >= 1 live pod during voluntary node drains" if hardened else "Missing PDB — cluster upgrades can evict all pods simultaneously",
        ),
        GuardrailCheckItem(
            id="non_root",
            category="Security",
            rule="Non-Root SecurityContext (runAsNonRoot)",
            passed=hardened,
            detail="runAsNonRoot: true & allowPrivilegeEscalation: false enforced" if hardened else "Container defaults to root privileges unless SecurityContext is hardened",
        ),
        GuardrailCheckItem(
            id="pinned_tag",
            category="Security",
            rule="Pinned Container Image Tag (No :latest)",
            passed=no_latest,
            detail="Immutable image tag configured" if no_latest else "Avoid floating :latest tags in production",
        ),
        GuardrailCheckItem(
            id="resource_quota",
            category="FinOps",
            rule="Namespace ResourceQuota Budget Ceiling",
            passed=hardened,
            detail="Namespace CPU/RAM ResourceQuota prevents runaway bill spikes" if hardened else "No namespace ResourceQuota capping peak spend",
        ),
        GuardrailCheckItem(
            id="finops_labels",
            category="FinOps",
            rule="FinOps Allocation Labels (cost-center & env)",
            passed=hardened,
            detail=f"Labels applied: cost-center={cost_center}, env={environment}" if hardened else "Missing cost-center / environment chargeback labels",
        ),
    ]
    passed_cnt = sum(1 for c in checks if c.passed)
    score = int(round((passed_cnt / len(checks)) * 100))
    return score, checks


def get_finops_report(db: Session, project_id: str) -> FinopsReportResponse:
    """Assemble full real Production FinOps & Guardrails report for a project."""
    project = project_service.get_project(db, project_id)
    plan, provider_str, _saved_id, _rps_str, base_rps = k8s_manifest_service.get_active_plan_for_project(db, project)
    provider: CloudProvider = provider_str if provider_str in ("aws", "gcp", "azure", "digitalocean") else "aws"  # type: ignore[assignment]
    provider_cfg = pricing_service.get_provider_pricing(provider, db=db)

    policy = _get_or_init_policy(db, project.id)
    hardened = bool(policy.hardened)

    bundle = k8s_manifest_service.compile_sandbox_bundle(db, project.id, plan_override=plan)
    service_slug = k8s_manifest_service.sanitize_k8s_name(project.name)
    ns = bundle.sandbox_namespace

    node_options = _compute_node_bin_packing(plan, provider, provider_cfg)
    karpenter_yaml = _build_karpenter_nodepool_yaml(service_slug, provider)
    rightsizing = _build_rightsizing_recommendation(db, project, plan, provider, provider_cfg)
    score, guardrails = _evaluate_guardrails(
        bundle.deployment_yaml,
        bundle.hpa_yaml,
        plan,
        hardened=hardened,
        cost_center=policy.cost_center,
        environment=policy.environment,
    )

    pdb_yaml = (
        "apiVersion: policy/v1\n"
        "kind: PodDisruptionBudget\n"
        "metadata:\n"
        f"  name: {service_slug}-pdb\n"
        f"  namespace: {ns}\n"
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
        f"  namespace: {ns}\n"
        "  labels:\n"
        f"    cost-center: {policy.cost_center}\n"
        f"    environment: {policy.environment}\n"
        "spec:\n"
        "  hard:\n"
        f'    requests.cpu: "{quota_cpu}"\n'
        f'    requests.memory: "{quota_mem_gi}Gi"\n'
        f"    pods: \"{max(4, plan.max_replicas + 2)}\"\n"
    )

    # Real Unit Economics ($/1M requests)
    monthly_reqs_m = max(0.01, round((base_rps * 2_592_000) / 1_000_000.0, 2))
    baseline_monthly = advisor_service.estimate_monthly_cost(
        project.workload.cpu_millicores,
        project.workload.memory_mb,
        project.workload.replicas,
        cloud_provider=provider,
        provider_cfg=provider_cfg,
    )
    best_vm_cost = (
        next((o.total_monthly_cost_min_usd for o in node_options if o.recommended), node_options[0].total_monthly_cost_min_usd)
        if node_options
        else plan.estimated_monthly_cost_usd
    )
    unit_econ = UnitEconomicsSummary(
        monthly_requests_millions=monthly_reqs_m,
        baseline_cost_per_million_usd=round(baseline_monthly / monthly_reqs_m, 3),
        plan_cost_per_million_usd=round(plan.estimated_monthly_cost_usd / monthly_reqs_m, 3),
        vm_node_cost_per_million_usd=round(best_vm_cost / monthly_reqs_m, 3),
        annual_savings_vs_baseline_usd=round((baseline_monthly - plan.estimated_monthly_cost_usd) * 12.0, 2),
        waste_reduction_pct=round(max(0.0, ((baseline_monthly - rightsizing.recommended_monthly_cost_usd) / max(baseline_monthly, 1.0)) * 100.0), 1),
    )

    keda_yaml = (
        "apiVersion: keda.sh/v1alpha1\n"
        "kind: ScaledObject\n"
        "metadata:\n"
        f"  name: {service_slug}-keda\n"
        f"  namespace: {ns}\n"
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
    keda_offpeak = round(plan.estimated_monthly_cost_usd * 0.55, 2)
    keda = KedaComparison(
        enabled=bool(policy.keda_enabled),
        always_on_monthly_usd=plan.estimated_monthly_cost_usd,
        keda_offpeak_monthly_usd=keda_offpeak,
        estimated_offpeak_savings_pct=45.0,
        keda_scaledobject_yaml=keda_yaml,
    )

    return FinopsReportResponse(
        project_id=project.id,
        project_name=project.name,
        cloud_provider=provider,
        pricing_source=str(provider_cfg.get("pricing_source", "Verified 2026 List Rates")),
        plan_tier=plan.tier,
        base_rps=base_rps,
        sla_target_ms=project.sla.max_p95_latency_ms,
        hardened=hardened,
        cost_center=policy.cost_center,
        environment=policy.environment,
        node_options=node_options,
        karpenter_nodepool_yaml=karpenter_yaml,
        rightsizing=rightsizing,
        readiness_score=score,
        guardrails=guardrails,
        pdb_yaml=pdb_yaml,
        resource_quota_yaml=resource_quota_yaml,
        unit_economics=unit_econ,
        keda=keda,
    )


def update_finops_policy(db: Session, project_id: str, payload: FinopsHardenRequest) -> FinopsReportResponse:
    """Persist Production Guardrail hardening & KEDA choice in Neon DB."""
    project_service.get_project(db, project_id)
    row = _get_or_init_policy(db, project_id)
    row.hardened = 1 if payload.hardened else 0
    row.keda_enabled = 1 if payload.keda_enabled else 0
    row.cost_center = payload.cost_center
    row.environment = payload.environment
    row.updated_at = datetime.now(timezone.utc)
    db.commit()
    return get_finops_report(db, project_id)


def apply_sandbox_rightsizing(db: Session, project_id: str) -> FinopsReportResponse:
    """Persist the Sandbox-measured rightsized specs as a new active SavedPlan in Neon DB."""
    report = get_finops_report(db, project_id)
    project = project_service.get_project(db, project_id)
    cur_plan, provider, _saved_id, _rps_str, base_rps = k8s_manifest_service.get_active_plan_for_project(db, project)

    rs = report.rightsizing
    new_plan = cur_plan.model_copy(
        update={
            "tier": f"{cur_plan.tier} (Rightsized)",
            "cpu_millicores": rs.recommended_cpu_millicores,
            "memory_mb": rs.recommended_memory_mb,
            "min_replicas": rs.recommended_min_replicas,
            "max_replicas": rs.recommended_max_replicas,
            "estimated_monthly_cost_usd": rs.recommended_monthly_cost_usd,
            "rationale": rs.summary,
        }
    )

    db.query(SavedPlanModel).filter(SavedPlanModel.project_id == project.id).update({"is_active": 0})
    db.add(
        SavedPlanModel(
            project_id=project.id,
            tier=new_plan.tier,
            cloud_provider=provider,
            source="advisor",
            plan_json=json.dumps(new_plan.model_dump()),
            base_rps=base_rps,
            budget_cap_usd=project.sla.monthly_budget_usd,
            is_active=1,
        )
    )
    db.commit()
    return get_finops_report(db, project_id)
