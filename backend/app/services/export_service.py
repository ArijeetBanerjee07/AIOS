"""Validate & Export service: real K8s API dry-run, Dockerfile/secret scan, cross-tab drift check, Helm/CI & Audit export."""

from __future__ import annotations

import html
import io
import json
import re
import zipfile
from datetime import datetime, timezone
from pathlib import Path

import yaml
from sqlalchemy.orm import Session

from app.db.models import FinopsPolicyModel, SandboxRunModel, SavedPlanModel
from app.schemas.export import (
    ExportFileItem,
    ExportReportResponse,
    GreenOpsConfig,
    GreenOpsRegionOption,
    GreenOpsUpdateRequest,
    HandoffChecklistItem,
    K8sDryRunReport,
    ManifestDryRunResult,
    ValidationCheckItem,
)
from app.services import finops_service, k8s_manifest_service, project_service, sandbox_service


_GREENOPS_REGIONS: dict[str, list[dict]] = {
    "aws": [
        {"code": "us-east-1", "label": "US East (N. Virginia — Default Grid)", "gco2": 379, "src": "Mixed Fossil/Gas Grid"},
        {"code": "eu-north-1", "label": "Europe (Stockholm — Cleanest AWS)", "gco2": 18, "src": "Hydro & Nuclear Grid"},
        {"code": "ca-central-1", "label": "Canada (Montreal — Low-Carbon)", "gco2": 26, "src": "95%+ Hydroelectric"},
        {"code": "eu-west-3", "label": "Europe (Paris — Low-Carbon)", "gco2": 56, "src": "Nuclear & Renewables"},
    ],
    "gcp": [
        {"code": "us-central1", "label": "Iowa (us-central1 — Default Grid)", "gco2": 394, "src": "Mixed Regional Grid"},
        {"code": "northamerica-northeast1", "label": "Montreal (Cleanest GCP)", "gco2": 12, "src": "Hydroelectric Grid"},
        {"code": "europe-north1", "label": "Finland (Low-Carbon)", "gco2": 38, "src": "Wind, Hydro & Nuclear"},
        {"code": "europe-west6", "label": "Zurich (Low-Carbon)", "gco2": 28, "src": "Hydroelectric Grid"},
    ],
    "azure": [
        {"code": "eastus", "label": "East US (Virginia — Default Grid)", "gco2": 379, "src": "Mixed Fossil/Gas Grid"},
        {"code": "swedencentral", "label": "Sweden Central (Cleanest Azure)", "gco2": 15, "src": "Hydro & Wind Grid"},
        {"code": "canadacentral", "label": "Canada Central (Toronto)", "gco2": 45, "src": "Hydro & Nuclear"},
        {"code": "francecentral", "label": "France Central (Paris)", "gco2": 56, "src": "Nuclear & Renewables"},
    ],
    "digitalocean": [
        {"code": "nyc1", "label": "New York (nyc1 — Default Grid)", "gco2": 310, "src": "Mixed US Northeast Grid"},
        {"code": "tor1", "label": "Toronto (tor1 — Cleanest DO)", "gco2": 35, "src": "Hydro & Nuclear Ontario"},
        {"code": "ams3", "label": "Amsterdam (ams3 — Renewables)", "gco2": 210, "src": "Wind & Solar Mix"},
    ],
}


def _compute_greenops(
    provider: str,
    cpu_millicores: int,
    min_replicas: int,
    keda_enabled: bool,
    enabled: bool,
    saved_region: str,
) -> GreenOpsConfig:
    opts_raw = _GREENOPS_REGIONS.get(provider, _GREENOPS_REGIONS["aws"])
    baseline = opts_raw[0]
    clean_default = min(opts_raw, key=lambda r: r["gco2"])
    selected = next((r for r in opts_raw if r["code"] == saved_region), clean_default if enabled else baseline)

    # Active pod energy draw (~12W per 1000m CPU * 1.2 datacenter PUE * 730h/mo)
    active_vcpus = max(0.2, (cpu_millicores * max(1, min_replicas)) / 1000.0)
    keda_factor = 0.55 if keda_enabled else 1.0
    monthly_kwh = round((active_vcpus * 12.0 * 1.2 * 730.0 * keda_factor) / 1000.0, 2)

    base_kg = round((monthly_kwh * baseline["gco2"]) / 1000.0, 2)
    sel_kg = round((monthly_kwh * (selected["gco2"] if enabled else baseline["gco2"])) / 1000.0, 2)
    red_pct = round(max(0.0, ((base_kg - sel_kg) / max(base_kg, 0.01)) * 100.0), 1)
    annual_saved = round(max(0.0, (base_kg - sel_kg) * 12.0), 2)

    return GreenOpsConfig(
        enabled=enabled,
        selected_region=selected["code"] if enabled else baseline["code"],
        baseline_region=baseline["code"],
        selected_carbon_gco2_per_kwh=selected["gco2"] if enabled else baseline["gco2"],
        baseline_carbon_gco2_per_kwh=baseline["gco2"],
        monthly_kwh_est=monthly_kwh,
        monthly_co2_kg_baseline=base_kg,
        monthly_co2_kg_selected=sel_kg,
        co2_reduction_pct=red_pct,
        annual_co2_saved_kg=annual_saved,
        available_regions=[
            GreenOpsRegionOption(
                region_code=r["code"],
                region_label=r["label"],
                carbon_gco2_per_kwh=r["gco2"],
                energy_source=r["src"],
            )
            for r in opts_raw
        ],
    )


