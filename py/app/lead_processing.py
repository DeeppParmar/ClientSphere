from __future__ import annotations

import csv
import hashlib
import io
import re
from collections import defaultdict
import phonenumbers
from rapidfuzz import fuzz

from .models import (
    CsvParseRequest,
    CsvParseResponse,
    DuplicateCheckRequest,
    DuplicateCheckResponse,
    DuplicateMatch,
    LeadRecordInput,
    LeadScoreRequest,
    LeadScoreResponse,
    LeadScoreResult,
    NormalizedLeadRow,
    RowValidationError,
    ScoreFactor,
    ScoringWeights,
)

EMAIL_RE = re.compile(r"^[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}$")
FREE_DOMAINS = {"gmail.com", "yahoo.com", "hotmail.com", "outlook.com", "icloud.com"}


def compute_input_hash(payload_json: str) -> str:
    return hashlib.sha256(payload_json.encode("utf-8")).hexdigest()


def normalize_email(email: str | None) -> str | None:
    if not email:
        return None
    cleaned = email.strip().lower()
    return cleaned if EMAIL_RE.match(cleaned) else None


def normalize_phone(phone: str | None, default_region: str = "US") -> str | None:
    if not phone or not phone.strip():
        return None
    raw = phone.strip()
    try:
        parsed = phonenumbers.parse(raw, default_region)
        if phonenumbers.is_valid_number(parsed):
            return phonenumbers.format_number(parsed, phonenumbers.PhoneNumberFormat.E164)
    except phonenumbers.NumberParseException:
        return None
    return None


def normalize_domain(domain_or_company: str | None) -> str | None:
    if not domain_or_company:
        return None
    text = domain_or_company.strip().lower()
    text = re.sub(r"^https?://", "", text).split("/")[0]
    if text.startswith("www."):
        text = text[4:]
    if "." in text and " " not in text:
        return text
    return None


def parse_and_validate_csv(req: CsvParseRequest) -> CsvParseResponse:
    input_hash = compute_input_hash(req.model_dump_json())
    reader = csv.DictReader(io.StringIO(req.csv_text))
    if not reader.fieldnames:
        return CsvParseResponse(
            input_hash=input_hash,
            total_rows=0,
            valid_count=0,
            error_count=1,
            valid_rows=[],
            errors=[
                RowValidationError(
                    row_no=1,
                    field="header",
                    code="MISSING_HEADER",
                    message="CSV header row is missing",
                )
            ],
            assumptions=["UTF-8 CSV with header row required."],
        )

    mapping = req.column_mapping
    valid_rows: list[NormalizedLeadRow] = []
    errors: list[RowValidationError] = []
    seen_emails: dict[str, int] = {}
    seen_phones: dict[str, int] = {}
    total_rows = 0

    def pick(raw: dict[str, str], target: str) -> str:
        src_col = mapping.get(target, target)
        val = raw.get(src_col)
        if val is None and src_col != target:
            val = raw.get(target)
        return (val or "").strip()

    for idx, raw in enumerate(reader, start=1):
        total_rows += 1
        first_name = pick(raw, "first_name")
        last_name = pick(raw, "last_name")
        email_raw = pick(raw, "email")
        phone_raw = pick(raw, "phone")
        company_name = pick(raw, "company_name") or None
        domain_raw = pick(raw, "domain")
        job_title = pick(raw, "job_title") or None
        source = pick(raw, "source") or "csv_import"

        row_errors: list[RowValidationError] = []
        if not first_name:
            row_errors.append(
                RowValidationError(
                    row_no=idx,
                    field="first_name",
                    code="MISSING_REQUIRED",
                    message="first_name is required",
                    raw_data=raw,
                )
            )
        if not last_name:
            row_errors.append(
                RowValidationError(
                    row_no=idx,
                    field="last_name",
                    code="MISSING_REQUIRED",
                    message="last_name is required",
                    raw_data=raw,
                )
            )

        norm_email = normalize_email(email_raw) if email_raw else None
        if email_raw and not norm_email:
            row_errors.append(
                RowValidationError(
                    row_no=idx,
                    field="email",
                    code="INVALID_EMAIL",
                    message=f"Invalid email format: {email_raw}",
                    raw_data=raw,
                )
            )

        norm_phone = normalize_phone(phone_raw, req.default_region) if phone_raw else None
        if phone_raw and not norm_phone:
            row_errors.append(
                RowValidationError(
                    row_no=idx,
                    field="phone",
                    code="INVALID_PHONE",
                    message=f"Invalid phone for region {req.default_region}: {phone_raw}",
                    raw_data=raw,
                )
            )

        if not norm_email and not norm_phone:
            row_errors.append(
                RowValidationError(
                    row_no=idx,
                    field="email",
                    code="NO_CONTACT_METHOD",
                    message="Either valid email or phone is required",
                    raw_data=raw,
                )
            )

        if norm_email and norm_email in seen_emails:
            row_errors.append(
                RowValidationError(
                    row_no=idx,
                    field="email",
                    code="DUPLICATE_IN_FILE",
                    message=f"Duplicate email in CSV (first seen at row {seen_emails[norm_email]})",
                    raw_data=raw,
                )
            )
        elif norm_phone and norm_phone in seen_phones:
            row_errors.append(
                RowValidationError(
                    row_no=idx,
                    field="phone",
                    code="DUPLICATE_IN_FILE",
                    message=f"Duplicate phone in CSV (first seen at row {seen_phones[norm_phone]})",
                    raw_data=raw,
                )
            )

        if row_errors:
            errors.extend(row_errors)
            continue

        if norm_email:
            seen_emails[norm_email] = idx
        if norm_phone:
            seen_phones[norm_phone] = idx

        norm_domain = normalize_domain(domain_raw) or (norm_email.split("@")[1] if norm_email else None)
        valid_rows.append(
            NormalizedLeadRow(
                row_no=idx,
                first_name=first_name,
                last_name=last_name,
                email=email_raw or None,
                normalized_email=norm_email,
                phone=phone_raw or None,
                normalized_phone=norm_phone,
                company_name=company_name,
                normalized_domain=norm_domain,
                job_title=job_title,
                source=source,
                raw_data=raw,
            )
        )

    return CsvParseResponse(
        input_hash=input_hash,
        total_rows=total_rows,
        valid_count=len(valid_rows),
        error_count=len(errors),
        valid_rows=valid_rows,
        errors=errors,
        assumptions=[
            f"Phone numbers normalized to E.164 using default region '{req.default_region}'.",
            "Emails normalized to lowercase trimmed strings; duplicates inside the same CSV file flagged as DUPLICATE_IN_FILE.",
            "Rows missing both valid email and valid phone are rejected.",
        ],
    )


