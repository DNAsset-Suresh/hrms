"""Pure Indian statutory deduction calculators (PF, ESI, PT, TDS, LWF) — HR-FR-032."""

from __future__ import annotations

from decimal import ROUND_HALF_UP, Decimal
from typing import Any

TWO_DP = Decimal("0.01")
ZERO = Decimal("0.00")
DEFAULT_HEALTH_EDUCATION_CESS = Decimal("0.04")
MONTHS_IN_YEAR = 12


def _d(value: Any, default: str = "0") -> Decimal:
    return Decimal(str(default if value is None else value))


def _round_money(value: Decimal) -> Decimal:
    return value.quantize(TWO_DP, rounding=ROUND_HALF_UP)


def calculate_pf(
    basic_monthly: Decimal, rule_json: dict[str, Any] | None
) -> tuple[Decimal, dict[str, Any]]:
    """Compute employee EPF deduction capped at configured statutory wage ceiling."""
    cfg = rule_json or {}
    if not cfg.get("enabled", True):
        return ZERO, {"scheme": "PF", "enabled": False}

    wage_ceiling = _d(cfg.get("wage_ceiling", "15000.00"))
    rate = _d(cfg.get("employee_rate", "0.12"))
    contributory_wage = min(max(basic_monthly, ZERO), wage_ceiling) if wage_ceiling > ZERO else max(basic_monthly, ZERO)
    amount = _round_money(contributory_wage * rate)
    return amount, {
        "scheme": "PF",
        "contributory_wage": str(contributory_wage),
        "employee_rate": str(rate),
        "wage_ceiling": str(wage_ceiling),
        "deduction": str(amount),
    }


def calculate_esi(
    full_month_gross: Decimal,
    actual_gross: Decimal,
    rule_json: dict[str, Any] | None,
) -> tuple[Decimal, dict[str, Any]]:
    """Compute employee ESI deduction when full-month gross is within statutory ceiling."""
    cfg = rule_json or {}
    if not cfg.get("enabled", True):
        return ZERO, {"scheme": "ESI", "enabled": False}

    wage_ceiling = _d(cfg.get("wage_ceiling", "21000.00"))
    rate = _d(cfg.get("employee_rate", "0.0075"))
    eligible = ZERO < full_month_gross <= wage_ceiling
    amount = _round_money(actual_gross * rate) if eligible and actual_gross > ZERO else ZERO
    return amount, {
        "scheme": "ESI",
        "eligible": eligible,
        "full_month_gross": str(full_month_gross),
        "wage_ceiling": str(wage_ceiling),
        "employee_rate": str(rate),
        "deduction": str(amount),
    }


def calculate_professional_tax(
    actual_gross: Decimal,
    *,
    state_code: str | None,
    month: int,
    rule_json: dict[str, Any] | None,
) -> tuple[Decimal, dict[str, Any]]:
    """Compute monthly Professional Tax from effective-dated state slab table."""
    if actual_gross <= ZERO:
        return ZERO, {"scheme": "PT", "state_code": state_code, "deduction": "0.00"}

    cfg = rule_json or {}
    slabs: list[dict[str, Any]] = list(cfg.get("slabs") or [])
    if not slabs:
        # Default slab fallback (TN monthly equivalent) when custom slabs omitted
        slabs = [
            {"min_gross": "21000.00", "tax": "208.00"},
        ]

    matched_tax = ZERO
    for slab in sorted(slabs, key=lambda s: _d(s.get("min_gross", "0"))):
        threshold = _d(slab.get("min_gross", "0"))
        if actual_gross >= threshold:
            feb_tax = slab.get("feb_tax")
            matched_tax = _d(feb_tax if month == 2 and feb_tax is not None else slab.get("tax", "0"))

    amount = _round_money(matched_tax)
    return amount, {
        "scheme": "PT",
        "state_code": state_code,
        "month": month,
        "actual_gross": str(actual_gross),
        "deduction": str(amount),
    }


_DEFAULT_TDS_SLABS: tuple[dict[str, str | None], ...] = (
    {"upto": "400000.00", "rate": "0.00"},
    {"upto": "800000.00", "rate": "0.05"},
    {"upto": "1200000.00", "rate": "0.10"},
    {"upto": "1600000.00", "rate": "0.15"},
    {"upto": "2000000.00", "rate": "0.20"},
    {"upto": "2400000.00", "rate": "0.25"},
    {"upto": None, "rate": "0.30"},
)


def _compute_progressive_slab_tax(
    taxable_income: Decimal, slabs: list[dict[str, Any]]
) -> Decimal:
    annual_tax = ZERO
    prev_limit = ZERO
    for slab in slabs:
        upper_raw = slab.get("upto")
        rate = _d(slab.get("rate", "0"))
        if upper_raw is None:
            annual_tax += max(taxable_income - prev_limit, ZERO) * rate
            break
        upper = _d(upper_raw)
        if taxable_income > prev_limit:
            annual_tax += max(min(taxable_income, upper) - prev_limit, ZERO) * rate
        prev_limit = upper
    return annual_tax


def calculate_monthly_tds(
    projected_annual_gross: Decimal,
    rule_json: dict[str, Any] | None,
) -> tuple[Decimal, dict[str, Any]]:
    """Compute monthly TDS from progressive annual tax slabs, standard deduction, and cess."""
    if projected_annual_gross <= ZERO:
        return ZERO, {"scheme": "TDS", "deduction": "0.00"}

    cfg = rule_json or {}
    std_deduction = _d(cfg.get("standard_deduction", "75000.00"))
    rebate_limit = _d(cfg.get("rebate_limit", "1200000.00"))
    cess_rate = _d(cfg.get("cess_rate", str(DEFAULT_HEALTH_EDUCATION_CESS)))
    slabs = list(cfg.get("slabs") or _DEFAULT_TDS_SLABS)

    taxable_income = max(projected_annual_gross - std_deduction, ZERO)
    if taxable_income <= rebate_limit:
        return ZERO, {
            "scheme": "TDS",
            "taxable_income": str(taxable_income),
            "rebate_applied": True,
            "deduction": "0.00",
        }

    annual_tax = _compute_progressive_slab_tax(taxable_income, slabs)
    total_annual_tax = annual_tax * (Decimal("1.00") + cess_rate)
    monthly_tds = _round_money(total_annual_tax / Decimal(MONTHS_IN_YEAR))
    return monthly_tds, {
        "scheme": "TDS",
        "taxable_income": str(taxable_income),
        "annual_tax_with_cess": str(_round_money(total_annual_tax)),
        "monthly_deduction": str(monthly_tds),
    }


def calculate_lwf(
    actual_gross: Decimal, rule_json: dict[str, Any] | None
) -> tuple[Decimal, dict[str, Any]]:
    """Compute Labour Welfare Fund employee contribution when enabled."""
    cfg = rule_json or {}
    if not cfg.get("enabled", False) or actual_gross <= ZERO:
        return ZERO, {"scheme": "LWF", "enabled": False, "deduction": "0.00"}

    fixed_fee = _round_money(_d(cfg.get("employee_contribution", "20.00")))
    return fixed_fee, {"scheme": "LWF", "enabled": True, "deduction": str(fixed_fee)}
