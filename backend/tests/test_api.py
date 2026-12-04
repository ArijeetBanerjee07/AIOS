"""Integration tests for AIOS Step 1 backend endpoints."""

import time
from fastapi.testclient import TestClient

from app.main import app

client = TestClient(app)


def test_health_check() -> None:
    resp = client.get("/api/v1/health")
    assert resp.status_code == 200
    assert resp.json()["status"] == "ok"


def test_project_create_and_list() -> None:
    create_resp = client.post(
        "/api/v1/projects",
        json={"name": "orders-api", "docker_image": "orders:v1"},
    )
    assert create_resp.status_code == 201
    project_id = create_resp.json()["id"]

    list_resp = client.get("/api/v1/projects")
    assert list_resp.status_code == 200
    assert any(p["id"] == project_id for p in list_resp.json())


def test_advisor_analyze_and_what_if() -> None:
    analyze_resp = client.post(
        "/api/v1/advisor/analyze",
        json={"service_name": "orders-api"},
    )
    assert analyze_resp.status_code == 200
    data = analyze_resp.json()
    assert len(data["plans"]) == 3
    assert [p["tier"] for p in data["plans"]] == ["Economy", "Balanced", "Performance"]

    what_if_resp = client.post(
        "/api/v1/advisor/what-if",
        json={"service_name": "orders-api", "traffic_multiplier": 3.0},
    )
    assert what_if_resp.status_code == 200
    assert "3.0x traffic multiplier" in what_if_resp.json()["findings"][0]


def test_rag_ingest_and_query() -> None:
    ingest_resp = client.post(
        "/api/v1/rag/ingest",
        json={
            "doc_id": "test-policy",
            "title": "Autopilot Guardrails",
            "content": "Maximum replica cap is 20 pods. Rollback triggers if P95 latency exceeds 300ms.",
            "source_type": "policy",
        },
    )
    assert ingest_resp.status_code == 200
    assert ingest_resp.json()["chunks_indexed"] >= 1

    query_resp = client.post(
        "/api/v1/rag/query",
        json={"question": "What triggers a rollback and what is the max replica cap?"},
    )
    assert query_resp.status_code == 200
    body = query_resp.json()
    assert body["mode"] in ("llm", "local-extractive")
    assert len(body["sources"]) >= 1
    assert "300" in body["answer"]
    assert "20" in body["answer"]

    stats_resp = client.get("/api/v1/rag/stats")
    assert stats_resp.status_code == 200
    assert stats_resp.json()["total_documents"] >= 2


def test_project_file_upload() -> None:
    # Create project
    create_resp = client.post(
        "/api/v1/projects",
        json={"name": "upload-test-service", "namespace": "testing"},
    )
    assert create_resp.status_code == 201
    proj_id = create_resp.json()["id"]

    # Upload document
    fake_doc_content = b"apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: upload-test\n"
    upload_resp = client.post(
        f"/api/v1/projects/{proj_id}/upload",
        files={"file": ("deployment.yaml", fake_doc_content, "application/x-yaml")},
        data={"is_source_archive": "false"},
    )
    assert upload_resp.status_code == 200
    proj_data = upload_resp.json()
    assert len(proj_data["documents"]) >= 1
    assert proj_data["documents"][0]["filename"] == "deployment.yaml"


