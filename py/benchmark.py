import time
from datetime import date, timedelta
from decimal import Decimal
from app.models import (
    AnalyticsRequest,
    DuplicateCheckRequest,
    LeadRecordInput,
    LeadScoreRequest,
    OpportunityInput,
    StageInput,
)
from app.lead_processing import find_fuzzy_duplicates, score_leads
from app.sales_intelligence import compute_sales_velocity, compute_weighted_forecast


def run_benchmark() -> None:
    # 1. 20k leads scoring + fuzzy duplicate candidate check with blocking
    firsts = ["Clara", "Henrik", "Priya", "Mateo", "Hannah", "Liam", "Nadia", "Samuel", "Elena", "David"]
    lasts = ["Vance", "Lindqvist", "Nair", "Alvarez", "Brooks", "Khoury", "Patel", "Rostova", "Mercer", "Novak"]
    leads = [
        LeadRecordInput(
            id=f"lead-{i}",
            first_name=f"{firsts[i % len(firsts)]}{i % 20}",
            last_name=f"{lasts[(i * 3) % len(lasts)]}{i % 30}",
            email=f"person{i}@company{i % 500}.example.com",
            phone=f"+1415555{i % 10000:04d}",
            company_name=f"Enterprise{i % 4000} Corp",
            job_title="VP Operations" if i % 4 == 0 else "Manager",
            source="web_form",
        )
        for i in range(20000)
    ]

    t0 = time.perf_counter()
    scored = score_leads(LeadScoreRequest(leads=leads))
    t_score = (time.perf_counter() - t0) * 1000

    t1 = time.perf_counter()
    dups = find_fuzzy_duplicates(
        DuplicateCheckRequest(candidates=leads[:250], existing=leads, threshold=85.0)
    )
    t_dup = (time.perf_counter() - t1) * 1000

    # 2. 50k opportunities forecast & sales velocity
    stages = [
        StageInput(id="s1", name="Qualification", position=1, probability=10),
        StageInput(id="s2", name="Discovery", position=2, probability=25),
        StageInput(id="s3", name="Proposal", position=3, probability=50),
        StageInput(id="s4", name="Negotiation", position=4, probability=75),
        StageInput(id="s5", name="Closed Won", position=5, probability=100, is_closed_won=True),
        StageInput(id="s6", name="Closed Lost", position=6, probability=0, is_closed_lost=True),
    ]
    base_dt = date(2026, 6, 1)
    opps = [
        OpportunityInput(
            id=f"opp-{i}",
            stage_id=stages[i % 6].id,
            amount=Decimal("25000.00") + Decimal(i % 50000),
            close_date=base_dt + timedelta(days=(i % 180)),
            created_at=base_dt - timedelta(days=30),
            closed_at=base_dt if (i % 6 == 4) else None,
            is_archived=False,
        )
        for i in range(50000)
    ]

    t2 = time.perf_counter()
    forecast = compute_weighted_forecast(AnalyticsRequest(as_of=date(2026, 12, 1), stages=stages, opportunities=opps))
    velocity = compute_sales_velocity(AnalyticsRequest(as_of=date(2026, 12, 1), stages=stages, opportunities=opps))
    t_ana = (time.perf_counter() - t2) * 1000

    print("=== ClientSphere Python Service Benchmark ===")
    print(f"20k Lead Scoring:             {t_score:.1f} ms ({len(scored.results)} scored)")
    print(f"250x20k Fuzzy Dup (blocking): {t_dup:.1f} ms ({len(dups.matches)} matches, {dups.blocks_evaluated} blocks)")
    print(f"50k Opp Forecast + Velocity:  {t_ana:.1f} ms (included={forecast['included_opportunities']}, weighted=${forecast['total_weighted']}, monthly_vel=${velocity['monthly_sales_velocity']})")


if __name__ == "__main__":
    run_benchmark()
