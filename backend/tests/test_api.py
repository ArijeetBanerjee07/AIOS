"""Integration tests for AIOS Step 1 backend endpoints."""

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
    assert body["mode"] == "local-extractive"
    assert len(body["sources"]) >= 1
    assert "300ms" in body["answer"]

    stats_resp = client.get("/api/v1/rag/stats")
    assert stats_resp.status_code == 200
    assert stats_resp.json()["total_documents"] >= 2
