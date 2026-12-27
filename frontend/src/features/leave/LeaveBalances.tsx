import { Async, Empty } from '../../components/ui';
import { useGet } from '../../hooks/data';
import { toQueryString } from '../../services/api/queryString';
import type { LeaveBalanceSummaryOut } from '../../services/api/time';

export const LEAVE_TYPES: Record<string, string> = {
  CL: 'Casual Leave',
  SL: 'Sick Leave',
  EL: 'Earned Leave',
  LOP: 'Loss of Pay',
};

export function Balances({
  employeeId,
  compact,
}: {
  readonly employeeId?: string;
  readonly compact?: boolean;
}) {
  const balancesQ = useGet<LeaveBalanceSummaryOut[]>(
    `/leave/balances${toQueryString({ employee_id: employeeId })}`,
  );

  return (
    <Async q={balancesQ}>
      {(items) =>
        items.length === 0 ? (
          <Empty>No leave balances accrued yet.</Empty>
        ) : (
          <div
            className="bal"
            style={compact ? { gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 8 } : undefined}
          >
            {items.map((item) => (
              <div key={item.leave_type_id} style={compact ? { padding: '8px 10px' } : undefined}>
                <span style={compact ? { fontSize: '.72rem' } : undefined}>
                  {item.leave_name || LEAVE_TYPES[item.leave_code] || item.leave_code}
                </span>
                <b style={compact ? { fontSize: '1.15rem', margin: '2px 0' } : undefined}>
                  {String(item.balance_days)}
                </b>
                <span className="mono sm" style={compact ? { fontSize: '.7rem' } : undefined}>
                  {item.leave_code} Ledger
                </span>
              </div>
            ))}
          </div>
        )
      }
    </Async>
  );
}
