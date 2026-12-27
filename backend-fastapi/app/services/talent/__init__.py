"""Talent Acquisition & Onboarding package (Module H3)."""

from app.services.talent.offer_queries import (
    list_applications,
    list_candidates,
    list_interviews,
    list_offers,
    serialize_offer_for_caller,
)
from app.services.talent.offers import (
    accept_offer,
    create_application,
    create_candidate,
    create_offer,
    record_interview,
)
from app.services.talent.onboarding import (
    activate_joiner,
    assert_checklist_evidence_satisfied,
    complete_checklist_item,
    create_checklist_template,
    create_prejoining_from_offer,
    instantiate_checklist_from_template,
)
from app.services.talent.onboarding_queries import (
    list_checklist_templates,
    list_employee_onboarding_checklists,
    list_onboarding_checklists,
)
from app.services.talent.probation import (
    classify_probation_reminder_window,
    decide_probation,
    list_probation_alerts,
)
from app.services.talent.requisitions import (
    authorize_requisition_pdp,
    build_requisition_approval_steps,
    create_requisition,
    decide_requisition_step,
    list_requisitions,
    load_requisition_in_company,
)

__all__ = [
    "accept_offer",
    "activate_joiner",
    "assert_checklist_evidence_satisfied",
    "authorize_requisition_pdp",
    "build_requisition_approval_steps",
    "classify_probation_reminder_window",
    "complete_checklist_item",
    "create_application",
    "create_candidate",
    "create_checklist_template",
    "create_offer",
    "create_prejoining_from_offer",
    "create_requisition",
    "decide_probation",
    "decide_requisition_step",
    "instantiate_checklist_from_template",
    "list_applications",
    "list_candidates",
    "list_checklist_templates",
    "list_employee_onboarding_checklists",
    "list_interviews",
    "list_offers",
    "list_onboarding_checklists",
    "list_probation_alerts",
    "list_requisitions",
    "load_requisition_in_company",
    "record_interview",
    "serialize_offer_for_caller",
]
