"""Production FinOps & Guardrails service: real VM bin-packing, Sandbox rightsizing, K8s policy audit, KEDA & unit economics."""

from __future__ import annotations

import json
import math
import re
from datetime import datetime, timezone

import httpx
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db.models import FinopsPolicyModel, SandboxRunModel, SavedPlanModel
from app.schemas.advisor import CloudProvider, OptimizationPlan
from app.schemas.finops import (
    FinopsAiReview,
    FinopsFixCheckRequest,
    FinopsHardenRequest,
    FinopsReportResponse,
    GuardrailCheckItem,
    KedaComparison,
    NodeVmOption,
    PreviousPlanSnapshot,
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

    # Calculate measured slack vs OOM/latency risk
    ram_slack = round(max(0.0, ((plan.memory_mb - measured_ram_mb) / max(plan.memory_mb, 1)) * 100.0), 1)
    cpu_slack = round(max(0.0, 100.0 - measured_cpu_pct), 1)

    if latest_run.verdict == "ROLLBACK" or oom_kills > 0 or actual_p95 > sla * 0.85:
        rec_cpu = _round_step(plan.cpu_millicores * 1.35, 50, minimum=250)
        rec_ram = _round_step(max(plan.memory_mb * 1.25, measured_ram_mb * 1.6), 64, minimum=256)
        rec_min = plan.min_replicas
        rec_max = min(10, plan.max_replicas + 2)
        needs_change = (
            rec_cpu != plan.cpu_millicores
            or rec_ram != plan.memory_mb
            or rec_max != plan.max_replicas
        )
        summary = (
            f"Sandbox test hit {actual_p95:.1f}ms response time (limit {sla:.0f}ms, {oom_kills} crash/OOMs). "
            f"Increase pods to {rec_cpu}m CPU, {rec_ram}Mi RAM, and up to {rec_max} pods so spikes stay fast."
        )
    else:
        # Safe 2x memory floor down to 128Mi when measured usage is light (e.g. <= 55Mi)
        rec_ram = _round_step(max(128.0, measured_ram_mb * 2.2), 64, minimum=128)
        rec_ram = min(plan.memory_mb, rec_ram)
        # Safely tune CPU if measured utilization < 45% and latency has comfortable SLA headroom
        if measured_cpu_pct < 45.0 and actual_p95 < sla * 0.72:
            rec_cpu = _round_step(max(200.0, plan.cpu_millicores * max(0.55, (measured_cpu_pct + 20.0) / 70.0)), 50, minimum=200)
            rec_cpu = min(plan.cpu_millicores, rec_cpu)
        else:
            rec_cpu = plan.cpu_millicores
        rec_min = plan.min_replicas
        rec_max = plan.max_replicas
        needs_change = (
            rec_cpu != plan.cpu_millicores
            or rec_ram != plan.memory_mb
            or rec_max != plan.max_replicas
        )
        if needs_change:
            summary = (
                f"Test used {measured_cpu_pct:.1f}% CPU and {measured_ram_mb:.0f}Mi RAM at {actual_p95:.1f}ms p95 "
                f"({ram_slack:.0f}% RAM headroom). Safe to lower allocation to {rec_cpu}m CPU / {rec_ram}Mi RAM with a 2x crash buffer."
            )
        elif actual_p95 >= sla * 0.72:
            summary = (
                f"Test used {measured_cpu_pct:.1f}% CPU & {measured_ram_mb:.0f}Mi RAM, but p95 latency ({actual_p95:.1f}ms) "
                f"is close to your {sla:.0f}ms goal — keeping {plan.cpu_millicores}m CPU / {plan.memory_mb}Mi RAM to protect speed."
            )
        else:
            summary = (
                f"Your plan ({plan.cpu_millicores}m CPU / {plan.memory_mb}Mi RAM) is already at the safest efficient floor "
                f"for your test usage ({measured_cpu_pct:.1f}% CPU, {measured_ram_mb:.0f}Mi RAM, {actual_p95:.1f}ms p95) — no change needed."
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
        needs_change=needs_change,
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
    pdb_yaml: str,
    resource_quota_yaml: str,
    plan: OptimizationPlan,
    cost_center: str,
    environment: str,
) -> tuple[int, list[GuardrailCheckItem]]:
    """Inspect real compiled Kubernetes YAML manifests to compute an authentic readiness score."""
    has_req_lim = "requests:" in deployment_yaml and "limits:" in deployment_yaml
    has_probes = "readinessProbe:" in deployment_yaml and "livenessProbe:" in deployment_yaml
    has_ha = plan.min_replicas >= 2 and "HorizontalPodAutoscaler" in hpa_yaml
    has_pdb = "kind: PodDisruptionBudget" in pdb_yaml and "minAvailable:" in pdb_yaml
    has_non_root = "runAsNonRoot: true" in deployment_yaml and "allowPrivilegeEscalation: false" in deployment_yaml
    no_latest = ":latest" not in deployment_yaml
    has_quota = "kind: ResourceQuota" in resource_quota_yaml
    has_labels = f"cost-center: {cost_center}" in deployment_yaml and f"environment: {environment}" in deployment_yaml

    checks = [
        GuardrailCheckItem(
            id="requests_limits",
            category="Reliability",
            rule="CPU & Memory Limits Set",
            passed=has_req_lim,
            detail="Included in deployment.yaml so one pod cannot starve others." if has_req_lim else "Missing CPU/RAM limits in deployment.yaml",
        ),
        GuardrailCheckItem(
            id="probes",
            category="Reliability",
            rule="Automatic Health Checks (/health)",
            passed=has_probes,
            detail="Readiness & liveness probes prevent dropped user traffic during restarts." if has_probes else "Missing health probes",
        ),
        GuardrailCheckItem(
            id="ha_replicas",
            category="Reliability",
            rule="Backup Replicas & Auto-Scaling (2+ Pods)",
            passed=has_ha,
            detail=f"{plan.min_replicas}–{plan.max_replicas} pods with auto-scaling keep the app online." if has_ha else f"Only {plan.min_replicas} minimum pod (needs >= 2 for zero downtime)",
        ),
        GuardrailCheckItem(
            id="pdb",
            category="Reliability",
            rule="Zero-Downtime Node Update Shield (PDB)",
            passed=has_pdb,
            fixable=True,
            detail="pdb.yaml guarantees at least 1 pod stays live during cloud maintenance." if has_pdb else "Missing pdb.yaml — cluster updates can briefly stop all pods",
        ),
        GuardrailCheckItem(
            id="non_root",
            category="Security",
            rule="Non-Admin Container Security (Non-Root)",
            passed=has_non_root,
            fixable=True,
            detail="deployment.yaml enforces runAsNonRoot (UID 10001) & drops root privileges." if has_non_root else "Container currently defaults to root privileges in deployment.yaml",
        ),
        GuardrailCheckItem(
            id="pinned_tag",
            category="Security",
            rule="Locked App Version Tag (No :latest)",
            passed=no_latest,
            fixable=False,
            detail="Versioned image tag configured in deployment.yaml." if no_latest else "Avoid floating :latest tags in production",
        ),
        GuardrailCheckItem(
            id="resource_quota",
            category="FinOps",
            rule="Namespace Monthly Spend Ceiling (Quota)",
            passed=has_quota,
            fixable=True,
            detail="resourcequota.yaml caps max CPU, RAM & pod count against runaway bills." if has_quota else "No ResourceQuota capping peak namespace spend",
        ),
        GuardrailCheckItem(
            id="finops_labels",
            category="FinOps",
            rule="Team & Environment Billing Tags",
            passed=has_labels,
            fixable=True,
            detail=f"Applied cost-center={cost_center}, env={environment} to deployment.yaml." if has_labels else "Missing cost-center & environment labels in deployment.yaml",
        ),
    ]
    passed_cnt = sum(1 for c in checks if c.passed)
    score = int(round((passed_cnt / len(checks)) * 100))
    return score, checks


def _build_baseline_ai_review(
    project: ProjectRecord,
    plan: OptimizationPlan,
    rightsizing: RightsizingRecommendation,
    node_options: list[NodeVmOption],
    guardrails: list[GuardrailCheckItem],
    score: int,
    hardened: bool,
) -> FinopsAiReview:
    """Build an accurate plain-English verdict directly from measured telemetry and real YAML inspection."""
    failing = [g for g in guardrails if not g.passed]
    best_vm = next((n for n in node_options if n.recommended), node_options[0] if node_options else None)

    if rightsizing.has_sandbox_telemetry and rightsizing.measured_p95_ms and rightsizing.measured_p95_ms > project.sla.max_p95_latency_ms:
        verdict = "Under-Powered (Speed Risk)"
        headline = (
            f"Your {plan.tier} plan hit {rightsizing.measured_p95_ms:.0f}ms in Sandbox, which is slower than your "
            f"{project.sla.max_p95_latency_ms:.0f}ms goal. Bump specs before deploying to real traffic."
        )
    elif rightsizing.needs_change:
        verdict = "Over-Allocated (Can Save Cost)"
        headline = (
            f"Your {plan.tier} plan handles traffic smoothly, but real tests used only {rightsizing.measured_cpu_pct}% CPU and "
            f"{rightsizing.measured_ram_mb:.0f}Mi RAM. Tuning down saves ~${max(0.0, rightsizing.monthly_savings_usd):.2f}/mo safely."
        )
    elif len(failing) > 0:
        verdict = "Good Fit — Needs Security & Cost Fixes"
        headline = (
            f"Your pod size ({plan.cpu_millicores}m CPU / {plan.memory_mb}Mi RAM) fits well, but {len(failing)} production "
            f"safety & billing checks are still missing from your Kubernetes YAML files."
        )
    else:
        verdict = "Healthy & Production-Ready"
        headline = (
            f"Your {plan.tier} plan passes latency, sizing, and all {len(guardrails)} safety checks — ready to download and deploy."
        )

    if best_vm:
        expect_vm = (
            f"On {best_vm.sku_name} cloud servers (${best_vm.total_monthly_cost_min_usd:.2f}/mo min across "
            f"{best_vm.nodes_needed_min} VM{'s' if best_vm.nodes_needed_min > 1 else ''}), auto-scaling can expand up to "
            f"{plan.max_replicas} pods (${best_vm.total_monthly_cost_peak_usd:.2f}/mo at peak)."
        )
    else:
        expect_vm = f"Auto-scales between {plan.min_replicas} and {plan.max_replicas} pods within ${plan.estimated_monthly_cost_usd:.2f}/mo."

    if rightsizing.has_sandbox_telemetry:
        spec_exp = rightsizing.summary
    else:
        spec_exp = "Run a live Kubernetes Sandbox test first so the analyzer can inspect real CPU %, RAM MiB, and response speed."

    problems: list[str] = []
    if failing:
        problems.append(f"Missing YAML protections: {', '.join(g.rule for g in failing)}.")
    if best_vm and best_vm.ha_warning:
        problems.append("Server failover risk: all pods sit on 1 VM node; use 2+ smaller VMs for zero downtime.")
    if rightsizing.needs_change:
        problems.append(
            f"Spec adjustment available: {plan.cpu_millicores}m/{plan.memory_mb}Mi -> "
            f"{rightsizing.recommended_cpu_millicores}m/{rightsizing.recommended_memory_mb}Mi."
        )
    if not problems:
        problems.append("No active risks detected — next capability: validate final export bundle or test 2x–3x burst traffic.")

    fix_summary = (
        "All security, zero-downtime (PDB), spending quota, and billing tags are applied inside deployment.yaml and the Sandbox ZIP bundle."
        if hardened
        else "Click 'Let AI Fix All Checks & Update Bundle' to inject Non-Root SecurityContext, billing labels, pdb.yaml, and resourcequota.yaml directly into your Kubernetes bundle."
    )

    return FinopsAiReview(
        powered_by="Telemetry & YAML Analyzer",
        is_llm_generated=False,
        verdict_badge=verdict,
        headline=headline,
        what_to_expect=expect_vm,
        spec_explanation=spec_exp,
        problems_and_next_steps=problems,
        fix_summary=fix_summary,
        generated_at=datetime.now(timezone.utc).isoformat(),
    )


def _call_llm_finops_review(
    project: ProjectRecord,
    plan: OptimizationPlan,
    rightsizing: RightsizingRecommendation,
    node_options: list[NodeVmOption],
    guardrails: list[GuardrailCheckItem],
    score: int,
    hardened: bool,
    deployment_yaml: str,
) -> FinopsAiReview | None:
    """Invoke live configured LLM (Groq/Gemini/OpenAI) to audit manifests & Sandbox metrics in plain English."""
    settings = get_settings()
    if not (settings.groq_api_key or settings.gemini_api_key or settings.openai_api_key):
        return None

    best_vm = next((n for n in node_options if n.recommended), node_options[0] if node_options else None)
    failing_rules = [f"{g.category}: {g.rule} ({g.detail})" for g in guardrails if not g.passed]
    passing_rules = [g.rule for g in guardrails if g.passed]

    context = {
        "project": project.name,
        "stack": (project.context_data or {}).get("detected_frameworks", []),
        "sla_max_p95_ms": project.sla.max_p95_latency_ms,
        "monthly_budget_usd": project.sla.monthly_budget_usd,
        "active_plan": {
            "tier": plan.tier,
            "cpu_millicores": plan.cpu_millicores,
            "memory_mb": plan.memory_mb,
            "replicas": f"{plan.min_replicas}-{plan.max_replicas}",
            "monthly_usd": plan.estimated_monthly_cost_usd,
        },
        "sandbox_measured": {
            "has_telemetry": rightsizing.has_sandbox_telemetry,
            "cpu_pct": rightsizing.measured_cpu_pct,
            "ram_mb": rightsizing.measured_ram_mb,
            "p95_ms": rightsizing.measured_p95_ms,
            "recommended_cpu_m": rightsizing.recommended_cpu_millicores,
            "recommended_ram_mb": rightsizing.recommended_memory_mb,
            "needs_change": rightsizing.needs_change,
        },
        "best_vm": best_vm.model_dump() if best_vm else None,
        "readiness_score": score,
        "hardened_applied": hardened,
        "failing_checks": failing_rules,
        "passing_checks": passing_rules,
        "deployment_yaml_snippet": deployment_yaml[:1400],
    }

    prompt = (
        "You are a senior Kubernetes & FinOps engineer explaining results in simple, everyday English to an app developer.\n"
        "Avoid heavy buzzwords like 'empirical' or internal database names. Explain clearly based ONLY on this real JSON data:\n"
        f"{json.dumps(context, indent=2)}\n\n"
        "Return ONLY valid JSON with these exact keys:\n"
        '{\n'
        '  "verdict_badge": "3-5 word status e.g. Good Fit - Needs Fixes",\n'
        '  "headline": "2 plain-English sentences judging how good this plan is right now",\n'
        '  "what_to_expect": "1-2 sentences on latency, scaling, and real server bill behavior in production",\n'
        '  "spec_explanation": "1-2 clear sentences explaining why the Sandbox test suggests changing (or keeping) CPU/RAM",\n'
        '  "problems_and_next_steps": ["short bullet 1", "short bullet 2", "short bullet 3"],\n'
        '  "fix_summary": "1 sentence on what YAML fixes were applied or should be applied in deployment.yaml / pdb.yaml / resourcequota.yaml"\n'
        "}"
    )

    raw_text: str | None = None
    provider_label = "AI Reviewer"
    try:
        if settings.groq_api_key:
            model_name = settings.llm_model or "openai/gpt-oss-120b"
            provider_label = f"Groq AI ({model_name})"
            with httpx.Client(timeout=18.0) as client:
                resp = client.post(
                    "https://api.groq.com/openai/v1/chat/completions",
                    headers={"Authorization": f"Bearer {settings.groq_api_key}"},
                    json={
                        "model": model_name,
                        "messages": [{"role": "user", "content": prompt}],
                        "temperature": 0.2,
                    },
                )
                resp.raise_for_status()
                raw_text = resp.json()["choices"][0]["message"]["content"].strip()
        elif settings.gemini_api_key:
            model_name = settings.llm_model or "gemini-2.0-flash"
            provider_label = f"Gemini AI ({model_name})"
            url = f"https://generativelanguage.googleapis.com/v1beta/models/{model_name}:generateContent?key={settings.gemini_api_key}"
            with httpx.Client(timeout=18.0) as client:
                resp = client.post(url, json={"contents": [{"parts": [{"text": prompt}]}]})
                resp.raise_for_status()
                raw_text = resp.json()["candidates"][0]["content"]["parts"][0]["text"].strip()
        elif settings.openai_api_key:
            model_name = settings.llm_model or "gpt-4o-mini"
            provider_label = f"OpenAI ({model_name})"
            with httpx.Client(timeout=18.0) as client:
                resp = client.post(
                    "https://api.openai.com/v1/chat/completions",
                    headers={"Authorization": f"Bearer {settings.openai_api_key}"},
                    json={
                        "model": model_name,
                        "messages": [{"role": "user", "content": prompt}],
                        "temperature": 0.2,
                    },
                )
                resp.raise_for_status()
                raw_text = resp.json()["choices"][0]["message"]["content"].strip()
    except Exception:
        return None

    if not raw_text:
        return None

    cleaned = raw_text
    if "```" in cleaned:
        m = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", cleaned, re.DOTALL)
        if m:
            cleaned = m.group(1)
    try:
        parsed = json.loads(cleaned)
        return FinopsAiReview(
            powered_by=provider_label,
            is_llm_generated=True,
            verdict_badge=str(parsed.get("verdict_badge") or "AI Plan Audit"),
            headline=str(parsed.get("headline") or ""),
            what_to_expect=str(parsed.get("what_to_expect") or ""),
            spec_explanation=str(parsed.get("spec_explanation") or rightsizing.summary),
            problems_and_next_steps=[str(x) for x in parsed.get("problems_and_next_steps", [])][:5],
            fix_summary=str(parsed.get("fix_summary") or ""),
            generated_at=datetime.now(timezone.utc).isoformat(),
        )
    except Exception:
        return None


def get_finops_report(db: Session, project_id: str) -> FinopsReportResponse:
    """Assemble full Production FinOps & Safety Check report for a project."""
    project = project_service.get_project(db, project_id)
    plan, provider_str, _saved_id, _rps_str, base_rps = k8s_manifest_service.get_active_plan_for_project(db, project)
    provider: CloudProvider = provider_str if provider_str in ("aws", "gcp", "azure", "digitalocean") else "aws"  # type: ignore[assignment]
    provider_cfg = pricing_service.get_provider_pricing(provider, db=db)

    policy = _get_or_init_policy(db, project.id)
    fixed_rules = sorted(k8s_manifest_service.get_policy_fixed_rules(policy))

    bundle = k8s_manifest_service.compile_sandbox_bundle(db, project.id, plan_override=plan)
    hardened = bundle.hardened
    service_slug = k8s_manifest_service.sanitize_k8s_name(project.name)
    ns = bundle.sandbox_namespace

    # Compute real previous plan snapshot for 1-to-1 Before vs After comparison
    prev_row = (
        db.query(SavedPlanModel)
        .filter(SavedPlanModel.project_id == project.id, SavedPlanModel.is_active == 0)
        .order_by(SavedPlanModel.created_at.desc())
        .first()
    )
    prev_snapshot: PreviousPlanSnapshot | None = None
    if prev_row:
        try:
            p_old = OptimizationPlan(**json.loads(prev_row.plan_json))
            prev_snapshot = PreviousPlanSnapshot(
                tier=p_old.tier,
                cpu_millicores=p_old.cpu_millicores,
                memory_mb=p_old.memory_mb,
                min_replicas=p_old.min_replicas,
                max_replicas=p_old.max_replicas,
                monthly_cost_usd=p_old.estimated_monthly_cost_usd,
                source_label=f"Previous Plan ({p_old.tier})",
            )
        except Exception:
            prev_snapshot = None

    baseline_monthly = advisor_service.estimate_monthly_cost(
        project.workload.cpu_millicores,
        project.workload.memory_mb,
        project.workload.replicas,
        cloud_provider=provider,
        provider_cfg=provider_cfg,
    )
    if prev_snapshot is None:
        prev_snapshot = PreviousPlanSnapshot(
            tier="Unoptimized Baseline",
            cpu_millicores=project.workload.cpu_millicores,
            memory_mb=project.workload.memory_mb,
            min_replicas=project.workload.replicas,
            max_replicas=project.workload.replicas,
            monthly_cost_usd=baseline_monthly,
            source_label="Starting Baseline Setup",
        )

    pdb_yaml, resource_quota_yaml, keda_yaml = k8s_manifest_service.build_policy_manifests(
        service_slug=service_slug,
        sandbox_ns=ns,
        plan=plan,
        cost_center=policy.cost_center,
        environment=policy.environment,
        base_rps=base_rps,
    )

    node_options = _compute_node_bin_packing(plan, provider, provider_cfg)
    karpenter_yaml = _build_karpenter_nodepool_yaml(service_slug, provider)
    rightsizing = _build_rightsizing_recommendation(db, project, plan, provider, provider_cfg)
    score, guardrails = _evaluate_guardrails(
        bundle.deployment_yaml,
        bundle.hpa_yaml,
        bundle.pdb_yaml,
        bundle.resource_quota_yaml,
        plan,
        cost_center=policy.cost_center,
        environment=policy.environment,
    )

    ai_review: FinopsAiReview | None = None
    if policy.ai_review_json:
        try:
            ai_review = FinopsAiReview(**json.loads(policy.ai_review_json))
        except Exception:
            ai_review = None
    if ai_review is None:
        ai_review = _build_baseline_ai_review(
            project=project,
            plan=plan,
            rightsizing=rightsizing,
            node_options=node_options,
            guardrails=guardrails,
            score=score,
            hardened=hardened,
        )

    # Real Unit Economics ($/1M requests)
    monthly_reqs_m = max(0.01, round((base_rps * 2_592_000) / 1_000_000.0, 2))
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
        fixed_rules=fixed_rules,
        cost_center=policy.cost_center,
        environment=policy.environment,
        previous_plan=prev_snapshot,
        node_options=node_options,
        karpenter_nodepool_yaml=karpenter_yaml,
        rightsizing=rightsizing,
        readiness_score=score,
        guardrails=guardrails,
        deployment_yaml=bundle.deployment_yaml,
        pdb_yaml=pdb_yaml,
        resource_quota_yaml=resource_quota_yaml,
        unit_economics=unit_econ,
        keda=keda,
        ai_review=ai_review,
    )