def test_stored_project_advisor_whatif_and_metrics_upload() -> None:
    create_resp = client.post(
        "/api/v1/projects",
        json={"name": "advisor-test-svc", "monthly_budget_usd": 120.0},
    )
    assert create_resp.status_code == 201
    proj_id = create_resp.json()["id"]

    analyze_resp = client.get(f"/api/v1/advisor/projects/{proj_id}/analyze")
    assert analyze_resp.status_code == 200
    body = analyze_resp.json()
    assert len(body["plans"]) == 3
    assert len(body["forecast_series"]) == 5

    what_if_resp = client.post(
        f"/api/v1/advisor/projects/{proj_id}/what-if",
        json={
            "traffic_multiplier": 2.0,
            "base_rps_override": 150.0,
            "budget_override_usd": 40.0,
            "cloud_provider": "digitalocean",
            "use_spot": True,
        },
    )
    assert what_if_resp.status_code == 200
    what_if_data = what_if_resp.json()
    assert what_if_data["cloud_provider"] == "digitalocean"
    # DigitalOcean does not offer Spot pricing on standard CPU Droplets
    assert what_if_data["spot_supported"] is False
    assert what_if_data["use_spot"] is False
    assert what_if_data["pricing_source"]
    assert "DigitalOcean" in (what_if_data.get("provider_note") or "")

    aws_cp_resp = client.post(
        f"/api/v1/advisor/projects/{proj_id}/what-if",
        json={
            "traffic_multiplier": 1.0,
            "base_rps_override": 100.0,
            "budget_override_usd": 120.0,
            "cloud_provider": "aws",
            "use_spot": True,
            "include_control_plane": True,
        },
    )
    assert aws_cp_resp.status_code == 200
    aws_cp_data = aws_cp_resp.json()
    assert aws_cp_data["include_control_plane"] is True
    assert aws_cp_data["control_plane_cost_usd"] == 73.0
    assert aws_cp_data["plans"][0]["estimated_monthly_cost_usd"] >= 73.0

    save_resp = client.post(
        f"/api/v1/advisor/projects/{proj_id}/saved-plans",
        json={
            "cloud_provider": "digitalocean",
            "source": "copilot_import",
            "base_rps": 150.0,
            "budget_cap_usd": 40.0,
            "plan": what_if_data["plans"][1],
        },
    )
    assert save_resp.status_code == 201
    saved = save_resp.json()
    assert saved["cloud_provider"] == "digitalocean"
    assert saved["source"] == "copilot_import"
    assert saved["is_active"] is True

    list_saved_resp = client.get(f"/api/v1/advisor/projects/{proj_id}/saved-plans")
    assert list_saved_resp.status_code == 200
    saved_list = list_saved_resp.json()
    assert len(saved_list) >= 1
    assert saved_list[0]["id"] == saved["id"]
    wi_data = what_if_resp.json()
    assert "2.0x traffic multiplier" in wi_data["findings"][0]
    assert wi_data["base_rps"] == 150.0
    assert wi_data["predicted_peak_rps"] == 300.0
    assert wi_data["plans"][0]["estimated_monthly_cost_usd"] <= 40.0

    csv_bytes = (
        b"timestamp,cpu_pct,memory_pct,rps,latency_ms\n"
        b"00:00,25,40,100,90\n"
        b"06:00,45,52,260,120\n"
        b"12:00,68,61,420,145\n"
        b"18:00,52,55,310,115\n"
    )
    metrics_resp = client.post(
        f"/api/v1/advisor/projects/{proj_id}/upload-metrics",
        files={"file": ("metrics-24h.csv", csv_bytes, "text/csv")},
    )
    assert metrics_resp.status_code == 200
    m_data = metrics_resp.json()
    assert m_data["rows_parsed"] == 4
    assert m_data["analysis"]["metrics_source"] == "uploaded-metrics"
    assert m_data["analysis"]["forecast_confidence"] == 94.0

    # Test Kubernetes Sandbox preflight, YAML + Auto-Dockerfile bundle, ZIP download, and run execution
    pre_resp = client.get(f"/api/v1/sandbox/projects/{proj_id}/preflight")
    assert pre_resp.status_code == 200
    assert "docker_running" in pre_resp.json()
    assert "k8s_ready" in pre_resp.json()

    bundle_resp = client.get(f"/api/v1/sandbox/projects/{proj_id}/bundle")
    assert bundle_resp.status_code == 200
    bundle = bundle_resp.json()
    assert "kind: Deployment" in bundle["deployment_yaml"]
    assert "kind: HorizontalPodAutoscaler" in bundle["hpa_yaml"]
    assert bundle["dockerfile_source"] == "synthesized"

    zip_resp = client.get(f"/api/v1/sandbox/projects/{proj_id}/bundle.zip")
    assert zip_resp.status_code == 200
    assert zip_resp.headers["content-type"] == "application/zip"

    run_resp = client.post(
        f"/api/v1/sandbox/projects/{proj_id}/runs",
        json={
            "driver_mode": "simulator",
            "container_source": "workload_twin",
            "traffic_profile": "ramp",
            "surge_multiplier": 1.5,
            "duration_seconds": 6,
            "compare_baseline": True,
            "fast_mode": True,
        },
    )
    assert run_resp.status_code == 201
    run_id = run_resp.json()["id"]

    final_run = None
    for _ in range(25):
        poll = client.get(f"/api/v1/sandbox/runs/{run_id}")
        assert poll.status_code == 200
        final_run = poll.json()
        if final_run["status"] in ("completed", "rolled_back", "failed", "aborted"):
            break
        time.sleep(0.15)
    assert final_run is not None
    assert final_run["verdict"] in ("KEEP", "ROLLBACK")
    assert len(final_run["live_pods"]) >= 1
    assert final_run["ab_comparison"] is not None

    history_resp = client.get(f"/api/v1/sandbox/projects/{proj_id}/runs")
    assert history_resp.status_code == 200
    assert len(history_resp.json()) >= 1

    cleanup_resp = client.post(f"/api/v1/sandbox/projects/{proj_id}/cleanup")
    assert cleanup_resp.status_code == 200
    assert cleanup_resp.json()["status"] == "cleaned"

    # Test FinOps & Production Guardrails (VM bin-packing, Sandbox rightsizing, 1-click hardening)
    finops_resp = client.get(f"/api/v1/finops/projects/{proj_id}/report")
    assert finops_resp.status_code == 200
    f_data = finops_resp.json()
    assert f_data["rightsizing"]["has_sandbox_telemetry"] is True
    assert len(f_data["node_options"]) >= 1
    assert f_data["unit_economics"]["monthly_requests_millions"] > 0

    harden_resp = client.post(
        f"/api/v1/finops/projects/{proj_id}/harden",
        json={"hardened": True, "keda_enabled": True, "cost_center": "eng-core", "environment": "production"},
    )
    assert harden_resp.status_code == 200
    h_data = harden_resp.json()
    assert h_data["hardened"] is True
    assert h_data["keda"]["enabled"] is True
    assert h_data["readiness_score"] >= 85
    assert h_data["ai_review"] is not None

    # Verify hardened manifests actually flow into the Sandbox Bundle and ZIP download
    hardened_bundle_resp = client.get(f"/api/v1/sandbox/projects/{proj_id}/bundle")
    assert hardened_bundle_resp.status_code == 200
    h_bundle = hardened_bundle_resp.json()
    assert h_bundle["hardened"] is True
    assert "runAsNonRoot: true" in h_bundle["deployment_yaml"]
    assert "cost-center: eng-core" in h_bundle["deployment_yaml"]
    assert "kind: PodDisruptionBudget" in h_bundle["pdb_yaml"]
    assert "kind: ResourceQuota" in h_bundle["resource_quota_yaml"]

    hardened_zip_resp = client.get(f"/api/v1/sandbox/projects/{proj_id}/bundle.zip")
    assert hardened_zip_resp.status_code == 200
    import io, zipfile
    with zipfile.ZipFile(io.BytesIO(hardened_zip_resp.content)) as zf:
        names = set(zf.namelist())
        assert "k8s/04-pdb.yaml" in names
        assert "k8s/05-resourcequota.yaml" in names
        assert "k8s/06-keda-scaledobject.yaml" in names

    ai_rev_resp = client.post(
        f"/api/v1/finops/projects/{proj_id}/ai-review",
        json={"auto_fix": False, "cost_center": "eng-core", "environment": "production"},
    )
    assert ai_rev_resp.status_code == 200
    assert ai_rev_resp.json()["ai_review"]["verdict_badge"]

    # Verify individual rule revert & AI fix-check works cleanly
    revert_nonroot = client.post(
        f"/api/v1/finops/projects/{proj_id}/fix-check",
        json={"rule_id": "non_root", "enable": False, "cost_center": "eng-core", "environment": "production"},
    )
    assert revert_nonroot.status_code == 200
    assert "non_root" not in revert_nonroot.json()["fixed_rules"]
    assert "runAsNonRoot: true" not in revert_nonroot.json()["deployment_yaml"]
    assert "pdb" in revert_nonroot.json()["fixed_rules"]

    refix_nonroot = client.post(
        f"/api/v1/finops/projects/{proj_id}/fix-check",
        json={"rule_id": "non_root", "enable": True, "cost_center": "eng-core", "environment": "production"},
    )
    assert refix_nonroot.status_code == 200
    assert "non_root" in refix_nonroot.json()["fixed_rules"]
    assert "runAsNonRoot: true" in refix_nonroot.json()["deployment_yaml"]

    apply_rs_resp = client.post(f"/api/v1/finops/projects/{proj_id}/apply-rightsizing")
    assert apply_rs_resp.status_code == 200
    assert "Tuned" in apply_rs_resp.json()["plan_tier"]

    # Test Tab 4: Validate & Export (cross-tab drift check, K8s dry-run, Dockerfile scan, Helm/CI/Audit ZIP)
    export_val_resp = client.post(f"/api/v1/export/projects/{proj_id}/validate")
    assert export_val_resp.status_code == 200
    exp = export_val_resp.json()
    assert exp["k8s_dry_run"]["passed"] is True
    assert len(exp["gate_checks"]) == 4
    assert len(exp["dockerfile_checks"]) == 4
    assert any(c["id"] == "gate_drift" and c["status"] == "warning" for c in exp["gate_checks"])
    assert any(f["category"] == "helm" for f in exp["export_files"])
    assert any(f["category"] == "ci" for f in exp["export_files"])

    export_html_resp = client.get(f"/api/v1/export/projects/{proj_id}/audit-report.html")
    assert export_html_resp.status_code == 200
    assert "StrataKube AI — Production Release Certificate" in export_html_resp.text

    export_zip_resp = client.get(f"/api/v1/export/projects/{proj_id}/bundle.zip")
    assert export_zip_resp.status_code == 200
    with zipfile.ZipFile(io.BytesIO(export_zip_resp.content)) as zf:
        znames = set(zf.namelist())
        assert "k8s/01-deployment.yaml" in znames
        assert ".github/workflows/ci-validate.yml" in znames
        assert "AUDIT_REPORT.html" in znames
        assert "RELEASE_REPORT.md" in znames
        assert "DEPLOY_GUIDE.md" in znames
        assert any(n.endswith("/Chart.yaml") for n in znames)
        assert any(n.endswith("/values.yaml") for n in znames)

    # Test GreenOps Carbon & Region Switcher propagating into real K8s/Helm/ZIP
    green_resp = client.post(
        f"/api/v1/export/projects/{proj_id}/greenops",
        json={"enabled": True, "region_code": ""},
    )
    assert green_resp.status_code == 200
    g_data = green_resp.json()
    assert g_data["greenops"]["enabled"] is True
    assert g_data["greenops"]["co2_reduction_pct"] > 50.0
    chosen_region = g_data["greenops"]["selected_region"]
    green_dep = next(f for f in g_data["export_files"] if f["path"] == "k8s/01-deployment.yaml")
    assert f"topology.kubernetes.io/region: {chosen_region}" in green_dep["content"]
    green_zip_resp = client.get(f"/api/v1/export/projects/{proj_id}/bundle.zip")
    assert green_zip_resp.status_code == 200
    with zipfile.ZipFile(io.BytesIO(green_zip_resp.content)) as gzf:
        assert chosen_region in gzf.read("k8s/01-deployment.yaml").decode("utf-8")

    # Test Auto-Generated System Architecture & Flow Studio graph
    arch_resp = client.get(f"/api/v1/architecture/projects/{proj_id}/graph")
    assert arch_resp.status_code == 200
    arch = arch_resp.json()
    assert len(arch["nodes"]) >= 4
    assert len(arch["edges"]) >= 3
    assert "flowchart LR" in arch["mermaid_diagram"]
    assert arch["greenops_region"] == chosen_region

    del_resp = client.delete(f"/api/v1/projects/{proj_id}")
    assert del_resp.status_code == 200
    assert del_resp.json()["status"] == "deleted"

