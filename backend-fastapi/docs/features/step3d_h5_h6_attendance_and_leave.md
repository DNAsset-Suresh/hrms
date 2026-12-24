# Feature Doc, Plan & Verification Checklist — Feature 3D: `H5` Attendance & `H6` Leave (`TG-06`)

> **Skills Applied:** `coding-standards`, `sdlc-requirements`, `sdlc-api-and-pdp`, `sdlc-test-and-release`  
> **Traceability:** `REQ-HR-022`–`029` · `HR-FSD-017`–`022` · `HR-SCR-09`–`10` · `Modules H5 (9 tables) & H6 (6 tables)`  
> **Release Scope:** `HR R1` (`TG-06`)

---

## 1. Purpose & Requirements Traceability

| Requirement | Rule / Acceptance Criteria |
| --- | --- |
| `REQ-HR-022` (`HR-FSD-017`) | Shift definitions (`hr_shifts`), precedence-resolved assignments (`employee > team > branch`), and holiday calendars (`hr_holiday_calendars`, `hr_holidays`). |
| `REQ-HR-023` (`HR-FSD-018`) | Web/mobile/device attendance (`hr_attendance_records`, `hr_attendance_imports`): server timestamps, `check_out_at > check_in_at` (`<= 24h`), duplicate device punch merging, and geo-tag coordinates stored **only** when role consent flag is enabled. |
| `REQ-HR-024` (`HR-FSD-019`) | Branch-scoped exception detection & review (`ABSENT`, `LATE`, `EARLY_EXIT`, `MISSING_PUNCH`) and employee regularisations updating records (`source='REGULARISED'`). |
| `REQ-HR-025` (`HR-FSD-019`) | Payroll cut-off period lock (`hr_attendance_periods.locked_at` + `AttendanceLocked` outbox event); post-lock corrections blocked for managers and require `HR_ADMIN` override. |
| `REQ-HR-026` (`HR-FSD-020`) | Configurable leave types & effective-dated policies; append-only `hr_leave_balance_ledger` where balance = `SUM(days)`. |
| `REQ-HR-027` (`HR-FSD-021`) | Apply/cancel leave with half-day (`FIRST`/`SECOND`), working-day exclusion of weekends/holidays, overlap rejection, `is_loss_of_pay` confirmation, and `CANCELLED` reversing ledger rows. |
| `REQ-HR-028` (`HR-FSD-021`) | Two-step recommend (`leave.recommend`) & approve (`leave.approve`/`leave.manage`) workflow with SoD (no self-approval) and `LeaveApproved` / `LeaveCancelled` outbox events. |
| `REQ-HR-029` (`HR-FSD-022`) | `hr_leave_documents` tagged `RESTRICTED_MEDICAL` are strictly denied to managers, Board, CEO, CFO, CTO, and finance roles; readable only by the employee or `HR_ADMIN` (`medical_records.view` + purpose + MFA + `hr_restricted_access_log`). |

---

## 2. Implementation Plan

1. **Schemas (`app/schemas/time.py`):**
   - Attendance: `ShiftCreate`/`Out`, `ShiftAssignmentCreate`/`Out`, `HolidayCalendarCreate`, `HolidayCreate`, `AttendancePeriodCreate`/`Out`, `AttendancePunchRequest`/`Out`, `DevicePunchImportRequest`/`Out`, `ExceptionReviewRequest`/`Out`, `RegularisationCreate`/`Decide`/`Out`.
   - Leave: `LeaveTypeCreate`/`Out`, `LeavePolicyCreate`/`Out`, `LeaveBalanceOut`, `LeaveApplyRequest`/`Out`, `LeaveRecommendRequest`, `LeaveDecideRequest`, `LeaveDocumentCreate`/`Out`.
2. **Services (`app/services/attendance.py`, `app/services/leave.py`):**
   - Pure reusable helpers: `resolve_effective_shift` (`employee > team > branch`), `strip_unconsented_geotag`, `merge_duplicate_punches`, `haversine_distance_meters` (ported from `geofence.ts`), `compute_working_days`, `compute_ledger_balance`.
   - DB services enforcing period locks, branch-scoped PDP on exceptions, SoD on leave approvals, append-only ledger inserts, `RESTRICTED_MEDICAL` document PDP + `hr_restricted_access_log`, and transactional outbox events (`AttendanceLocked`, `LeaveApproved`, `LeaveCancelled`).
3. **Routers (`app/api/v1/attendance.py`, `app/api/v1/leave.py`) & Mount in `app/api/v1/__init__.py`.**
4. **Tests (`tests/test_h5_h6_time.py`):**
   - Shift precedence, 24h punch validation, unconsented geo-tag stripping, duplicate biometric punch merging, period lock rejection, working-day calculation, half-day validation, append-only ledger balance & cancellation reversal, `is_loss_of_pay`, and `RESTRICTED_MEDICAL` denial vs audited HR Admin read.

---

## 3. Verification Checklist

### Code Quality (`coding-standards`)
- [x] Pure functions (`resolve_effective_shift`, `merge_duplicate_punches`, `compute_working_days`, `strip_unconsented_geotag`) separated from DB I/O.
- [x] Single `_enforce_time_access` / `_load_employee_assignment` pattern with shallow nesting and early returns.

### Functional & Security (`sdlc-requirements`, `sdlc-api-and-pdp`, `sdlc-test-and-release`)
- [x] Shift precedence resolves `employee > team > branch`.
- [x] Geo-tag lat/lng stripped/rejected when `geo_consent_enabled=False`; punch duration `<= 24h`.
- [x] Duplicate device punches within merge window coalesce cleanly.
- [x] Branch Manager can review own-branch exceptions and is denied other-branch exceptions.
- [x] Locked `hr_attendance_periods` block non-HR-Admin modifications and emit `AttendanceLocked`.
- [x] Leave balance computed solely from `SUM(days)` on append-only `hr_leave_balance_ledger`; cancellation appends reversing row.
- [x] Medical leave attachments (`RESTRICTED_MEDICAL`) strictly denied to `Branch Manager`, `Board Member`, `CTO`, `CFO`, `AFO`; allowed only to self or `HR_ADMIN` with `medical_records.view` + purpose + MFA.
- [x] Static verification passes and `tests/test_h5_h6_time.py` authored for Python 3.11+ execution.
