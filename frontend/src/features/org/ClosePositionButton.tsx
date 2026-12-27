import { useState } from 'react';
import { Modal } from '../../components/ui';
import { useAction } from '../../hooks/data';
import { ApiError, post } from '../../services/api';
import type { PositionOut } from '../../services/api/org';

/** Closes a position nobody holds; the server refuses while someone does. */
export function ClosePositionButton({ position }: { readonly position: PositionOut }) {
  const runAction = useAction();
  const [open, setOpen] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');

  const close = async () => {
    try {
      await runAction(() => post(`/org/positions/${position.position_id}/close`), 'Position closed');
      setOpen(false);
    } catch (err: unknown) {
      setErrorMessage(err instanceof ApiError ? err.message : 'Could not close the position.');
    }
  };

  return (
    <>
      <button
        type="button"
        className="btn sm ghost"
        aria-label={`Close position ${position.position_code}`}
        onClick={() => {
          setErrorMessage('');
          setOpen(true);
        }}
      >
        Close
      </button>
      {open && (
        <Modal title={`Close position ${position.position_code}`} onClose={() => setOpen(false)}>
          <p>The position is kept in history and cannot be used again.</p>
          {errorMessage && <div className="form-err" role="alert">{errorMessage}</div>}
          <div className="dlg-actions">
            <button type="button" className="btn ghost" onClick={() => setOpen(false)}>Cancel</button>
            <button type="button" className="btn primary" onClick={() => void close()}>Close position</button>
          </div>
        </Modal>
      )}
    </>
  );
}