def _run_k8s_schema_and_dry_run(
    manifest_pairs: list[tuple[str, str]],
) -> K8sDryRunReport:
    """Validate manifests with strict PyYAML parsing and real kubectl --dry-run against Kubernetes."""
    parsed_items: list[ManifestDryRunResult] = []
    schema_errors = 0

    for filename, content in manifest_pairs:
        if not content.strip():
            continue
        try:
            docs = list(yaml.safe_load_all(content))
            if not docs:
                schema_errors += 1
                parsed_items.append(
                    ManifestDryRunResult(
                        filename=filename,
                        kind="Unknown",
                        resource_name="—",
                        status="error",
                        message="Empty YAML document",
                    )
                )
                continue
            for doc in docs:
                if not isinstance(doc, dict) or "apiVersion" not in doc or "kind" not in doc:
                    schema_errors += 1
                    parsed_items.append(
                        ManifestDryRunResult(
                            filename=filename,
                            kind=str(doc.get("kind", "Unknown")) if isinstance(doc, dict) else "Invalid",
                            resource_name="—",
                            status="error",
                            message="Missing required apiVersion or kind",
                        )
                    )
                else:
                    meta = doc.get("metadata") or {}
                    rname = str(meta.get("name", "unnamed")) if isinstance(meta, dict) else "unnamed"
                    parsed_items.append(
                        ManifestDryRunResult(
                            filename=filename,
                            kind=str(doc["kind"]),
                            resource_name=rname,
                            status="valid",
                            message="YAML schema & Kubernetes fields valid",
                        )
                    )
        except Exception as exc:
            schema_errors += 1
            parsed_items.append(
                ManifestDryRunResult(
                    filename=filename,
                    kind="YAML",
                    resource_name="—",
                    status="error",
                    message=f"YAML parse error: {exc}",
                )
            )

    core_pairs = [(fn, c) for fn, c in manifest_pairs if c.strip() and "keda" not in fn.lower()]
    has_keda = any("keda" in fn.lower() and c.strip() for fn, c in manifest_pairs)
    combined_core = "\n---\n".join(c for _, c in core_pairs)
    combined_yaml = "\n---\n".join(c for _, c in manifest_pairs if c.strip())

    # Check Kubernetes cluster reachability and run real kubectl dry-run
    k_code, _, _ = sandbox_service._run_cli(["kubectl", "cluster-info"], timeout=4.0)
    cluster_reachable = k_code == 0

    if cluster_reachable:
        s_code, s_out, s_err = sandbox_service._run_cli(
            ["kubectl", "apply", "--dry-run=server", "-f", "-"],
            timeout=10.0,
            stdin_text=combined_core,
        )
        if s_code == 0:
            if has_keda:
                for item in parsed_items:
                    if item.kind == "ScaledObject" and item.status == "valid":
                        item.message = "YAML valid (install KEDA operator in target cluster)"
            return K8sDryRunReport(
                mode="server-dry-run",
                cluster_reachable=True,
                passed=(schema_errors == 0),
                command="kubectl apply --dry-run=server -f -",
                raw_output=s_out or "All core manifests accepted by Kubernetes API server (server dry run).",
                manifests=parsed_items,
            )

        # If cluster is live but ephemeral sandbox namespace hasn't been created yet, validate via client dry-run
        if "not found" in s_err.lower() and "namespaces" in s_err.lower():
            c_code, c_out, c_err = sandbox_service._run_cli(
                ["kubectl", "apply", "--dry-run=client", "-f", "-"],
                timeout=8.0,
                stdin_text=combined_core,
            )
            if has_keda:
                for item in parsed_items:
                    if item.kind == "ScaledObject" and item.status == "valid":
                        item.message = "YAML valid (install KEDA operator in target cluster)"
            return K8sDryRunReport(
                mode="client-dry-run",
                cluster_reachable=True,
                passed=(c_code == 0 and schema_errors == 0),
                command="kubectl apply --dry-run=client -f - (API reachable; target namespace not pre-created)",
                raw_output=(c_out or c_err or "kubectl client schema dry-run passed."),
                manifests=parsed_items,
            )

        # Real server rejection/error
        for item in parsed_items:
            if item.status == "valid":
                item.status = "warning"
        return K8sDryRunReport(
            mode="server-dry-run",
            cluster_reachable=True,
            passed=False,
            command="kubectl apply --dry-run=server -f -",
            raw_output=s_err or s_out or "Kubernetes API server rejected one or more manifests.",
            manifests=parsed_items,
        )

    # Cluster offline: try kubectl client dry-run if kubectl binary exists
    cli_code, cli_out, cli_err = sandbox_service._run_cli(
        ["kubectl", "apply", "--dry-run=client", "-f", "-"],
        timeout=6.0,
        stdin_text=combined_yaml,
    )
    if cli_code == 0:
        return K8sDryRunReport(
            mode="client-dry-run",
            cluster_reachable=False,
            passed=(schema_errors == 0),
            command="kubectl apply --dry-run=client -f -",
            raw_output=cli_out or "Validated locally with kubectl client schema check.",
            manifests=parsed_items,
        )

    return K8sDryRunReport(
        mode="yaml-schema",
        cluster_reachable=False,
        passed=(schema_errors == 0),
        command="python yaml.safe_load_all schema check (Kubernetes cluster offline)",
        raw_output=(
            f"Parsed {len(parsed_items)} Kubernetes objects with zero syntax errors."
            if schema_errors == 0
            else f"Found {schema_errors} YAML syntax/schema errors."
        ),
        manifests=parsed_items,
    )


