import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Async, Card, Modal, Pill, Table, useToast } from '../../components/ui';
import { useGet } from '../../hooks/data';
import { ApiError } from '../../services/api';
import {
  createChecklistTemplate,
  type ChecklistTemplateOut,
  type ChecklistType,
} from '../../services/api/talent';

export function ChecklistTemplatesPanel() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const templatesQ = useGet<ChecklistTemplateOut[]>('/onboarding/templates');

  const [modalOpen, setModalOpen] = useState(false);
  const [checklistType, setChecklistType] = useState<ChecklistType>('ONBOARDING');
  const [itemCode, setItemCode] = useState('');
  const [ownerRole, setOwnerRole] = useState('HR_ADMIN');
  const [dueOffsetDays, setDueOffsetDays] = useState('5');
  const [requiresEvidence, setRequiresEvidence] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [createdId, setCreatedId] = useState('');

  const handleSave = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const code = itemCode.trim().toUpperCase();
    if (code.length < 2) {
      setError('Item code is required (min 2 characters).');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const created = await createChecklistTemplate({
        checklist_type: checklistType,
        items: [
          {
            item_code: code,
            owner_role: ownerRole.trim() || 'HR_ADMIN',
            requires_evidence: requiresEvidence,
            due_offset_days: Number(dueOffsetDays) || 0,
          },
        ],
      });
      setCreatedId(created.template_id);
      await queryClient.invalidateQueries({ queryKey: ['api'] });
      toast('Checklist template created');
      setModalOpen(false);
      setItemCode('');
    } catch (ex: unknown) {
      setError(ex instanceof ApiError ? ex.message : 'Could not save template.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card
      title="Checklist Templates"
      actions={
        <button type="button" className="btn sm primary" onClick={() => { setError(''); setModalOpen(true); }}>
          New template
        </button>
      }
    >
      {createdId && (
        <div className="alert good" role="status">
          <b>Template saved</b>
          <span className="mono">Created: {createdId}</span>
        </div>
      )}

      <Async q={templatesQ}>
        {(rows) => (
          <Table<ChecklistTemplateOut>
            rows={[...rows]}
            keyOf={(tpl) => tpl.template_id}
            empty="No onboarding/offboarding checklist templates configured yet."
            cols={[
              { h: 'Template ID', f: (tpl) => <span className="mono sm">{tpl.template_id}</span> },
              { h: 'Type', f: (tpl) => <Pill>{tpl.checklist_type}</Pill> },
              {
                h: 'Configured Items',
                f: (tpl) => (Array.isArray(tpl.items_json) ? tpl.items_json.length : 1),
                num: true,
              },
            ]}
          />
        )}
      </Async>

      {modalOpen && (
        <Modal title="Create Checklist Template" onClose={() => setModalOpen(false)}>
          <form className="grid-form" noValidate onSubmit={(e) => void handleSave(e)}>
            <div className="fld">
              <label htmlFor="tpl-type">Checklist type</label>
              <select
                id="tpl-type"
                value={checklistType}
                onChange={(e) => setChecklistType(e.target.value as ChecklistType)}
              >
                <option value="ONBOARDING">ONBOARDING</option>
                <option value="OFFBOARDING">OFFBOARDING</option>
              </select>
            </div>
            <div className="fld">
              <label htmlFor="tpl-code">Item code <span className="req">*</span></label>
              <input id="tpl-code" value={itemCode} onChange={(e) => setItemCode(e.target.value)} required />
            </div>
            <div className="fld">
              <label htmlFor="tpl-role">Owner role</label>
              <input id="tpl-role" value={ownerRole} onChange={(e) => setOwnerRole(e.target.value)} />
            </div>
            <div className="fld">
              <label htmlFor="tpl-offset">Due offset (days)</label>
              <input id="tpl-offset" type="number" value={dueOffsetDays} onChange={(e) => setDueOffsetDays(e.target.value)} />
            </div>
            <div className="fld full">
              <label className="chk">
                <input
                  type="checkbox"
                  checked={requiresEvidence}
                  onChange={(e) => setRequiresEvidence(e.target.checked)}
                />
                <span>Requires supporting document evidence</span>
              </label>
            </div>
            {error && <div className="form-err full" role="alert">{error}</div>}
            <div className="dlg-actions full">
              <button type="button" className="btn ghost" onClick={() => setModalOpen(false)} disabled={busy}>
                Cancel
              </button>
              <button type="submit" className="btn primary" disabled={busy}>
                {busy ? 'Saving…' : 'Save template'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </Card>
  );
}
