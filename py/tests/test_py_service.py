import json
from decimal import Decimal
from pathlib import Path
from fastapi.testclient import TestClient
from app.main import app, _read_service_token

_tok = _read_service_token()
client = TestClient(app, headers={"X-Service-Token": _tok} if _tok else {})


def test_health_and_ready():
    h = client.get("/health").json()
    assert h["status"] == "ok"
    assert h["service"] == "intelligence"
    assert client.get("/ready").json()["status"] == "ready"


def test_service_token_enforced_when_configured(monkeypatch):
    monkeypatch.setenv("SERVICE_TOKEN", "secret-token-123")
    anon = TestClient(app)
    unauth = anon.post("/v1/leads/score", json={"leads": []})
    assert unauth.status_code == 401
    bad = anon.post("/v1/leads/score", json={"leads": []}, headers={"X-Service-Token": "wrong"})
    assert bad.status_code == 401
    ok = anon.post("/v1/leads/score", json={"leads": []}, headers={"X-Service-Token": "secret-token-123"})
    assert ok.status_code == 200
    monkeypatch.delenv("SERVICE_TOKEN", raising=False)


def test_csv_parse_valid_invalid_and_in_file_duplicates():
    csv_text = (
        "first_name,last_name,email,phone,company_name,job_title\n"
        "Clara,Vance, CLARA.VANCE@ACME.COM ,(415) 555-2671,Acme Cloud,VP Sales\n"
        "Clara,Twin,clara.vance@acme.com,(415) 555-2679,Acme Cloud,Director\n"
        "Bad,,not-an-email,123,Broken Inc,Analyst\n"
        "NoContact,Person,,,NoContact LLC,Manager\n"
    )
    res = client.post("/v1/leads/parse-csv", json={"csv_text": csv_text, "default_region": "US"})
    assert res.status_code == 200
    body = res.json()
    assert len(body["input_hash"]) == 64
    assert body["total_rows"] == 4
    assert body["valid_count"] == 1
    codes = [e["code"] for e in body["errors"]]
    assert "DUPLICATE_IN_FILE" in codes
    assert "MISSING_REQUIRED" in codes
    assert "INVALID_EMAIL" in codes
    assert "INVALID_PHONE" in codes
    assert "NO_CONTACT_METHOD" in codes
    row = body["valid_rows"][0]
    assert row["normalized_email"] == "clara.vance@acme.com"
    assert row["normalized_phone"] == "+14155552671"
    assert row["normalized_domain"] == "acme.com"


def test_csv_missing_header_boundary():
    res = client.post("/v1/leads/parse-csv", json={"csv_text": "", "default_region": "US"})
    assert res.status_code == 200
    assert res.json()["error_count"] == 1
    assert res.json()["errors"][0]["code"] == "MISSING_HEADER"


def test_fuzzy_duplicates_with_two_thresholds():
    res = client.post(
        "/v1/leads/duplicates",
        json={
            "threshold": 80,
            "high_threshold": 92,
            "candidates": [
                {
                    "id": "c1",
                    "first_name": "Henrik",
                    "last_name": "Lindqvist",
                    "email": "h.lindqvist@veridian.io",
                    "company_name": "Veridian BioLabs",
                },
                {
                    "id": "c2",
                    "first_name": "Zoe",
                    "last_name": "Mercer",
                    "email": "zoe@kestrel.example.com",
                    "company_name": "Kestrel Systems",
                },
            ],
            "existing": [
                {
                    "id": "e1",
                    "first_name": "Henrik",
                    "last_name": "Lindqvist",
                    "email": "henrik@veridian.io",
                    "company_name": "Veridian BioLabs Inc",
                },
                {
                    "id": "e2",
                    "first_name": "Other",
                    "last_name": "Person",
                    "email": "other@unrelated.com",
                    "company_name": "Unrelated Corp",
                },
            ],
        },
    )
    assert res.status_code == 200
    body = res.json()
    assert len(body["input_hash"]) == 64
    matches = body["matches"]
    assert len(matches) == 1
    assert matches[0]["candidate_id"] == "c1"
    assert matches[0]["existing_id"] == "e1"
    assert matches[0]["band"] in ("HIGH_CONFIDENCE", "POSSIBLE_MATCH")


def test_lead_scoring_explainable_factors():
    res = client.post(
        "/v1/leads/score",
        json={
            "leads": [
                {
                    "id": "l1",
                    "first_name": "Priya",
                    "last_name": "Nair",
                    "email": "priya@northstar.io",
                    "phone": "+14155552671",
                    "company_name": "Northstar",
                    "job_title": "VP of Operations",
                    "source": "partner_referral",
                }
            ]
        },
    )
    assert res.status_code == 200
    item = res.json()["results"][0]
    assert item["score"] == 100
    factors = {f["factor"] for f in item["factors"]}
    assert {"work_email", "valid_phone", "executive_title", "company_present", "high_intent_source"} <= factors


def test_golden_fixtures_determinism_and_insufficient_data():
    fixture_path = Path(__file__).parent / "golden_fixtures.json"
    golden = json.loads(fixture_path.read_text(encoding="utf-8"))
    req = golden["request"]

    f1 = client.post("/v1/analytics/forecast", json=req).json()
    f2 = client.post("/v1/analytics/forecast", json=req).json()
    assert f1 == f2
    assert f1["input_hash"] == f2["input_hash"]
    assert f1["included_opportunities"] == golden["expected_forecast"]["included_opportunities"]
    assert f1["total_weighted"] == golden["expected_forecast"]["total_weighted"]
    assert f1["total_best_case"] == golden["expected_forecast"]["total_best_case"]
    assert f1["total_worst_case"] == golden["expected_forecast"]["total_worst_case"]
    assert f1["by_month"][0]["period"] == golden["expected_forecast"]["period_key"]

    vel = client.post("/v1/analytics/sales-velocity", json=req).json()
    for k, v in golden["expected_velocity"].items():
        assert vel[k] == v

    conv = client.post("/v1/analytics/stage-conversion", json=req).json()
    assert len(conv["funnel"]) == 4
    assert conv["funnel"][0]["count"] == 3

    # Insufficient closed-won deals returns status='insufficient_data' without div-by-zero
    no_won_req = {
        **req,
        "opportunities": [o for o in req["opportunities"] if o["stage_id"] != "s4"],
    }
    vel_empty = client.post("/v1/analytics/sales-velocity", json=no_won_req).json()
    assert vel_empty["status"] == "insufficient_data"
    assert vel_empty["daily_sales_velocity"] is None


def test_lead_priority_deterministic_and_invalid_input_422():
    res = client.post(
        "/v1/analytics/lead-priority",
        json={
            "as_of": "2026-12-01",
            "leads": [
                {"id": "a", "first_name": "A", "last_name": "B", "email": "a@corp.com", "created_at": "2026-11-30", "has_consent": True},
                {"id": "b", "first_name": "C", "last_name": "D", "email": "b@corp.com", "created_at": "2026-10-01", "has_consent": False},
            ],
        },
    )
    assert res.status_code == 200
    ranked = res.json()["ranked"]
    assert ranked[0]["id"] == "a"
    assert ranked[0]["priority_score"] > ranked[1]["priority_score"]

    bad = client.post("/v1/analytics/forecast", json={"as_of": "not-a-date"})
    assert bad.status_code == 422
