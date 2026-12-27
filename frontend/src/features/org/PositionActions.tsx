import { useState } from 'react';
import { useAction } from '../../hooks/data';
import { ApiError, post } from '../../services/api';
import type { PositionOut } from '../../services/api/org';
import { ClosePositionButton } from './ClosePositionButton';

/** Freeze is offered only for a seat nobody holds or is promised; the server enforces the same. */
export function PositionActions({ position }: { readonly position: PositionOut }) {
  const runAction = useAction();
  const [errorMessage, setErrorMessage] = useState('');
  const { position_id: id, position_code: code, position_status: status } = position;

  const run = async (change: () => Promise<unknown>, done: string) => {
    setErrorMessage('');
    try {
      await runAction(change, done);
    } catch (err: unknown) {
      setErrorMessage(err instanceof ApiError ? err.message : 'Could not change the position.');
    }
  };

  if (status === 'CLOSED') return null;
  return (
    <div className="row">
      {status === 'VACANT' && !position.reserved && (
        <button type="button" className="btn sm ghost" aria-label={`Freeze position ${code}`} onClick={() => void run(() => post(`/org/positions/${id}/freeze`), 'Position frozen')}>
          Freeze
        </button>
      )}
      {status === 'FROZEN' && (
        <button type="button" className="btn sm ghost" aria-label={`Unfreeze position ${code}`} onClick={() => void run(() => post(`/org/positions/${id}/unfreeze`), 'Position unfrozen')}>
          Unfreeze
        </button>
      )}
      <ClosePositionButton position={position} />
      {errorMessage && <div className="form-err" role="alert">{errorMessage}</div>}
    </div>
  );
}
