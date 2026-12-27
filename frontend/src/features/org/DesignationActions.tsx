import { useState, type FormEvent } from 'react';
import { Modal } from '../../components/ui';
import { useAction } from '../../hooks/data';
import { ApiError } from '../../services/api';
import { closeDesignation, updateDesignation, type DesignationOut, type RoleCategory } from '../../services/api/org';
import { RoleCategorySelect } from './RoleCategorySelect';

type Dialog = 'rename' | 'retire' | null;

/** Rename or retire a job title. Neither changes anyone's access, and the code stays fixed. */
export function DesignationActions({ designation }: { readonly designation: DesignationOut }) {
  const runAction = useAction();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [title, setTitle] = useState('');
  const [titleTa, setTitleTa] = useState('');
  const [category, setCategory] = useState<RoleCategory>('BRANCH_WORKFORCE');
  const [errorMessage, setErrorMessage] = useState('');

  const open = (next: Dialog) => {
    setTitle(designation.title);
    setTitleTa(designation.title_ta ?? '');
    setCategory(designation.role_category as RoleCategory);
    setErrorMessage('');
    setDialog(next);
  };

  const run = async (action: () => Promise<unknown>, done: string) => {
    try {
      await runAction(action, done);
      setDialog(null);
    } catch (err: unknown) {
      setErrorMessage(err instanceof ApiError ? err.message : 'The change could not be saved.');
    }
  };

  const save = (e: FormEvent) => {
    e.preventDefault();
    const payload = { title: title.trim(), title_ta: titleTa.trim() || null, role_category: category };
    void run(() => updateDesignation(designation.designation_id, payload), 'Title saved');
  };

  return (
    <div className="inline" style={{ gap: 6 }}>
      <button type="button" className="btn sm" aria-label={`Rename ${designation.title}`} onClick={() => open('rename')}>
        Rename
      </button>
      {designation.is_active && (
        <button type="button" className="btn sm ghost" aria-label={`Retire ${designation.title}`} onClick={() => open('retire')}>
          Retire
        </button>
      )}
      {dialog === 'rename' && (
        <Modal title={`Rename ${designation.designation_code}`} onClose={() => setDialog(null)}>
          <form className="grid-form" onSubmit={save}>
            <div className="fld">
              <label htmlFor="desig-edit-title">Title</label>
              <input id="desig-edit-title" required value={title} onChange={(e) => setTitle(e.target.value)} />
            </div>
            <div className="fld">
              <label htmlFor="desig-edit-ta">Tamil title</label>
              <input id="desig-edit-ta" value={titleTa} onChange={(e) => setTitleTa(e.target.value)} />
            </div>
            <RoleCategorySelect id="desig-edit-cat" value={category} onChange={setCategory} />
            {errorMessage && <div className="form-err full" role="alert">{errorMessage}</div>}
            <div className="dlg-actions full">
              <button type="button" className="btn ghost" onClick={() => setDialog(null)}>Cancel</button>
              <button type="submit" className="btn primary">Save title</button>
            </div>
          </form>
        </Modal>
      )}
      {dialog === 'retire' && (
        <Modal title={`Retire ${designation.title}`} onClose={() => setDialog(null)}>
          <p>People who hold this title keep it. It cannot be given to anyone new.</p>
          {errorMessage && <div className="form-err" role="alert">{errorMessage}</div>}
          <div className="dlg-actions">
            <button type="button" className="btn ghost" onClick={() => setDialog(null)}>Cancel</button>
            <button
              type="button"
              className="btn primary"
              onClick={() => void run(() => closeDesignation(designation.designation_id), 'Title retired')}
            >
              Retire title
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