def update_finops_policy(db: Session, project_id: str, payload: FinopsHardenRequest) -> FinopsReportResponse:
    """Persist Kubernetes security, PDB, quota, label, and KEDA fixes so Sandbox bundles update too."""
    project_service.get_project(db, project_id)
    row = _get_or_init_policy(db, project_id)
    row.hardened = 1 if payload.hardened else 0
    row.fixed_rules_json = json.dumps(list(k8s_manifest_service.FIXABLE_RULE_IDS) if payload.hardened else [])
    row.keda_enabled = 1 if payload.keda_enabled else 0
    row.cost_center = payload.cost_center
    row.environment = payload.environment
    row.ai_review_json = None
    row.updated_at = datetime.now(timezone.utc)
    db.commit()
    return get_finops_report(db, project_id)


def fix_finops_check(db: Session, project_id: str, payload: FinopsFixCheckRequest) -> FinopsReportResponse:
    """Apply or revert an individual check (or all checks) with AI analysis, updating bundles immediately."""
    project_service.get_project(db, project_id)
    row = _get_or_init_policy(db, project_id)
    active = k8s_manifest_service.get_policy_fixed_rules(row)

    if payload.rule_id == "all":
        active = set(k8s_manifest_service.FIXABLE_RULE_IDS) if payload.enable else set()
    elif payload.rule_id in k8s_manifest_service.FIXABLE_RULE_IDS:
        if payload.enable:
            active.add(payload.rule_id)
        else:
            active.discard(payload.rule_id)

    row.fixed_rules_json = json.dumps(sorted(active))
    row.hardened = 1 if all(r in active for r in k8s_manifest_service.FIXABLE_RULE_IDS) else 0
    row.cost_center = payload.cost_center
    row.environment = payload.environment
    if payload.keda_enabled is not None:
        row.keda_enabled = 1 if payload.keda_enabled else 0
    row.ai_review_json = None
    row.updated_at = datetime.now(timezone.utc)
    db.commit()

    return run_ai_finops_review(
        db=db,
        project_id=project_id,
        auto_fix=False,
        cost_center=payload.cost_center,
        environment=payload.environment,
        keda_enabled=payload.keda_enabled,
    )


