import { useState, type FormEvent } from 'react';
import { Async, Card, Modal, Pill, Table } from '../../components/ui';
import { useAction, useDialog, useGet } from '../../hooks/data';
import { ApiError } from '../../services/api';
import {
  createBoardMember,
  publishBoardDocument,
  type BoardDocumentOut,
  type BoardMeetingOut,
  type BoardMemberOut,
  type BoardRole,
  type CompanyOut,
} from '../../services/api/org';

type BoardDialog = 'member' | 'document';

export function BoardGovernancePanel() {
  const companiesQuery = useGet<CompanyOut[]>('/org/companies');
  const membersQuery = useGet<BoardMemberOut[]>('/board/members');
  const meetingsQuery = useGet<BoardMeetingOut[]>('/board/meetings');
  const docsQuery = useGet<BoardDocumentOut[]>('/board/documents');
  const runAction = useAction();
  const [dialog, openDialog, closeDialog] = useDialog<BoardDialog>();

  const [userUuid, setUserUuid] = useState('');
  const [boardRole, setBoardRole] = useState<BoardRole>('DIRECTOR');
  const [termStart, setTermStart] = useState('2026-01-01');

  const [docUuid, setDocUuid] = useState('');
  const [docTitle, setDocTitle] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const companyId = companiesQuery.data?.[0]?.company_id ?? '';

  const handleAddMember = async (e: FormEvent) => {
    e.preventDefault();
    if (!companyId) {
      setErrorMessage('Create or select a company first.');
      return;
    }
    setErrorMessage('');
    setBusy(true);
    try {
      await runAction(
        () =>
          createBoardMember({
            company_id: companyId,
            user_id: userUuid.trim(),
            board_role: boardRole,
            term_start: termStart,
          }),
        'Board member added',
      );
      setUserUuid('');
      closeDialog();
    } catch (err: unknown) {
      setErrorMessage(err instanceof ApiError ? err.message : 'Could not add board member.');
    } finally {
      setBusy(false);
    }
  };

  const handlePublishDoc = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMessage('');
    setBusy(true);
    try {
      await runAction(
        () =>
          publishBoardDocument({
            document_id: docUuid.trim(),
            title: docTitle.trim(),
          }),
        'Board document published',
      );
      setDocUuid('');
      setDocTitle('');
      closeDialog();
    } catch (err: unknown) {
      setErrorMessage(err instanceof ApiError ? err.message : 'Could not publish board document.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <Card
        title="Board Composition"
        actions={
          <button
            type="button"
            className="btn sm"
            onClick={() => {
              setErrorMessage('');
              openDialog('member');
            }}
          >
            Add board member
          </button>
        }
      >
        <Async q={membersQuery}>
          {(rows) => (
            <Table<BoardMemberOut>
              rows={rows}
              keyOf={(r) => r.board_member_id}
              empty="No board members configured."
              cols={[
                { h: 'Role', f: (r) => <Pill kind="info">{r.board_role}</Pill> },
                { h: 'User ID', k: 'user_id' },
                { h: 'Term Start', k: 'term_start' },
                { h: 'Term End', f: (r) => r.term_end ?? 'Active' },
              ]}
            />
          )}
        </Async>
      </Card>

      <Card title="Board Meetings">
        <Async q={meetingsQuery}>
          {(rows) => (
            <Table<BoardMeetingOut>
              rows={rows}
              keyOf={(r) => r.board_meeting_id}
              empty="No board meetings scheduled."
              cols={[
                { h: 'Date', k: 'meeting_date' },
                { h: 'Type', k: 'meeting_type' },
                { h: 'Status', f: (r) => <Pill>{r.meeting_status}</Pill> },
              ]}
            />
          )}
        </Async>
      </Card>

      <Card
        title="Board Documents"
        actions={
          <button
            type="button"
            className="btn sm primary"
            onClick={() => {
              setErrorMessage('');
              openDialog('document');
            }}
          >
            Publish board document
          </button>
        }
      >
        <Async q={docsQuery}>
          {(rows) => (
            <Table<BoardDocumentOut>
              rows={rows}
              keyOf={(r) => r.board_document_id}
              empty="No board documents published."
              cols={[
                { h: 'Title', k: 'title' },
                { h: 'Classification', f: (r) => <Pill kind="warn">{r.sensitivity_class}</Pill> },
                { h: 'Published', f: (r) => r.published_at ?? 'Draft' },
              ]}
            />
          )}
        </Async>
      </Card>

      {dialog === 'member' && (
        <Modal title="Add board member" onClose={closeDialog}>
          <form className="grid-form" onSubmit={(e) => void handleAddMember(e)}>
            <div className="fld full">
              <label htmlFor="board-user-id">User UUID</label>
              <input id="board-user-id" required value={userUuid} onChange={(e) => setUserUuid(e.target.value)} />
            </div>
            <div className="fld">
              <label htmlFor="board-role">Board role</label>
              <select id="board-role" value={boardRole} onChange={(e) => setBoardRole(e.target.value as BoardRole)}>
                <option value="CHAIRPERSON">Chairperson</option>
                <option value="DIRECTOR">Director</option>
                <option value="INDEPENDENT_DIRECTOR">Independent Director</option>
              </select>
            </div>
            <div className="fld">
              <label htmlFor="board-term-start">Term start</label>
              <input id="board-term-start" type="date" required value={termStart} onChange={(e) => setTermStart(e.target.value)} />
            </div>
            {errorMessage && <div className="form-err full" role="alert">{errorMessage}</div>}
            <div className="dlg-actions full">
              <button type="button" className="btn ghost" onClick={closeDialog}>Cancel</button>
              <button type="submit" className="btn primary" disabled={busy}>Save member</button>
            </div>
          </form>
        </Modal>
      )}

      {dialog === 'document' && (
        <Modal title="Publish board document" onClose={closeDialog}>
          <form className="grid-form" onSubmit={(e) => void handlePublishDoc(e)}>
            <div className="fld full">
              <label htmlFor="board-doc-uuid">Document UUID</label>
              <input id="board-doc-uuid" required value={docUuid} onChange={(e) => setDocUuid(e.target.value)} />
            </div>
            <div className="fld full">
              <label htmlFor="board-doc-title">Document title</label>
              <input id="board-doc-title" required value={docTitle} onChange={(e) => setDocTitle(e.target.value)} />
            </div>
            {errorMessage && <div className="form-err full" role="alert">{errorMessage}</div>}
            <div className="dlg-actions full">
              <button type="button" className="btn ghost" onClick={closeDialog}>Cancel</button>
              <button type="submit" className="btn primary" disabled={busy}>Publish document</button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