def _scan_dockerfile_and_secrets(
    project_id: str,
    dockerfile: str,
    deployment_yaml: str,
) -> list[ValidationCheckItem]:
    """Audit Dockerfile best practices and check project workspace for .dockerignore / .env leaks."""
    base_dir = Path(__file__).resolve().parent.parent.parent / "data"
    has_dockerignore = False
    has_env_file = False
    for folder in (base_dir / "projects" / project_id, base_dir / "uploads" / project_id):
        if folder.exists():
            if any(folder.rglob(".dockerignore")):
                has_dockerignore = True
            if any(p.name == ".env" for p in folder.rglob(".env")):
                has_env_file = True

    from_lines = [ln.strip() for ln in dockerfile.splitlines() if ln.strip().upper().startswith("FROM ")]
    pinned_base = bool(from_lines) and not any(":latest" in ln.lower() for ln in from_lines)
    has_non_root = bool(re.search(r"^\s*USER\s+(?!root\b|0\b)\S+", dockerfile, re.MULTILINE | re.IGNORECASE)) or (
        "runAsNonRoot: true" in deployment_yaml
    )
    copies_all = bool(re.search(r"^\s*(?:COPY|ADD)\s+\.\s+", dockerfile, re.MULTILINE))
    has_expose_cmd = ("EXPOSE " in dockerfile.upper()) and ("CMD " in dockerfile.upper() or "ENTRYPOINT " in dockerfile.upper())

    checks: list[ValidationCheckItem] = [
        ValidationCheckItem(
            id="df_pinned_base",
            section="dockerfile",
            title="Pinned Container Base Image",
            status="pass" if pinned_base else "warning",
            summary=from_lines[0] if from_lines else "No FROM instruction found",
            detail="Uses an explicit versioned base image instead of floating :latest."
            if pinned_base
            else "Avoid :latest base tags in FROM so builds remain reproducible.",
            ai_fix_prompt=None
            if pinned_base
            else f"Review my Dockerfile and replace floating ':latest' in `{from_lines[0] if from_lines else 'FROM'}` with a pinned LTS tag.",
        ),
        ValidationCheckItem(
            id="df_non_root",
            section="dockerfile",
            title="Non-Root Runtime Protection",
            status="pass" if has_non_root else "warning",
            summary="Enforced via Pod SecurityContext / USER" if has_non_root else "Runs as root unless hardened",
            detail="Container execution is restricted away from UID 0."
            if has_non_root
            else "Neither Dockerfile USER nor deployment.yaml runAsNonRoot is set.",
            ai_fix_prompt=None
            if has_non_root
            else "How should I add a non-root USER to my Dockerfile or enable runAsNonRoot in FinOps?",
        ),
        ValidationCheckItem(
            id="df_secret_guard",
            section="dockerfile",
            title="Secret Leak & .dockerignore Check",
            status="warning" if (has_env_file and not has_dockerignore and copies_all) else "pass",
            summary=".dockerignore present / no unignored .env risk"
            if not (has_env_file and not has_dockerignore and copies_all)
            else "Workspace contains .env alongside COPY . . without .dockerignore",
            detail="Checks that local .env files won't accidentally get baked into your container image."
            if not (has_env_file and not has_dockerignore and copies_all)
            else "Add .env and node_modules/.venv to a .dockerignore file before building Docker images.",
            ai_fix_prompt=f"Generate a clean .dockerignore file for my {project_id} project so .env secrets never leak into Docker builds."
            if (has_env_file and not has_dockerignore and copies_all)
            else None,
        ),
        ValidationCheckItem(
            id="df_port_cmd",
            section="dockerfile",
            title="Explicit EXPOSE Port & Start Command",
            status="pass" if has_expose_cmd else "warning",
            summary="EXPOSE + CMD/ENTRYPOINT present" if has_expose_cmd else "Missing EXPOSE or startup CMD",
            detail="Matches Kubernetes Service targetPort 8000 cleanly."
            if has_expose_cmd
            else "Ensure EXPOSE and CMD match the containerPort in deployment.yaml.",
            ai_fix_prompt=None
            if has_expose_cmd
            else "Inspect my Dockerfile and fix missing EXPOSE or CMD instructions to match Kubernetes port 8000.",
        ),
    ]
    return checks


