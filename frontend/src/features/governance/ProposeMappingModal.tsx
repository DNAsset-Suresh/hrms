import { useState, type FormEvent } from 'react';
import { Modal } from '../../components/ui';
import { useAction, useGet } from '../../hooks/data';
import { ApiError } from '../../services/api';
import {
  createRoleMapping,
  type AccessRoleOut,
  type RoleMappingUnitType,
  type ScopeType,
  type SensitivityClass,
} from '../../services/api/governance';
import type { DesignationOut } from '../../services/api/org';

const UNITS: readonly RoleMappingUnitType[] = ['ANY', 'HEAD_OFFICE', 'BRANCH'];
const SCOPES: readonly ScopeType[] = ['BRANCH', 'DEPARTMENT_SUBTREE', 'TEAM', 'COMPANY', 'SELF'];
const CLASSES: readonly SensitivityClass[] = [
  'INTERNAL',
  'CONFIDENTIAL',
  'RESTRICTED_PAYROLL',
  'RESTRICTED_MEDICAL',
  'BOARD',
];

interface ChoiceProps<T extends string> {
  readonly id: string;
  readonly label: string;
  readonly value: T;
  readonly options: readonly T[];
  readonly onChange: (next: T) => void;
}

function Choice<T extends string>({ id, label, value, options, onChange }: ChoiceProps<T>) {
  return (
    <div className="fld">
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value as T)}>
        {options.map((option) => (
          <option key={option} value={option}>{option}</option>
        ))}
      </select>
    </div>
  );
}

/** Proposes "holders of this title, in this kind of unit, use this access role with this scope". */
export function ProposeMappingModal({ onClose }: { readonly onClose: () => void }) {
  const titles = useGet<DesignationOut[]>('/org/designations?limit=200').data ?? [];
  const roles = useGet<AccessRoleOut[]>('/governance/access-roles').data ?? [];
  const runAction = useAction();
  const [designationId, setDesignationId] = useState('');
  const [sharedRoleId, setSharedRoleId] = useState('');
  const [unitType, setUnitType] = useState<RoleMappingUnitType>('ANY');
  const [scopeCode, setScopeCode] = useState<ScopeType>('BRANCH');
  const [sensitivityClass, setSensitivityClass] = useState<SensitivityClass>('INTERNAL');
  const [errorMessage, setErrorMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMessage('');
    setBusy(true);
    try {
      await runAction(
        () =>
          createRoleMapping({
            designation_id: designationId,
            shared_role_id: sharedRoleId,
            unit_type: unitType,
            scope_code: scopeCode,
            allowed_classes: [sensitivityClass],
          }),
        'Role mapping proposed',
      );
      onClose();
    } catch (err: unknown) {
      setErrorMessage(err instanceof ApiError ? err.message : 'Could not propose role mapping.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Propose designation role mapping" onClose={onClose}>
      <form className="grid-form" onSubmit={(e) => void submit(e)}>
        <div className="fld full">
          <label htmlFor="gov-map-desig">Job title</label>
          <select id="gov-map-desig" required value={designationId} onChange={(e) => setDesignationId(e.target.value)}>
            <option value="">Choose a title</option>
            {titles.filter((d) => d.is_active).map((d) => (
              <option key={d.designation_id} value={d.designation_id}>{`${d.title} (${d.designation_code})`}</option>
            ))}
          </select>
        </div>
        <div className="fld full">
          <label htmlFor="gov-map-role">Access role</label>
          <select id="gov-map-role" required value={sharedRoleId} onChange={(e) => setSharedRoleId(e.target.value)}>
            <option value="">Choose an access role</option>
            {roles.map((r) => (
              <option key={r.shared_role_id} value={r.shared_role_id}>{r.role_code}</option>
            ))}
          </select>
        </div>
        <Choice id="gov-map-unit" label="Unit type" value={unitType} options={UNITS} onChange={setUnitType} />
        <Choice id="gov-map-scope" label="ABAC scope" value={scopeCode} options={SCOPES} onChange={setScopeCode} />
        <Choice
          id="gov-map-class"
          label="Allowed sensitivity class"
          value={sensitivityClass}
          options={CLASSES}
          onChange={setSensitivityClass}
        />
        {errorMessage && <div className="form-err full" role="alert">{errorMessage}</div>}
        <div className="dlg-actions full">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn primary" disabled={busy}>Submit proposal</button>
        </div>
      </form>
    </Modal>
  );
}