def run_ai_finops_review(
    db: Session,
    project_id: str,
    auto_fix: bool = False,
    cost_center: str = "aios-platform",
    environment: str = "production",
    keda_enabled: bool | None = None,
) -> FinopsReportResponse:
    """Run live AI review across Sandbox usage + K8s YAML, optionally fixing & updating bundle manifests."""
    project = project_service.get_project(db, project_id)
    row = _get_or_init_policy(db, project_id)
    if auto_fix:
        row.hardened = 1
        row.fixed_rules_json = json.dumps(list(k8s_manifest_service.FIXABLE_RULE_IDS))
        row.cost_center = cost_center
        row.environment = environment
        if keda_enabled is not None:
            row.keda_enabled = 1 if keda_enabled else 0
        row.updated_at = datetime.now(timezone.utc)
        db.commit()

    report = get_finops_report(db, project_id)
    plan, _provider, _saved_id, _rps_str, _base_rps = k8s_manifest_service.get_active_plan_for_project(db, project)
    bundle = k8s_manifest_service.compile_sandbox_bundle(db, project.id, plan_override=plan)

    llm_review = _call_llm_finops_review(
        project=project,
        plan=plan,
        rightsizing=report.rightsizing,
        node_options=report.node_options,
        guardrails=report.guardrails,
        score=report.readiness_score,
        hardened=report.hardened,
        deployment_yaml=bundle.deployment_yaml,
    )
    if llm_review is None:
        llm_review = _build_baseline_ai_review(
            project=project,
            plan=plan,
            rightsizing=report.rightsizing,
            node_options=report.node_options,
            guardrails=report.guardrails,
            score=report.readiness_score,
            hardened=report.hardened,
        )

    row.ai_review_json = json.dumps(llm_review.model_dump())
    row.updated_at = datetime.now(timezone.utc)
    db.commit()
    return get_finops_report(db, project_id)


def apply_sandbox_rightsizing(db: Session, project_id: str) -> FinopsReportResponse:
    """Persist the Sandbox-tuned CPU/RAM specs as the active SavedPlan."""
    report = get_finops_report(db, project_id)
    project = project_service.get_project(db, project_id)
    cur_plan, provider, _saved_id, _rps_str, base_rps = k8s_manifest_service.get_active_plan_for_project(db, project)

    rs = report.rightsizing
    base_tier = re.sub(r"\s*\((?:Rightsized|Tuned)\)$", "", cur_plan.tier).strip()
    new_plan = cur_plan.model_copy(
        update={
            "tier": f"{base_tier} (Tuned)",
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
    row = _get_or_init_policy(db, project.id)
    row.ai_review_json = None
    db.commit()
    return get_finops_report(db, project_id)