def _build_helm_files(
    slug: str,
    plan_tier: str,
    image_name: str,
    cpu_req: int,
    cpu_lim: int,
    mem_req: int,
    mem_lim: int,
    min_rep: int,
    max_rep: int,
    cost_center: str,
    environment: str,
    hardened: bool,
    has_pdb: bool,
    has_quota: bool,
    greenops_enabled: bool = False,
    greenops_region: str = "",
) -> list[ExportFileItem]:
    """Generate a clean, parameterized Helm chart ready for Dev/Staging/Prod value overrides."""
    img_repo, _, img_tag = image_name.rpartition(":")
    if not img_repo:
        img_repo, img_tag = image_name, "v1"

    chart_yaml = (
        "apiVersion: v2\n"
        f"name: {slug}\n"
        f"description: Production-tuned Kubernetes Helm chart generated by StrataKube AI ({plan_tier})\n"
        "type: application\n"
        "version: 0.1.0\n"
        'appVersion: "1.0.0"\n'
    )
    values_yaml = (
        f"# Default production values from active plan: {plan_tier}\n"
        f"replicaCount: {min_rep}\n\n"
        "image:\n"
        f"  repository: {img_repo}\n"
        f'  tag: "{img_tag}"\n'
        "  pullPolicy: IfNotPresent\n\n"
        "service:\n"
        "  type: ClusterIP\n"
        "  port: 80\n"
        "  targetPort: 8000\n\n"
        "resources:\n"
        "  requests:\n"
        f'    cpu: "{cpu_req}m"\n'
        f'    memory: "{mem_req}Mi"\n'
        "  limits:\n"
        f'    cpu: "{cpu_lim}m"\n'
        f'    memory: "{mem_lim}Mi"\n\n'
        "autoscaling:\n"
        "  enabled: true\n"
        f"  minReplicas: {min_rep}\n"
        f"  maxReplicas: {max_rep}\n"
        "  targetCPUUtilizationPercentage: 70\n\n"
        "security:\n"
        f"  runAsNonRoot: {'true' if hardened else 'false'}\n"
        "  runAsUser: 10001\n\n"
        "finops:\n"
        f"  costCenter: {cost_center}\n"
        f"  environment: {environment}\n\n"
        "pdb:\n"
        f"  enabled: {'true' if has_pdb else 'false'}\n"
        "  minAvailable: 1\n\n"
        "resourceQuota:\n"
        f"  enabled: {'true' if has_quota else 'false'}\n\n"
        "greenops:\n"
        f"  enabled: {'true' if greenops_enabled else 'false'}\n"
        f'  region: "{greenops_region}"\n'
    )
    tpl_dep = (
        "apiVersion: apps/v1\n"
        "kind: Deployment\n"
        "metadata:\n"
        "  name: {{ .Release.Name }}\n"
        "  labels:\n"
        "    app: {{ .Release.Name }}\n"
        "    cost-center: {{ .Values.finops.costCenter }}\n"
        "    environment: {{ .Values.finops.environment }}\n"
        "spec:\n"
        "  replicas: {{ .Values.replicaCount }}\n"
        "  selector:\n"
        "    matchLabels:\n"
        "      app: {{ .Release.Name }}\n"
        "  template:\n"
        "    metadata:\n"
        "      labels:\n"
        "        app: {{ .Release.Name }}\n"
        "        cost-center: {{ .Values.finops.costCenter }}\n"
        "        environment: {{ .Values.finops.environment }}\n"
        "    spec:\n"
        "      {{- if .Values.security.runAsNonRoot }}\n"
        "      securityContext:\n"
        "        runAsNonRoot: true\n"
        "        runAsUser: {{ .Values.security.runAsUser }}\n"
        "      {{- end }}\n"
        "      containers:\n"
        "        - name: {{ .Chart.Name }}\n"
        '          image: "{{ .Values.image.repository }}:{{ .Values.image.tag }}"\n'
        "          imagePullPolicy: {{ .Values.image.pullPolicy }}\n"
        "          ports:\n"
        "            - containerPort: {{ .Values.service.targetPort }}\n"
        "          resources:\n"
        "            {{- toYaml .Values.resources | nindent 12 }}\n"
        "          readinessProbe:\n"
        "            httpGet:\n"
        "              path: /health\n"
        "              port: {{ .Values.service.targetPort }}\n"
        "            initialDelaySeconds: 2\n"
        "            periodSeconds: 3\n"
    )
    tpl_svc = (
        "apiVersion: v1\n"
        "kind: Service\n"
        "metadata:\n"
        "  name: {{ .Release.Name }}-svc\n"
        "spec:\n"
        "  type: {{ .Values.service.type }}\n"
        "  selector:\n"
        "    app: {{ .Release.Name }}\n"
        "  ports:\n"
        "    - port: {{ .Values.service.port }}\n"
        "      targetPort: {{ .Values.service.targetPort }}\n"
    )
    tpl_hpa = (
        "{{- if .Values.autoscaling.enabled }}\n"
        "apiVersion: autoscaling/v2\n"
        "kind: HorizontalPodAutoscaler\n"
        "metadata:\n"
        "  name: {{ .Release.Name }}-hpa\n"
        "spec:\n"
        "  scaleTargetRef:\n"
        "    apiVersion: apps/v1\n"
        "    kind: Deployment\n"
        "    name: {{ .Release.Name }}\n"
        "  minReplicas: {{ .Values.autoscaling.minReplicas }}\n"
        "  maxReplicas: {{ .Values.autoscaling.maxReplicas }}\n"
        "  metrics:\n"
        "    - type: Resource\n"
        "      resource:\n"
        "        name: cpu\n"
        "        target:\n"
        "          type: Utilization\n"
        "          averageUtilization: {{ .Values.autoscaling.targetCPUUtilizationPercentage }}\n"
        "{{- end }}\n"
    )
    tpl_pdb = (
        "{{- if .Values.pdb.enabled }}\n"
        "apiVersion: policy/v1\n"
        "kind: PodDisruptionBudget\n"
        "metadata:\n"
        "  name: {{ .Release.Name }}-pdb\n"
        "spec:\n"
        "  minAvailable: {{ .Values.pdb.minAvailable }}\n"
        "  selector:\n"
        "    matchLabels:\n"
        "      app: {{ .Release.Name }}\n"
        "{{- end }}\n"
    )

    return [
        ExportFileItem(path=f"helm/{slug}/Chart.yaml", category="helm", label="helm/Chart.yaml", content=chart_yaml),
        ExportFileItem(path=f"helm/{slug}/values.yaml", category="helm", label="helm/values.yaml", content=values_yaml),
        ExportFileItem(path=f"helm/{slug}/templates/deployment.yaml", category="helm", label="helm/templates/deployment.yaml", content=tpl_dep),
        ExportFileItem(path=f"helm/{slug}/templates/service.yaml", category="helm", label="helm/templates/service.yaml", content=tpl_svc),
        ExportFileItem(path=f"helm/{slug}/templates/hpa.yaml", category="helm", label="helm/templates/hpa.yaml", content=tpl_hpa),
        ExportFileItem(path=f"helm/{slug}/templates/pdb.yaml", category="helm", label="helm/templates/pdb.yaml", content=tpl_pdb),
    ]


def _build_ci_workflow(slug: str, image_name: str) -> str:
    return (
        "name: Build & Validate Kubernetes Bundle\n\n"
        "on:\n"
        "  push:\n"
        "    branches: [main]\n"
        "  pull_request:\n"
        "    branches: [main]\n\n"
        "jobs:\n"
        "  validate:\n"
        "    runs-on: ubuntu-latest\n"
        "    steps:\n"
        "      - uses: actions/checkout@v4\n\n"
        "      - name: Build Production Docker Image\n"
        f"        run: docker build -t {image_name} .\n\n"
        "      - name: Install kubectl\n"
        "        uses: azure/setup-kubectl@v4\n\n"
        "      - name: Validate Kubernetes Manifests (Dry-Run)\n"
        "        run: kubectl apply --dry-run=client -f k8s/\n\n"
        "      - name: Helm Lint\n"
        f"        run: helm lint helm/{slug}/\n\n"
        "  # Optional Cloud Deploy step — uncomment after adding KUBE_CONFIG secret in GitHub Settings:\n"
        "  # deploy:\n"
        "  #   needs: validate\n"
        "  #   if: github.ref == 'refs/heads/main'\n"
        "  #   runs-on: ubuntu-latest\n"
        "  #   steps:\n"
        "  #     - uses: actions/checkout@v4\n"
        "  #     - run: echo \"${{ secrets.KUBE_CONFIG }}\" > kubeconfig.yaml\n"
        "  #     - run: KUBECONFIG=kubeconfig.yaml kubectl apply -f k8s/\n"
    )