def _blocking_keys(rec: LeadRecordInput) -> list[str]:
    keys: list[str] = []
    if rec.email and "@" in rec.email:
        norm = rec.email.strip().lower()
        keys.append(f"em:{norm}")
        domain = norm.split("@")[1]
        if domain not in FREE_DOMAINS:
            keys.append(f"dom:{domain}")
    if rec.phone:
        digits = re.sub(r"\D", "", rec.phone)
        if len(digits) >= 4:
            keys.append(f"ph:{digits[-4:]}")
    fn = (rec.first_name or "").strip().lower()
    ln = (rec.last_name or "").strip().lower()
    if len(fn) >= 2 and len(ln) >= 3:
        keys.append(f"fl:{fn[:2]}{ln[:3]}")
    elif len(ln) >= 3:
        keys.append(f"ln:{ln[:4]}")
    comp = (rec.company_name or "").strip().lower()
    if len(comp) >= 4:
        keys.append(f"co:{comp[:5]}")
    return keys


def find_fuzzy_duplicates(req: DuplicateCheckRequest) -> DuplicateCheckResponse:
    input_hash = compute_input_hash(req.model_dump_json())
    blocks: dict[str, list[LeadRecordInput]] = defaultdict(list)
    for item in req.existing:
        for k in _blocking_keys(item):
            blocks[k].append(item)

    matches: list[DuplicateMatch] = []
    seen_pairs: set[tuple[str, str]] = set()
    blocks_evaluated = 0

    for cand in req.candidates:
        pool: dict[str, LeadRecordInput] = {}
        for k in _blocking_keys(cand):
            blocks_evaluated += 1
            for ex in blocks.get(k, []):
                if ex.id != cand.id:
                    pool[ex.id] = ex

        cand_name = f"{cand.first_name} {cand.last_name}".strip().lower()
        cand_email = (cand.email or "").strip().lower()
        cand_phone = re.sub(r"\D", "", cand.phone or "")
        cand_comp = (cand.company_name or "").strip().lower()

        for ex in pool.values():
            pair = (cand.id, ex.id)
            if pair in seen_pairs:
                continue
            seen_pairs.add(pair)

            reasons: list[str] = []
            score = 0.0
            ex_email = (ex.email or "").strip().lower()
            ex_phone = re.sub(r"\D", "", ex.phone or "")
            ex_name = f"{ex.first_name} {ex.last_name}".strip().lower()
            ex_comp = (ex.company_name or "").strip().lower()

            if cand_email and ex_email and cand_email == ex_email:
                score = 100.0
                reasons.append("exact_email")
            elif cand_phone and ex_phone and len(cand_phone) >= 7 and cand_phone == ex_phone:
                score = 98.0
                reasons.append("exact_phone")
            else:
                name_sim = fuzz.token_sort_ratio(cand_name, ex_name) if cand_name and ex_name else 0.0
                comp_sim = fuzz.token_sort_ratio(cand_comp, ex_comp) if cand_comp and ex_comp else 0.0
                email_sim = fuzz.ratio(cand_email, ex_email) if cand_email and ex_email else 0.0
                score = max(name_sim * 0.7 + comp_sim * 0.3, email_sim)
                if name_sim >= 80:
                    reasons.append(f"name_sim:{round(name_sim, 1)}")
                if comp_sim >= 80:
                    reasons.append(f"company_sim:{round(comp_sim, 1)}")
                if email_sim >= 85:
                    reasons.append(f"email_sim:{round(email_sim, 1)}")

            if score >= req.threshold:
                band = "HIGH_CONFIDENCE" if score >= req.high_threshold else "POSSIBLE_MATCH"
                matches.append(
                    DuplicateMatch(
                        candidate_id=cand.id,
                        existing_id=ex.id,
                        score=round(score, 2),
                        band=band,
                        match_reasons=reasons or ["composite_similarity"],
                    )
                )

    matches.sort(key=lambda m: m.score, reverse=True)
    return DuplicateCheckResponse(
        input_hash=input_hash,
        matches=matches,
        blocks_evaluated=blocks_evaluated,
        assumptions=[
            "Blocking uses exact email, corporate domain, phone last-4 digits, name prefix, and company prefix.",
            f"Thresholds: POSSIBLE_MATCH >= {req.threshold}, HIGH_CONFIDENCE >= {req.high_threshold}.",
        ],
    )


