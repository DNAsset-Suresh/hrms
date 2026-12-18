import { Async } from '../../components/ui';
import { useGet } from '../../hooks/data';

export function Balances({ employeeId, compact }: { employeeId?: string; compact?: boolean }) {
  const q = useGet<any>(`/leave/balances${employeeId ? `?employeeId=${employeeId}` : ''}`);
  return (
    <Async q={q}>
      {(d) => (
        <div
          className="bal"
          style={compact ? { gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 8 } : undefined}
        >
          {Object.entries(d.balances).map(([k, b]: any) => (
            <div key={k} style={compact ? { padding: '8px 10px' } : undefined}>
              <span style={compact ? { fontSize: '.72rem' } : undefined}>{LEAVE_TYPES[k]}</span>
              <b style={compact ? { fontSize: '1.15rem', margin: '2px 0' } : undefined}>{b.balance ?? '∞'}</b>
              <span style={compact ? { fontSize: '.7rem' } : undefined}>
                {b.entitlement != null ? `of ${b.entitlement} · ` : ''}used {b.used} · pend {b.pending}
              </span>
            </div>
          ))}
        </div>
      )}
    </Async>
  );
}
export const LEAVE_TYPES: Record<string, string> = { CL: 'Casual leave', SL: 'Sick leave', EL: 'Earned leave', LOP: 'Loss of pay' };
