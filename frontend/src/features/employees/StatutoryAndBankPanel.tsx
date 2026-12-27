import { useState, type FormEvent } from 'react';
import { Async, Card, Modal, Pill, Table } from '../../components/ui';
import { useAction, useDialog, useGet } from '../../hooks/data';
import { ApiError } from '../../services/api';
import {
  addBankAccount,
  unmaskStatutoryId,
  upsertStatutoryId,
  type BankAccountOut,
  type StatutoryIdMaskedOut,
  type StatutoryIdType,
  type StatutoryIdUnmaskedOut,
} from '../../services/api/employees';

type StatDialog =
  | { readonly kind: 'upsert' }
  | { readonly kind: 'unmask'; readonly idType: StatutoryIdType }
  | { readonly kind: 'bank' };

export function StatutoryAndBankPanel({ employeeId }: { readonly employeeId: string }) {
  const statQuery = useGet<StatutoryIdMaskedOut[]>(`/employees/${employeeId}/statutory-ids`);
  const bankQuery = useGet<BankAccountOut[]>(`/employees/${employeeId}/bank-accounts`);
  const runAction = useAction();
  const [dialog, openDialog, closeDialog] = useDialog<StatDialog>();

  const [unmaskedMap, setUnmaskedMap] = useState<Readonly<Record<string, StatutoryIdUnmaskedOut>>>({});
  const [purpose, setPurpose] = useState('');

  const [idType, setIdType] = useState<StatutoryIdType>('PAN');
  const [idValue, setIdValue] = useState('');

  const [accountToken, setAccountToken] = useState('');
  const [accountLast4, setAccountLast4] = useState('');
  const [ifscCode, setIfscCode] = useState('');
  const [validFrom, setValidFrom] = useState('2026-12-27');

  const [errorMessage, setErrorMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const handleUpsertStatutory = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMessage('');
    setBusy(true);
    try {
      await runAction(
        () => upsertStatutoryId(employeeId, { id_type: idType, value: idValue.trim() }),
        'Statutory identifier saved',
      );
      setIdValue('');
      closeDialog();
    } catch (err: unknown) {
      setErrorMessage(err instanceof ApiError ? err.message : 'Invalid statutory identifier.');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmUnmask = async (e: FormEvent, targetType: StatutoryIdType) => {
    e.preventDefault();
    if (purpose.trim().length < 3) {
      setErrorMessage('Enter an audit purpose (>= 3 characters).');
      return;
    }
    setErrorMessage('');
    setBusy(true);
    try {
      const revealed = await unmaskStatutoryId(employeeId, targetType, { purpose: purpose.trim() });
      setUnmaskedMap((prev) => ({ ...prev, [targetType]: revealed }));
      setPurpose('');
      closeDialog();
    } catch (err: unknown) {
      setErrorMessage(err instanceof ApiError ? err.message : 'Unmask denied by policy.');
    } finally {
      setBusy(false);
    }
  };

  const handleAddBank = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMessage('');
    setBusy(true);
    try {
      await runAction(
        () =>
          addBankAccount(employeeId, {
            account_token: accountToken.trim(),
            account_last4: accountLast4.trim(),
            ifsc_code: ifscCode.trim().toUpperCase(),
            is_primary: true,
            valid_from: validFrom,
          }),
        'Bank account recorded',
      );
      setAccountToken('');
      setAccountLast4('');
      setIfscCode('');
      closeDialog();
    } catch (err: unknown) {
      setErrorMessage(err instanceof ApiError ? err.message : 'Could not add bank account.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <Card
        title="Statutory Identifiers (Masked by Default)"
        actions={
          <button
            type="button"
            className="btn sm"
            onClick={() => {
              setErrorMessage('');
              openDialog({ kind: 'upsert' });
            }}
          >
            Add statutory ID
          </button>
        }
      >
        <Async q={statQuery}>
          {(rows) => (
            <Table<StatutoryIdMaskedOut>
              rows={rows}
              keyOf={(r) => r.statutory_id_row}
              empty="No statutory identifiers stored."
              cols={[
                { h: 'ID Type', k: 'id_type' },
                {
                  h: 'Value',
                  f: (r) => {
                    const revealed = unmaskedMap[r.id_type];
                    return revealed ? (
                      <span className="mono">{revealed.value}</span>
                    ) : (
                      <span className="mono">{r.masked_value}</span>
                    );
                  },
                },
                { h: 'Class', f: (r) => <Pill kind="warn">{r.sensitivity_class}</Pill> },
                {
                  h: 'Actions',
                  f: (r) => {
                    const revealed = unmaskedMap[r.id_type];
                    return revealed ? (
                      <button
                        type="button"
                        className="btn sm ghost"
                        onClick={() =>
                          setUnmaskedMap((prev) => {
                            const next = { ...prev };
                            delete next[r.id_type];
                            return next;
                          })
                        }
                      >
                        Hide {r.id_type}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn sm"
                        onClick={() => {
                          setErrorMessage('');
                          setPurpose('');
                          openDialog({ kind: 'unmask', idType: r.id_type as StatutoryIdType });
                        }}
                      >
                        Unmask {r.id_type}
                      </button>
                    );
                  },
                },
              ]}
            />
          )}
        </Async>
      </Card>

      <Card
        title="Bank Accounts (Tokenized)"
        actions={
          <button
            type="button"
            className="btn sm"
            onClick={() => {
              setErrorMessage('');
              openDialog({ kind: 'bank' });
            }}
          >
            Add bank account
          </button>
        }
      >
        <Async q={bankQuery}>
          {(rows) => (
            <Table<BankAccountOut>
              rows={rows}
              keyOf={(r) => r.bank_account_row}
              empty="No bank accounts registered."
              cols={[
                { h: 'Last 4', f: (r) => <span className="mono">{r.account_last4}</span> },
                { h: 'IFSC Code', f: (r) => <span className="mono">{r.ifsc_code}</span> },
                { h: 'Primary', f: (r) => (r.is_primary ? <Pill kind="good">Primary</Pill> : 'Secondary') },
                { h: 'Valid From', k: 'valid_from' },
              ]}
            />
          )}
        </Async>
      </Card>

      {dialog?.kind === 'upsert' && (
        <Modal title="Upsert statutory identifier" onClose={closeDialog}>
          <form className="grid-form" onSubmit={(e) => void handleUpsertStatutory(e)}>
            <div className="fld">
              <label htmlFor="stat-id-type">ID type</label>
              <select id="stat-id-type" value={idType} onChange={(e) => setIdType(e.target.value as StatutoryIdType)}>
                <option value="PAN">PAN</option>
                <option value="AADHAAR_REF">AADHAAR_REF</option>
                <option value="UAN">UAN</option>
                <option value="ESI">ESI</option>
                <option value="PASSPORT">PASSPORT</option>
              </select>
            </div>
            <div className="fld">
              <label htmlFor="stat-id-val">Identifier value</label>
              <input id="stat-id-val" required value={idValue} onChange={(e) => setIdValue(e.target.value)} />
            </div>
            {errorMessage && <div className="form-err full" role="alert">{errorMessage}</div>}
            <div className="dlg-actions full">
              <button type="button" className="btn ghost" onClick={closeDialog}>Cancel</button>
              <button type="submit" className="btn primary" disabled={busy}>Save ID</button>
            </div>
          </form>
        </Modal>
      )}

      {dialog?.kind === 'unmask' && (
        <Modal title={`Unmask ${dialog.idType} (Purpose & MFA Audited)`} onClose={closeDialog}>
          <form className="grid-form" onSubmit={(e) => void handleConfirmUnmask(e, dialog.idType)}>
            <div className="fld full">
              <label htmlFor="stat-purpose">Audit purpose</label>
              <input
                id="stat-purpose"
                minLength={3}
                required
                value={purpose}
                onChange={(e) => setPurpose(e.target.value)}
                placeholder="State business reason for unmasking"
              />
            </div>
            {errorMessage && <div className="form-err full" role="alert">{errorMessage}</div>}
            <div className="dlg-actions full">
              <button type="button" className="btn ghost" onClick={closeDialog}>Cancel</button>
              <button type="submit" className="btn primary" disabled={busy}>Confirm unmask</button>
            </div>
          </form>
        </Modal>
      )}

      {dialog?.kind === 'bank' && (
        <Modal title="Add tokenized bank account" onClose={closeDialog}>
          <form className="grid-form" onSubmit={(e) => void handleAddBank(e)}>
            <div className="fld full">
              <label htmlFor="bank-token">Vault account token</label>
              <input id="bank-token" required minLength={6} value={accountToken} onChange={(e) => setAccountToken(e.target.value)} />
            </div>
            <div className="fld">
              <label htmlFor="bank-last4">Last 4 digits</label>
              <input id="bank-last4" required maxLength={4} value={accountLast4} onChange={(e) => setAccountLast4(e.target.value)} />
            </div>
            <div className="fld">
              <label htmlFor="bank-ifsc">IFSC code</label>
              <input id="bank-ifsc" required maxLength={11} value={ifscCode} onChange={(e) => setIfscCode(e.target.value)} />
            </div>
            <div className="fld full">
              <label htmlFor="bank-from">Valid from</label>
              <input id="bank-from" type="date" required value={validFrom} onChange={(e) => setValidFrom(e.target.value)} />
            </div>
            {errorMessage && <div className="form-err full" role="alert">{errorMessage}</div>}
            <div className="dlg-actions full">
              <button type="button" className="btn ghost" onClick={closeDialog}>Cancel</button>
              <button type="submit" className="btn primary" disabled={busy}>Save bank account</button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