def score_single_lead(lead: LeadRecordInput, w: ScoringWeights) -> LeadScoreResult:
    factors: list[ScoreFactor] = []
    total = 0

    norm_email = normalize_email(lead.email)
    if norm_email:
        domain = norm_email.split("@")[1]
        if domain not in FREE_DOMAINS:
            total += w.work_email
            factors.append(ScoreFactor(factor="work_email", points=w.work_email, detail=f"Corporate domain {domain}"))
        else:
            pts = max(5, w.work_email // 3)
            total += pts
            factors.append(ScoreFactor(factor="personal_email", points=pts, detail=f"Valid email domain {domain}"))

    if normalize_phone(lead.phone):
        total += w.valid_phone
        factors.append(ScoreFactor(factor="valid_phone", points=w.valid_phone, detail="Valid E.164 reachable phone"))

    title = (lead.job_title or "").lower()
    if any(k in title for k in ("chief", "cio", "cfo", "cto", "ceo", "vp", "vice president", "head of")):
        total += w.executive_title
        factors.append(ScoreFactor(factor="executive_title", points=w.executive_title, detail=f"Senior decision maker: {lead.job_title}"))
    elif any(k in title for k in ("director", "manager", "lead")):
        total += w.manager_title
        factors.append(ScoreFactor(factor="manager_title", points=w.manager_title, detail=f"Management buyer: {lead.job_title}"))

    if lead.company_name and lead.company_name.strip():
        total += w.company_present
        factors.append(ScoreFactor(factor="company_present", points=w.company_present, detail=f"Company identified: {lead.company_name}"))

    if (lead.source or "").lower() in ("partner_referral", "inbound_call", "web_form", "website"):
        total += w.referral_or_inbound
        factors.append(ScoreFactor(factor="high_intent_source", points=w.referral_or_inbound, detail=f"Source: {lead.source}"))

    total = min(100, total)
    return LeadScoreResult(id=lead.id, score=total, factors=factors)


def score_leads(req: LeadScoreRequest) -> LeadScoreResponse:
    input_hash = compute_input_hash(req.model_dump_json())
    return LeadScoreResponse(
        input_hash=input_hash,
        results=[score_single_lead(lead, req.weights) for lead in req.leads],
        assumptions=[
            "Scores are capped at 100 and derived deterministically from email domain, E.164 phone validity, title seniority, company, and source.",
        ],
    )
