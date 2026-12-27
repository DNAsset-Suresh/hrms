import { useState, type FormEvent } from 'react';
import { Modal } from '../../components/ui';
import { ApiError } from '../../services/api';

export type ContactTypeOption = 'EMERGENCY' | 'PERSONAL_EMAIL' | 'PERSONAL_MOBILE' | 'ADDRESS';
export type ChangeTypeOption = 'NAME' | 'DOB' | 'BANK' | 'STATUTORY_ID';
export type StatutoryTypeOption = 'PAN' | 'UAN' | 'ESI' | 'AADHAAR_REF' | 'PASSPORT';

export interface SelfContactCreatePayload {
  readonly contact_type: ContactTypeOption;
  readonly name?: string;
  readonly relationship?: string;
  readonly value: string;
}

export interface ChangeRequestCreatePayload {
  readonly change_type: ChangeTypeOption;
  readonly proposed_values: Readonly<Record<string, string | boolean>>;
}

export function AddContactModal({
  onSubmit,
  onClose,
}: {
  readonly onSubmit: (payload: SelfContactCreatePayload) => Promise<void>;
  readonly onClose: () => void;
}) {
  const [contactType, setContactType] = useState<ContactTypeOption>('EMERGENCY');
  const [name, setName] = useState('');
  const [relationship, setRelationship] = useState('');
  const [value, setValue] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!value.trim() || value.trim().length < 2) {
      setErrorMessage('Enter at least 2 characters for the contact value.');
      return;
    }
    setErrorMessage('');
    setSaving(true);
    try {
      await onSubmit({
        contact_type: contactType,
        ...(name.trim() ? { name: name.trim() } : {}),
        ...(relationship.trim() ? { relationship: relationship.trim() } : {}),
        value: value.trim(),
      });
      onClose();
    } catch (error: unknown) {
      setErrorMessage(error instanceof ApiError ? error.message : 'Could not save contact.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal title="Add personal or emergency contact" onClose={onClose}>
      <form className="grid-form" onSubmit={(e) => void handleSubmit(e)}>
        <div className="fld">
          <label htmlFor="self-contact-type">Contact type</label>
          <select
            id="self-contact-type"
            value={contactType}
            onChange={(e) => setContactType(e.target.value as ContactTypeOption)}
          >
            <option value="EMERGENCY">Emergency contact</option>
            <option value="PERSONAL_MOBILE">Personal mobile</option>
            <option value="PERSONAL_EMAIL">Personal email</option>
            <option value="ADDRESS">Home address</option>
          </select>
        </div>
        <div className="fld">
          <label htmlFor="self-contact-name">Contact name</label>
          <input id="self-contact-name" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="fld">
          <label htmlFor="self-contact-rel">Relationship</label>
          <input id="self-contact-rel" value={relationship} onChange={(e) => setRelationship(e.target.value)} />
        </div>
        <div className="fld full">
          <label htmlFor="self-contact-val">Phone, email, or address</label>
          <input id="self-contact-val" required value={value} onChange={(e) => setValue(e.target.value)} />
        </div>
        {errorMessage && (
          <div className="form-err full" role="alert">
            {errorMessage}
          </div>
        )}
        <div className="dlg-actions full">
          <button type="button" className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={saving}>
            {saving ? 'Saving…' : 'Save contact'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function RequestChangeModal({
  onSubmit,
  onClose,
}: {
  readonly onSubmit: (payload: ChangeRequestCreatePayload) => Promise<void>;
  readonly onClose: () => void;
}) {
  const [changeType, setChangeType] = useState<ChangeTypeOption>('NAME');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [dob, setDob] = useState('');
  const [accountToken, setAccountToken] = useState('');
  const [accountLast4, setAccountLast4] = useState('');
  const [ifscCode, setIfscCode] = useState('');
  const [idType, setIdType] = useState<StatutoryTypeOption>('PAN');
  const [idValue, setIdValue] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [saving, setSaving] = useState(false);

  const buildProposedValues = (): Record<string, string | boolean> | null => {
    if (changeType === 'NAME') {
      if (!firstName.trim() && !lastName.trim()) {
        setErrorMessage('Enter at least a first or last name.');
        return null;
      }
      return {
        ...(firstName.trim() ? { first_name: firstName.trim() } : {}),
        ...(lastName.trim() ? { last_name: lastName.trim() } : {}),
      };
    }
    if (changeType === 'DOB') {
      if (!dob) {
        setErrorMessage('Select a date of birth.');
        return null;
      }
      return { date_of_birth: dob };
    }
    if (changeType === 'BANK') {
      if (accountToken.trim().length < 6 || !/^\d{4}$/.test(accountLast4.trim()) || !ifscCode.trim()) {
        setErrorMessage('Provide valid bank token, 4-digit last4, and IFSC code.');
        return null;
      }
      return {
        account_token: accountToken.trim(),
        account_last4: accountLast4.trim(),
        ifsc_code: ifscCode.trim().toUpperCase(),
        is_primary: true,
      };
    }
    if (!idValue.trim()) {
      setErrorMessage('Enter the statutory ID value.');
      return null;
    }
    return { id_type: idType, value: idValue.trim().toUpperCase() };
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMessage('');
    const proposed = buildProposedValues();
    if (!proposed) return;
    setSaving(true);
    try {
      await onSubmit({ change_type: changeType, proposed_values: proposed });
      onClose();
    } catch (error: unknown) {
      setErrorMessage(error instanceof ApiError ? error.message : 'Could not submit change request.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal title="Request profile or statutory change" onClose={onClose}>
      <form className="grid-form" onSubmit={(e) => void handleSubmit(e)}>
        <div className="fld full">
          <label htmlFor="self-change-type">Change type</label>
          <select
            id="self-change-type"
            value={changeType}
            onChange={(e) => {
              setChangeType(e.target.value as ChangeTypeOption);
              setErrorMessage('');
            }}
          >
            <option value="NAME">Legal name</option>
            <option value="DOB">Date of birth</option>
            <option value="BANK">Bank account</option>
            <option value="STATUTORY_ID">Statutory ID</option>
          </select>
        </div>
        {changeType === 'NAME' && (
          <>
            <div className="fld">
              <label htmlFor="self-first-name">First name</label>
              <input id="self-first-name" value={firstName} onChange={(e) => setFirstName(e.target.value)} />
            </div>
            <div className="fld">
              <label htmlFor="self-last-name">Last name</label>
              <input id="self-last-name" value={lastName} onChange={(e) => setLastName(e.target.value)} />
            </div>
          </>
        )}
        {changeType === 'DOB' && (
          <div className="fld full">
            <label htmlFor="self-dob">Date of birth</label>
            <input id="self-dob" type="date" value={dob} onChange={(e) => setDob(e.target.value)} />
          </div>
        )}
        {changeType === 'BANK' && (
          <>
            <div className="fld full">
              <label htmlFor="self-bank-token">Bank account reference token</label>
              <input id="self-bank-token" value={accountToken} onChange={(e) => setAccountToken(e.target.value)} />
            </div>
            <div className="fld">
              <label htmlFor="self-bank-last4">Last 4 digits</label>
              <input id="self-bank-last4" maxLength={4} value={accountLast4} onChange={(e) => setAccountLast4(e.target.value)} />
            </div>
            <div className="fld">
              <label htmlFor="self-bank-ifsc">IFSC code</label>
              <input id="self-bank-ifsc" maxLength={11} value={ifscCode} onChange={(e) => setIfscCode(e.target.value)} />
            </div>
          </>
        )}
        {changeType === 'STATUTORY_ID' && (
          <>
            <div className="fld">
              <label htmlFor="self-stat-type">ID type</label>
              <select
                id="self-stat-type"
                value={idType}
                onChange={(e) => setIdType(e.target.value as StatutoryTypeOption)}
              >
                <option value="PAN">PAN</option>
                <option value="UAN">UAN</option>
                <option value="ESI">ESI</option>
                <option value="AADHAAR_REF">Aadhaar ref</option>
                <option value="PASSPORT">Passport</option>
              </select>
            </div>
            <div className="fld">
              <label htmlFor="self-stat-val">ID value</label>
              <input id="self-stat-val" value={idValue} onChange={(e) => setIdValue(e.target.value)} />
            </div>
          </>
        )}
        {errorMessage && (
          <div className="form-err full" role="alert">
            {errorMessage}
          </div>
        )}
        <div className="dlg-actions full">
          <button type="button" className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={saving}>
            {saving ? 'Submitting…' : 'Submit request'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
