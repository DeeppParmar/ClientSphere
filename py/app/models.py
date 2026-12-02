from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Any, Literal
from pydantic import BaseModel, ConfigDict, Field


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="ignore")


class CsvParseRequest(StrictModel):
    csv_text: str
    column_mapping: dict[str, str] = Field(default_factory=dict)
    default_region: str = "US"


class NormalizedLeadRow(StrictModel):
    row_no: int
    first_name: str
    last_name: str
    email: str | None = None
    normalized_email: str | None = None
    phone: str | None = None
    normalized_phone: str | None = None
    company_name: str | None = None
    normalized_domain: str | None = None
    job_title: str | None = None
    source: str = "csv_import"
    raw_data: dict[str, Any]


class RowValidationError(StrictModel):
    row_no: int
    field: str
    code: str = "VALIDATION_ERROR"
    message: str
    raw_data: dict[str, Any] = Field(default_factory=dict)


class CsvParseResponse(StrictModel):
    input_hash: str
    total_rows: int
    valid_count: int
    error_count: int
    valid_rows: list[NormalizedLeadRow]
    errors: list[RowValidationError]
    assumptions: list[str]


class LeadRecordInput(StrictModel):
    id: str
    first_name: str = ""
    last_name: str = ""
    email: str | None = None
    phone: str | None = None
    company_name: str | None = None
    job_title: str | None = None
    source: str | None = None
    created_at: str | None = None
    has_consent: bool = True


class DuplicateCheckRequest(StrictModel):
    candidates: list[LeadRecordInput]
    existing: list[LeadRecordInput]
    threshold: float = Field(default=82.0, ge=50.0, le=100.0)
    high_threshold: float = Field(default=92.0, ge=60.0, le=100.0)


class DuplicateMatch(StrictModel):
    candidate_id: str
    existing_id: str
    score: float
    band: Literal["HIGH_CONFIDENCE", "POSSIBLE_MATCH"] = "POSSIBLE_MATCH"
    match_reasons: list[str]


class DuplicateCheckResponse(StrictModel):
    input_hash: str
    matches: list[DuplicateMatch]
    blocks_evaluated: int
    assumptions: list[str]


class ScoringWeights(StrictModel):
    work_email: int = 25
    valid_phone: int = 15
    executive_title: int = 30
    manager_title: int = 15
    company_present: int = 15
    referral_or_inbound: int = 15


class ScoreFactor(StrictModel):
    factor: str
    points: int
    detail: str


class LeadScoreRequest(StrictModel):
    leads: list[LeadRecordInput]
    weights: ScoringWeights = Field(default_factory=ScoringWeights)


class LeadScoreResult(StrictModel):
    id: str
    score: int
    factors: list[ScoreFactor]


class LeadScoreResponse(StrictModel):
    input_hash: str
    results: list[LeadScoreResult]
    assumptions: list[str]


class StageInput(StrictModel):
    id: str
    name: str
    position: int
    probability: int
    is_closed_won: bool = False
    is_closed_lost: bool = False


class OpportunityInput(StrictModel):
    id: str
    stage_id: str
    amount: Decimal
    close_date: date | None = None
    created_at: date
    closed_at: date | None = None
    is_archived: bool = False


class StageTransitionInput(StrictModel):
    opportunity_id: str
    from_stage_id: str | None = None
    to_stage_id: str
    changed_at: date


class AnalyticsRequest(StrictModel):
    as_of: date
    stages: list[StageInput]
    opportunities: list[OpportunityInput]
    stage_history: list[StageTransitionInput] = Field(default_factory=list)
    period_granularity: Literal["month", "quarter"] = "month"
    best_case_min_prob: int = Field(default=20, ge=0, le=100)
    worst_case_min_prob: int = Field(default=70, ge=0, le=100)


class LeadPriorityRequest(StrictModel):
    as_of: date
    leads: list[LeadRecordInput]
    weights: ScoringWeights = Field(default_factory=ScoringWeights)


class PriorityLeadItem(StrictModel):
    id: str
    priority_score: int
    base_score: int
    recency_bonus: int
    factors: list[ScoreFactor]


class LeadPriorityResponse(StrictModel):
    input_hash: str
    as_of: date
    ranked: list[PriorityLeadItem]
    assumptions: list[str]
