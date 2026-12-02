from __future__ import annotations

import hmac
import os
from pathlib import Path
from fastapi import Depends, FastAPI, Header, HTTPException
from .models import (
    AnalyticsRequest,
    CsvParseRequest,
    CsvParseResponse,
    DuplicateCheckRequest,
    DuplicateCheckResponse,
    LeadPriorityRequest,
    LeadPriorityResponse,
    LeadScoreRequest,
    LeadScoreResponse,
)
from .lead_processing import find_fuzzy_duplicates, parse_and_validate_csv, score_leads
from .sales_intelligence import (
    compute_lead_priority,
    compute_sales_velocity,
    compute_stage_conversion,
    compute_weighted_forecast,
)


def _read_service_token() -> str:
    file_path = os.environ.get("SERVICE_TOKEN_FILE")
    if file_path and Path(file_path).is_file():
        return Path(file_path).read_text(encoding="utf-8").strip()
    env_tok = os.environ.get("SERVICE_TOKEN", "").strip()
    if env_tok:
        return env_tok
    local_secret = Path(__file__).resolve().parents[2] / "secrets" / "service_token"
    if local_secret.is_file():
        return local_secret.read_text(encoding="utf-8").strip()
    return ""


def verify_service_token(x_service_token: str | None = Header(default=None, alias="X-Service-Token")) -> None:
    expected = _read_service_token()
    if not expected:
        return
    if not x_service_token or not hmac.compare_digest(x_service_token.strip(), expected):
        raise HTTPException(status_code=401, detail="Invalid or missing X-Service-Token")


app = FastAPI(
    title="ClientSphere Intelligence Service",
    version="1.1.0",
    description="Stateless, authz-blind lead normalization, fuzzy deduplication, scoring, and deterministic forecasting.",
)


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok", "service": "intelligence"}


@app.get("/ready")
def ready() -> dict[str, str]:
    return {"status": "ready", "service": "intelligence"}


@app.post("/v1/leads/parse-csv", response_model=CsvParseResponse, dependencies=[Depends(verify_service_token)])
def parse_csv(req: CsvParseRequest) -> CsvParseResponse:
    return parse_and_validate_csv(req)


@app.post("/v1/leads/duplicates", response_model=DuplicateCheckResponse, dependencies=[Depends(verify_service_token)])
def check_duplicates(req: DuplicateCheckRequest) -> DuplicateCheckResponse:
    return find_fuzzy_duplicates(req)


@app.post("/v1/leads/score", response_model=LeadScoreResponse, dependencies=[Depends(verify_service_token)])
def score(req: LeadScoreRequest) -> LeadScoreResponse:
    return score_leads(req)


@app.post("/v1/analytics/stage-conversion", dependencies=[Depends(verify_service_token)])
def stage_conversion(req: AnalyticsRequest) -> dict:
    return compute_stage_conversion(req)


@app.post("/v1/analytics/sales-velocity", dependencies=[Depends(verify_service_token)])
def sales_velocity(req: AnalyticsRequest) -> dict:
    return compute_sales_velocity(req)


@app.post("/v1/analytics/forecast", dependencies=[Depends(verify_service_token)])
def weighted_forecast(req: AnalyticsRequest) -> dict:
    return compute_weighted_forecast(req)


@app.post("/v1/analytics/lead-priority", response_model=LeadPriorityResponse, dependencies=[Depends(verify_service_token)])
def lead_priority(req: LeadPriorityRequest) -> LeadPriorityResponse:
    return compute_lead_priority(req)