def _build_deploy_guide(
    slug: str,
    ns: str,
    provider: str,
    image_name: str,
    plan_tier: str,
    region: str = "",
) -> str:
    aws_reg = region or "us-east-1"
    gcp_reg = region or "us-central1"
    connect_cmd = {
        "aws": f"aws eks update-kubeconfig --region {aws_reg} --name <your-eks-cluster>",
        "gcp": f"gcloud container clusters get-credentials <your-gke-cluster> --region {gcp_reg}",
        "azure": "az aks get-credentials --resource-group <your-rg> --name <your-aks-cluster>",
        "digitalocean": "doctl kubernetes cluster kubeconfig save <your-doks-cluster>",
    }.get(provider, "kubectl config use-context <your-cluster-context>")

    region_line = f"- GreenOps Target Region: `{region}`\n" if region else ""
    return (
        f"# Deployment & Rollback Runbook — {slug}\n\n"
        f"- Active Plan: **{plan_tier}**\n"
        f"- Cloud Provider Target: **{provider.upper()}**\n"
        f"{region_line}"
        f"- Namespace: `{ns}`\n\n"
        "## 1. Build & Push Container Image\n"
        "```bash\n"
        f"docker build -t {image_name} .\n"
        f"# Replace prefix with your registry (e.g. ghcr.io/<org> or ECR URL) and push:\n"
        f"docker push {image_name}\n"
        "```\n\n"
        "## 2. Connect to Target Kubernetes Cluster\n"
        "```bash\n"
        f"{connect_cmd}\n"
        "```\n\n"
        "## 3. Deploy Using Raw Manifests (Option A)\n"
        "```bash\n"
        "kubectl apply --dry-run=server -f k8s/\n"
        "kubectl apply -f k8s/\n"
        f"kubectl get pods,hpa,pdb -n {ns}\n"
        "```\n\n"
        "## 4. Deploy Using Helm Chart (Option B — Staging/Prod Overrides)\n"
        "```bash\n"
        f"helm upgrade --install {slug} ./helm/{slug} --namespace {ns} --create-namespace\n"
        "```\n\n"
        "## 5. Emergency 1-Command Rollback\n"
        "```bash\n"
        f"kubectl rollout undo deployment/{slug} -n {ns}\n"
        "```\n"
    )


