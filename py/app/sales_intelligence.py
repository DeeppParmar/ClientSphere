from __future__ import annotations

from collections import defaultdict
from datetime import date
from decimal import Decimal, ROUND_HALF_UP

from .models import (
    AnalyticsRequest,
    LeadPriorityRequest,
    LeadPriorityResponse,
    PriorityLeadItem,
    ScoreFactor,
)
from .lead_processing import compute_input_hash, score_single_lead

TWO_DP = Decimal("0.01")


def _q(val: Decimal) -> Decimal:
    return val.quantize(TWO_DP, rounding=ROUND_HALF_UP)


def _period_key(dt: date, granularity: str) -> str:
    if granularity == "quarter":
        qtr = ((dt.month - 1) // 3) + 1
        return f"{dt.year}-Q{qtr}"
    return dt.strftime("%Y-%m")


def compute_stage_conversion(req: AnalyticsRequest) -> dict:
    input_hash = compute_input_hash(req.model_dump_json())
    stages_sorted = sorted(req.stages, key=lambda s: s.position)
    active_opps = [o for o in req.opportunities if not o.is_archived]
    opp_ids = {o.id for o in active_opps}

    reached: dict[str, set[str]] = defaultdict(set)
    for o in active_opps:
        if o.created_at <= req.as_of:
            reached[o.stage_id].add(o.id)
    for tr in req.stage_history:
        if tr.opportunity_id in opp_ids and tr.changed_at <= req.as_of:
            reached[tr.to_stage_id].add(tr.opportunity_id)
            if tr.from_stage_id:
                reached[tr.from_stage_id].add(tr.opportunity_id)

    funnel = []
    prev_count: int | None = None
    for st in stages_sorted:
        if st.is_closed_lost:
            continue
        cnt = len(reached[st.id])
        conv = (
            Decimal("100.00")
            if prev_count is None
            else (_q((Decimal(cnt) / Decimal(prev_count)) * Decimal(100)) if prev_count > 0 else Decimal("0.00"))
        )
        funnel.append({
            "stage_id": st.id,
            "stage_name": st.name,
            "position": st.position,
            "probability": st.probability,
            "count": cnt,
            "conversion_from_prev_pct": str(conv),
        })
        prev_count = cnt

    return {
        "input_hash": input_hash,
        "as_of": req.as_of.isoformat(),
        "total_active_opportunities": len(active_opps),
        "funnel": funnel,
        "assumptions": [
            f"All calculations anchored deterministically to as_of={req.as_of.isoformat()}.",
            "Archived opportunities are excluded from conversion counts.",
            "Closed-Lost stage is omitted from the progressive funnel sequence.",
        ],
    }


def compute_sales_velocity(req: AnalyticsRequest) -> dict:
    input_hash = compute_input_hash(req.model_dump_json())
    stage_map = {s.id: s for s in req.stages}
    active = [o for o in req.opportunities if not o.is_archived and o.created_at <= req.as_of]

    open_opps = []
    won_opps = []
    lost_opps = []
    cycle_days_total = 0

    for o in active:
        st = stage_map.get(o.stage_id)
        if not st:
            continue
        if st.is_closed_won:
            won_opps.append(o)
            end_dt = o.closed_at or o.close_date or req.as_of
            cycle_days_total += max(1, (end_dt - o.created_at).days)
        elif st.is_closed_lost:
            lost_opps.append(o)
        else:
            open_opps.append(o)

    closed_total = len(won_opps) + len(lost_opps)
    if closed_total == 0 or len(won_opps) == 0:
        return {
            "input_hash": input_hash,
            "status": "insufficient_data",
            "as_of": req.as_of.isoformat(),
            "open_count": len(open_opps),
            "won_count": len(won_opps),
            "lost_count": len(lost_opps),
            "win_rate_pct": "0.00" if closed_total > 0 else None,
            "avg_deal_size": None,
            "avg_sales_cycle_days": None,
            "daily_sales_velocity": None,
            "monthly_sales_velocity": None,
            "assumptions": [
                f"Velocity formula = (open_opps * win_rate * avg_won_deal_size) / avg_won_cycle_days as of {req.as_of.isoformat()}.",
                "Insufficient closed-won deals to compute cycle length or average deal size without zero-division.",
            ],
        }

    win_rate = Decimal(len(won_opps)) / Decimal(closed_total)
    avg_deal = sum((o.amount for o in won_opps), Decimal("0")) / Decimal(len(won_opps))
    avg_cycle = Decimal(cycle_days_total) / Decimal(len(won_opps))
    daily_velocity = (Decimal(len(open_opps)) * win_rate * avg_deal) / avg_cycle

    return {
        "input_hash": input_hash,
        "status": "ok",
        "as_of": req.as_of.isoformat(),
        "open_count": len(open_opps),
        "won_count": len(won_opps),
        "lost_count": len(lost_opps),
        "win_rate_pct": str(_q(win_rate * Decimal(100))),
        "avg_deal_size": str(_q(avg_deal)),
        "avg_sales_cycle_days": str(_q(avg_cycle)),
        "daily_sales_velocity": str(_q(daily_velocity)),
        "monthly_sales_velocity": str(_q(daily_velocity * Decimal(30))),
        "assumptions": [
            f"Velocity formula = (open_opps * win_rate * avg_won_deal_size) / avg_won_cycle_days as of {req.as_of.isoformat()}.",
            "Archived rows are excluded; minimum sales cycle per closed-won deal is 1 day.",
        ],
    }


def compute_weighted_forecast(req: AnalyticsRequest) -> dict:
    input_hash = compute_input_hash(req.model_dump_json())
    stage_map = {s.id: s for s in req.stages}
    by_period: dict[str, dict[str, Decimal | int]] = {}

    total_weighted = Decimal("0.00")
    total_best = Decimal("0.00")
    total_worst = Decimal("0.00")
    included_count = 0

    for o in req.opportunities:
        if o.is_archived:
            continue
        st = stage_map.get(o.stage_id)
        if not st or st.is_closed_lost:
            continue
        included_count += 1
        prob = Decimal(st.probability) / Decimal("100")
        weighted = _q(o.amount * prob)
        best = _q(o.amount) if st.probability >= req.best_case_min_prob else Decimal("0.00")
        worst = _q(o.amount) if (st.is_closed_won or st.probability >= req.worst_case_min_prob) else Decimal("0.00")

        pkey = _period_key(o.close_date or req.as_of, req.period_granularity)
        if pkey not in by_period:
            by_period[pkey] = {
                "count": 0,
                "unweighted": Decimal("0.00"),
                "weighted": Decimal("0.00"),
                "best_case": Decimal("0.00"),
                "worst_case": Decimal("0.00"),
            }
        bucket = by_period[pkey]
        bucket["count"] = int(bucket["count"]) + 1
        bucket["unweighted"] = _q(Decimal(bucket["unweighted"]) + o.amount)
        bucket["weighted"] = _q(Decimal(bucket["weighted"]) + weighted)
        bucket["best_case"] = _q(Decimal(bucket["best_case"]) + best)
        bucket["worst_case"] = _q(Decimal(bucket["worst_case"]) + worst)

        total_weighted = _q(total_weighted + weighted)
        total_best = _q(total_best + best)
        total_worst = _q(total_worst + worst)

    periods = [
        {
            "period": m,
            "month": m,
            "count": by_period[m]["count"],
            "unweighted_amount": str(by_period[m]["unweighted"]),
            "weighted_amount": str(by_period[m]["weighted"]),
            "best_case": str(by_period[m]["best_case"]),
            "worst_case": str(by_period[m]["worst_case"]),
        }
        for m in sorted(by_period.keys())
    ]

    return {
        "input_hash": input_hash,
        "as_of": req.as_of.isoformat(),
        "period_granularity": req.period_granularity,
        "included_opportunities": included_count,
        "total_weighted": str(total_weighted),
        "total_best_case": str(total_best),
        "total_worst_case": str(total_worst),
        "by_month": periods,
        "assumptions": [
            f"Forecast anchored to as_of={req.as_of.isoformat()} using Decimal ROUND_HALF_UP ({req.period_granularity} buckets).",
            "Archived and Closed-Lost opportunities are strictly excluded.",
            f"Best case sums opportunities with probability >= {req.best_case_min_prob}%; worst case (commit) sums Closed-Won and stages >= {req.worst_case_min_prob}%.",
        ],
    }


def compute_lead_priority(req: LeadPriorityRequest) -> LeadPriorityResponse:
    input_hash = compute_input_hash(req.model_dump_json())
    ranked: list[PriorityLeadItem] = []
    for lead in req.leads:
        base = score_single_lead(lead, req.weights)
        recency_bonus = 0
        factors = list(base.factors)
        if lead.created_at:
            try:
                created_dt = date.fromisoformat(lead.created_at[:10])
                age_days = max(0, (req.as_of - created_dt).days)
                if age_days <= 3:
                    recency_bonus = 15
                elif age_days <= 14:
                    recency_bonus = 8
                if recency_bonus > 0:
                    factors.append(
                        ScoreFactor(
                            factor="recency_bonus",
                            points=recency_bonus,
                            detail=f"Created {age_days}d before {req.as_of.isoformat()}",
                        )
                    )
            except ValueError:
                pass
        if not lead.has_consent:
            factors.append(ScoreFactor(factor="no_consent_penalty", points=-20, detail="Missing active outreach consent"))
            recency_bonus -= 20

        priority = max(0, min(100, base.score + recency_bonus))
        ranked.append(
            PriorityLeadItem(
                id=lead.id,
                priority_score=priority,
                base_score=base.score,
                recency_bonus=recency_bonus,
                factors=factors,
            )
        )

    ranked.sort(key=lambda r: (r.priority_score, r.id), reverse=True)
    return LeadPriorityResponse(
        input_hash=input_hash,
        as_of=req.as_of,
        ranked=ranked,
        assumptions=[
            f"Priority ranked deterministically as of {req.as_of.isoformat()} using base score + recency bonus (<=3d: +15, <=14d: +8) - 20 if consent missing.",
        ],
    )