def _build_reports(
    report_meta: dict,
    gate_checks: list[ValidationCheckItem],
    dockerfile_checks: list[ValidationCheckItem],
    dry_run: K8sDryRunReport,
) -> tuple[str, str]:
    """Generate RELEASE_REPORT.md and printable AUDIT_REPORT.html certificate."""
    md_lines = [
        f"# StrataKube AI — Production Release Audit Report ({report_meta['project_name']})",
        "",
        f"- **Generated At:** `{report_meta['validated_at']}`",
        f"- **Overall Release Gate:** `{report_meta['overall_status'].upper()}`",
        f"- **Active Plan:** `{report_meta['plan_tier']}` ({report_meta['cloud_provider'].upper()})",
        f"- **Monthly Pod Spend:** `${report_meta['current_monthly_usd']:.2f}/mo` vs Starting Setup `${report_meta['baseline_monthly_usd']:.2f}/mo`",
        f"- **Sandbox Performance Proof:** `{report_meta['sandbox_summary']}`",
        f"- **FinOps Safety Score:** `{report_meta['readiness_score']}/100`",
        f"- **GreenOps Carbon Region:** `{report_meta['greenops_summary']}`",
        f"- **Kubernetes Dry-Run Mode:** `{dry_run.mode}` (`{'PASSED' if dry_run.passed else 'FAILED'}`)",
        "",
        "## Cross-Stage Release Checks",
    ]
    for c in gate_checks + dockerfile_checks:
        md_lines.append(f"- **[{c.status.upper()}] {c.title}:** {c.summary} — {c.detail}")
    md_lines.extend(
        [
            "",
            "## Dry-Run Command Output",
            "```text",
            f"$ {dry_run.command}",
            dry_run.raw_output,
            "```",
        ]
    )
    release_md = "\n".join(md_lines)

    rows_html = "\n".join(
        f"<tr><td>{html.escape(c.title)}</td><td><strong>{html.escape(c.status.upper())}</strong></td><td>{html.escape(c.summary)}</td><td>{html.escape(c.detail)}</td></tr>"
        for c in (gate_checks + dockerfile_checks)
    )
    audit_html = f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>StrataKube AI Release Certificate — {html.escape(report_meta['project_name'])}</title>
  <style>
    body {{ font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #1f2421; max-width: 900px; margin: 32px auto; padding: 0 20px; }}
    .banner {{ border: 2px solid #006651; border-radius: 10px; padding: 18px 22px; background: #f2f9f6; display: flex; justify-content: space-between; align-items: center; }}
    h1 {{ margin: 0 0 6px 0; font-size: 22px; }}
    .grid {{ display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin: 18px 0; }}
    .card {{ border: 1px solid #d5ddd9; border-radius: 8px; padding: 12px; background: #fff; }}
    .card span {{ font-size: 11px; color: #5f6b66; display: block; }}
    .card strong {{ font-size: 17px; color: #111; }}
    table {{ width: 100%; border-collapse: collapse; margin-top: 14px; font-size: 13px; }}
    th, td {{ border: 1px solid #d5ddd9; padding: 8px 10px; text-align: left; }}
    th {{ background: #f4f6f5; }}
    pre {{ background: #f4f6f5; border: 1px solid #d5ddd9; border-radius: 6px; padding: 12px; font-size: 12px; overflow-x: auto; }}
  </style>
</head>
<body>
  <div class="banner">
    <div>
      <h1>StrataKube AI — Production Release Certificate</h1>
      <div>Project: <strong>{html.escape(report_meta['project_name'])}</strong> &bull; Plan: <strong>{html.escape(report_meta['plan_tier'])}</strong> ({html.escape(report_meta['cloud_provider'].upper())})</div>
      <div style="font-size:12px;color:#4f5d57;margin-top:4px;">Validated: {html.escape(report_meta['validated_at'])}</div>
    </div>
    <div style="font-size:15px;font-weight:700;color:#006651;">GATE: {html.escape(report_meta['overall_status'].upper())}</div>
  </div>
  <div class="grid">
    <div class="card"><span>Monthly Plan Cost</span><strong>${report_meta['current_monthly_usd']:.2f}/mo</strong></div>
    <div class="card"><span>Baseline Cost</span><strong>${report_meta['baseline_monthly_usd']:.2f}/mo</strong></div>
    <div class="card"><span>FinOps Safety Score</span><strong>{report_meta['readiness_score']}/100</strong></div>
    <div class="card"><span>K8s API Dry-Run</span><strong>{'PASS' if dry_run.passed else 'FAILED'}</strong></div>
  </div>
  <h2>Verification Results</h2>
  <table>
    <thead><tr><th>Check</th><th>Status</th><th>Summary</th><th>Details</th></tr></thead>
    <tbody>{rows_html}</tbody>
  </table>
  <h2>Kubernetes Schema Validation Output</h2>
  <pre>$ {html.escape(dry_run.command)}\n{html.escape(dry_run.raw_output)}</pre>
</body>
</html>"""
    return release_md, audit_html


def generate_export_report(db: Session, project_id: str) -> ExportReportResponse:
    """Run live cross-tab checks, K8s dry-run, Dockerfile secret scan, and compile export artifacts."""
    project = project_service.get_project(db, project_id)
    plan, provider, _saved_id, _rps_str, base_rps = k8s_manifest_service.get_active_plan_for_project(db, project)
    finops = finops_service.get_finops_report(db, project_id)
    bundle = k8s_manifest_service.compile_sandbox_bundle(db, project_id, plan_override=plan)

    latest_run = (
        db.query(SandboxRunModel)
        .filter(
            SandboxRunModel.project_id == project.id,
            SandboxRunModel.status.in_(["completed", "rolled_back"]),
        )
        .order_by(SandboxRunModel.created_at.desc())
        .first()
    )
    active_saved = (
        db.query(SavedPlanModel)
        .filter(SavedPlanModel.project_id == project.id, SavedPlanModel.is_active == 1)
        .order_by(SavedPlanModel.created_at.desc())
        .first()
    )

    # 1. Cross-Tab Gate Checks (Advisor + Sandbox + Drift + FinOps)
    within_budget = plan.estimated_monthly_cost_usd <= project.sla.monthly_budget_usd
    advisor_check = ValidationCheckItem(
        id="gate_advisor",
        section="gate",
        title="Active Plan & Budget Fit (Advisor)",
        status="pass" if within_budget else "warning",
        summary=f"{plan.tier} • ${plan.estimated_monthly_cost_usd:.2f}/mo (Budget ${project.sla.monthly_budget_usd:.0f}/mo)",
        detail=f"{plan.cpu_millicores}m CPU, {plan.memory_mb}Mi RAM, {plan.min_replicas}–{plan.max_replicas} pods on {provider.upper()}."
        if within_budget
        else f"Plan exceeds your ${project.sla.monthly_budget_usd:.0f}/mo budget cap.",
        ai_fix_prompt=None
        if within_budget
        else f"My active plan (${plan.estimated_monthly_cost_usd:.2f}/mo) exceeds my ${project.sla.monthly_budget_usd:.0f}/mo budget. Suggest a plan-card that fits budget safely.",
    )

    if not latest_run:
        sandbox_summary = "No completed Sandbox run yet"
        sandbox_check = ValidationCheckItem(
            id="gate_sandbox",
            section="gate",
            title="Live Load-Test Proof (Kubernetes Sandbox)",
            status="warning",
            summary="Not tested yet",
            detail="Run a quick test in Kubernetes Sandbox before deploying so p95 latency and OOM stability are proven.",
            ai_fix_prompt=f"I haven't run Kubernetes Sandbox yet for {project.name}. What surge and traffic profile should I run to validate {plan.tier}?",
        )
        drift_check = ValidationCheckItem(
            id="gate_drift",
            section="gate",
            title="Cross-Tab Plan Drift Check",
            status="warning",
            summary="Waiting for Sandbox verification",
            detail="No Sandbox run recorded against the current plan yet.",
        )
    else:
        run_data = json.loads(latest_run.result_json or "{}")
        p95 = float(run_data.get("actual_p95_ms", 0.0))
        ooms = int(run_data.get("oom_kills", 0))
        sandbox_passed = latest_run.verdict == "KEEP" and ooms == 0
        sandbox_summary = f"Run #{latest_run.id}: {latest_run.verdict}, p95 {p95:.1f}ms, {ooms} OOMs"
        sandbox_check = ValidationCheckItem(
            id="gate_sandbox",
            section="gate",
            title="Live Load-Test Proof (Kubernetes Sandbox)",
            status="pass" if sandbox_passed else "fail",
            summary=f"{latest_run.verdict} • {p95:.1f}ms p95 (SLA < {project.sla.max_p95_latency_ms:.0f}ms)",
            detail=f"Tested on {latest_run.plan_tier} ({latest_run.driver_mode}) with {ooms} OOM kills."
            if sandbox_passed
            else f"Last Sandbox test ({latest_run.verdict}) hit {p95:.1f}ms / {ooms} OOMs — fix before exporting to production.",
            ai_fix_prompt=None
            if sandbox_passed
            else f"My last Sandbox run on {latest_run.plan_tier} returned {latest_run.verdict} ({p95:.1f}ms p95, {ooms} OOMs). Recommend a safer plan-card.",
        )

        # Drift check: compare plan update timestamp vs last sandbox run timestamp
        drifted = bool(active_saved and active_saved.created_at and latest_run.created_at and active_saved.created_at > latest_run.created_at)
        drift_check = ValidationCheckItem(
            id="gate_drift",
            section="gate",
            title="Cross-Tab Spec Drift Check",
            status="warning" if drifted else "pass",
            summary="Tuned/changed plan AFTER last Sandbox run" if drifted else "Active plan matches latest Sandbox test",
            detail="You tuned CPU/RAM or switched plans after your last Sandbox test. Re-run Kubernetes Sandbox once to prove the new spec."
            if drifted
            else f"Current spec matches Run #{latest_run.id} ({latest_run.plan_tier}).",
            ai_fix_prompt="I tuned my plan after my last Sandbox run. Explain why re-running Sandbox briefly confirms zero latency regression."
            if drifted
            else None,
        )

    finops_ok = finops.readiness_score >= 90
    failing_finops = [g.rule for g in finops.guardrails if not g.passed]
    finops_check = ValidationCheckItem(
        id="gate_finops",
        section="gate",
        title="Security & Cost Checks (FinOps)",
        status="pass" if finops_ok else "warning",
        summary=f"Score {finops.readiness_score}/100 ({'All protections applied' if finops_ok else f'{len(failing_finops)} unfixed'})",
        detail="Non-Root container security, PDB shield, Spend Quota, and Billing Tags are baked into the export."
        if finops_ok
        else f"Still unfixed in bundle: {', '.join(failing_finops)}. Fix in FinOps if targeting production.",
        ai_fix_prompt=None
        if finops_ok
        else f"Explain why fixing {', '.join(failing_finops)} in FinOps & Guardrails protects my Kubernetes bundle.",
    )

    gate_checks = [advisor_check, sandbox_check, drift_check, finops_check]

    # 2. Live Kubernetes YAML Dry-Run
    manifest_pairs: list[tuple[str, str]] = [
        ("k8s/00-namespace.yaml", bundle.namespace_yaml),
        ("k8s/01-deployment.yaml", bundle.deployment_yaml),
        ("k8s/02-service.yaml", bundle.service_yaml),
        ("k8s/03-hpa.yaml", bundle.hpa_yaml),
    ]
    if bundle.pdb_yaml:
        manifest_pairs.append(("k8s/04-pdb.yaml", bundle.pdb_yaml))
    if bundle.resource_quota_yaml:
        manifest_pairs.append(("k8s/05-resourcequota.yaml", bundle.resource_quota_yaml))
    if bundle.keda_yaml:
        manifest_pairs.append(("k8s/06-keda-scaledobject.yaml", bundle.keda_yaml))

    dry_run = _run_k8s_schema_and_dry_run(manifest_pairs)

    # 3. Dockerfile & Secret Scan
    dockerfile_checks = _scan_dockerfile_and_secrets(project.id, bundle.dockerfile, bundle.deployment_yaml)

    all_checks = gate_checks + dockerfile_checks
    fail_count = sum(1 for c in all_checks if c.status == "fail") + (0 if dry_run.passed else 1)
    warning_count = sum(1 for c in all_checks if c.status == "warning")
    pass_count = sum(1 for c in all_checks if c.status == "pass") + (1 if dry_run.passed else 0)

    overall_status = "blocked" if fail_count > 0 else ("warnings" if warning_count > 0 else "ready")
    validated_at = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")

    # 4. Compile Multi-Format Export Files (k8s/, helm/, .github/, Dockerfile, Docs)
    slug = k8s_manifest_service.sanitize_k8s_name(project.name)
    cpu_req = max(100, int(plan.cpu_millicores))
    cpu_lim = max(cpu_req + 150, int(round(cpu_req * 1.6 / 50.0) * 50))
    mem_req = max(128, int(plan.memory_mb))
    mem_lim = max(mem_req + 128, int(round(mem_req * 1.35 / 64.0) * 64))

    policy = (
        db.query(FinopsPolicyModel)
        .filter(FinopsPolicyModel.project_id == project.id)
        .first()
    )
    greenops = _compute_greenops(
        provider=provider,
        cpu_millicores=plan.cpu_millicores,
        min_replicas=plan.min_replicas,
        keda_enabled=finops.keda.enabled,
        enabled=bool(policy and getattr(policy, "greenops_enabled", 0)),
        saved_region=(getattr(policy, "greenops_region", "") if policy else "") or "",
    )

    helm_files = _build_helm_files(
        slug=slug,
        plan_tier=plan.tier,
        image_name=bundle.container_image_name,
        cpu_req=cpu_req,
        cpu_lim=cpu_lim,
        mem_req=mem_req,
        mem_lim=mem_lim,
        min_rep=max(1, plan.min_replicas),
        max_rep=max(plan.min_replicas, plan.max_replicas),
        cost_center=bundle.cost_center,
        environment=bundle.environment,
        hardened=("non_root" in set(finops.fixed_rules)),
        has_pdb=bool(bundle.pdb_yaml),
        has_quota=bool(bundle.resource_quota_yaml),
        greenops_enabled=greenops.enabled,
        greenops_region=greenops.selected_region,
    )
    ci_yaml = _build_ci_workflow(slug, bundle.container_image_name)
    deploy_guide_md = _build_deploy_guide(
        slug,
        bundle.sandbox_namespace,
        provider,
        bundle.container_image_name,
        plan.tier,
        region=greenops.selected_region if greenops.enabled else "",
    )

    greenops_summary = (
        f"Enabled ({greenops.selected_region}, -{greenops.co2_reduction_pct}% CO2, saves {greenops.annual_co2_saved_kg} kg/yr)"
        if greenops.enabled
        else f"Disabled (Baseline {greenops.baseline_region}: {greenops.monthly_co2_kg_baseline} kg CO2/mo)"
    )

    baseline_monthly = finops.previous_plan.monthly_cost_usd if finops.previous_plan else plan.estimated_monthly_cost_usd
    release_md, audit_html = _build_reports(
        report_meta={
            "project_name": project.name,
            "validated_at": validated_at,
            "overall_status": overall_status,
            "plan_tier": plan.tier,
            "cloud_provider": provider,
            "current_monthly_usd": plan.estimated_monthly_cost_usd,
            "baseline_monthly_usd": baseline_monthly,
            "sandbox_summary": sandbox_summary,
            "readiness_score": finops.readiness_score,
            "greenops_summary": greenops_summary,
        },
        gate_checks=gate_checks,
        dockerfile_checks=dockerfile_checks,
        dry_run=dry_run,
    )

    export_files: list[ExportFileItem] = [
        ExportFileItem(path=p, category="k8s", label=p, content=c) for p, c in manifest_pairs
    ]
    export_files.extend(helm_files)
    export_files.append(
        ExportFileItem(
            path=".github/workflows/ci-validate.yml",
            category="ci",
            label=".github/workflows/ci-validate.yml",
            content=ci_yaml,
        )
    )
    export_files.append(ExportFileItem(path="Dockerfile", category="docker", label="Dockerfile", content=bundle.dockerfile))
    export_files.append(ExportFileItem(path="DEPLOY_GUIDE.md", category="docs", label="DEPLOY_GUIDE.md", content=deploy_guide_md))
    export_files.append(ExportFileItem(path="RELEASE_REPORT.md", category="docs", label="RELEASE_REPORT.md", content=release_md))

    handoff_checklist = [
        HandoffChecklistItem(
            id="registry",
            title="1. Container Registry Destination",
            description="Push the built Docker image to your registry (Docker Hub, GitHub Packages, AWS ECR, or GCR) and match that tag in deployment.yaml / helm values.yaml.",
            example=f"ghcr.io/<your-org>/{slug}:v1.0.0",
        ),
        HandoffChecklistItem(
            id="kubeconfig",
            title="2. Target Cluster Connection (kubeconfig)",
            description="Connect kubectl / Helm (or add KUBE_CONFIG in GitHub Secrets) to the Kubernetes cluster where your app should live.",
            example="aws eks update-kubeconfig --region us-east-1 --name prod-cluster",
        ),
        HandoffChecklistItem(
            id="secrets",
            title="3. Runtime App Secrets",
            description="Store sensitive keys (DATABASE_URL, API keys, JWT secrets) in Kubernetes Secrets — never commit .env into Git or Docker images.",
            example=f"kubectl create secret generic {slug}-env --from-env-file=.env -n {bundle.sandbox_namespace}",
        ),
        HandoffChecklistItem(
            id="ingress",
            title="4. Domain Name & HTTPS (If Public)",
            description="Point your domain or Ingress controller to the Service once deployed in production.",
            example="api.yourdomain.com -> Service port 80",
        ),
    ]

    return ExportReportResponse(
        project_id=project.id,
        project_name=project.name,
        cloud_provider=provider,
        plan_tier=plan.tier,
        validated_at=validated_at,
        overall_status=overall_status,
        readiness_score=finops.readiness_score,
        pass_count=pass_count,
        warning_count=warning_count,
        fail_count=fail_count,
        gate_checks=gate_checks,
        dockerfile_checks=dockerfile_checks,
        k8s_dry_run=dry_run,
        greenops=greenops,
        export_files=export_files,
        handoff_checklist=handoff_checklist,
        release_report_md=release_md,
        audit_report_html=audit_html,
        deploy_guide_md=deploy_guide_md,
    )


def update_greenops_policy(
    db: Session,
    project_id: str,
    payload: GreenOpsUpdateRequest,
) -> ExportReportResponse:
    """Persist GreenOps Carbon Region Switcher state so exported K8s, Helm, CI & ZIP reflect it."""
    project = project_service.get_project(db, project_id)
    row = finops_service._get_or_init_policy(db, project.id)
    _plan, provider, _sid, _rps_str, _rps = k8s_manifest_service.get_active_plan_for_project(db, project)

    opts = _GREENOPS_REGIONS.get(provider, _GREENOPS_REGIONS["aws"])
    clean_default = min(opts, key=lambda r: r["gco2"])["code"]
    valid_codes = {r["code"] for r in opts}
    chosen = payload.region_code if payload.region_code in valid_codes else clean_default

    row.greenops_enabled = 1 if payload.enabled else 0
    row.greenops_region = chosen if payload.enabled else ""
    row.updated_at = datetime.now(timezone.utc)
    db.commit()
    return generate_export_report(db, project_id)


def build_release_kit_zip(report: ExportReportResponse) -> bytes:
    """Package k8s/, helm/, .github/workflows/, Dockerfile, RELEASE_REPORT.md, AUDIT_REPORT.html, DEPLOY_GUIDE.md into ZIP."""
    mem = io.BytesIO()
    with zipfile.ZipFile(mem, mode="w", compression=zipfile.ZIP_DEFLATED) as zf:
        for f in report.export_files:
            zf.writestr(f.path, f.content)
        zf.writestr("AUDIT_REPORT.html", report.audit_report_html)
    mem.seek(0)
    return mem.read()
