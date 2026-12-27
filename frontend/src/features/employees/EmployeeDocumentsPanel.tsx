import { useState, type FormEvent } from 'react';
import { Card, Pill, Table } from '../../components/ui';
import { ApiError, openFile, uploadFile } from '../../services/api';
import {
  readEmployeeDocument,
  registerEmployeeDocument,
  type EmployeeDocumentOut,
  type EmployeeDocumentType,
} from '../../services/api/employees';
import type { SensitivityClass } from '../../services/api/governance';

export function EmployeeDocumentsPanel({ employeeId }: { readonly employeeId: string }) {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [docType, setDocType] = useState<EmployeeDocumentType>('ID_PROOF');
  const [sensitivityClass, setSensitivityClass] = useState<SensitivityClass>('CONFIDENTIAL');
  const [registeredDocs, setRegisteredDocs] = useState<EmployeeDocumentOut[]>([]);

  const [inspectDocId, setInspectDocId] = useState('');
  const [accessPurpose, setAccessPurpose] = useState('');
  const [verifiedDoc, setVerifiedDoc] = useState<EmployeeDocumentOut | null>(null);
  const [errorMessage, setErrorMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const handleUploadAndRegister = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedFile) {
      setErrorMessage('Choose a PDF, JPEG, or PNG document to upload.');
      return;
    }
    setErrorMessage('');
    setBusy(true);
    try {
      const purpose = sensitivityClass === 'RESTRICTED_MEDICAL' ? 'medical' : 'document';
      const fileId = await uploadFile(selectedFile, purpose);
      const registered = await registerEmployeeDocument(employeeId, {
        document_id: fileId,
        document_type: docType,
        sensitivity_class: sensitivityClass,
        content_type: selectedFile.type || 'application/pdf',
        size_bytes: Math.max(1, selectedFile.size),
      });
      setRegisteredDocs((prev) => [registered, ...prev]);
      setInspectDocId(registered.employee_document_id);
      setSelectedFile(null);
    } catch (err: unknown) {
      setErrorMessage(err instanceof ApiError ? err.message : 'Document registration failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyAccess = async (e: FormEvent) => {
    e.preventDefault();
    if (!inspectDocId.trim()) {
      setErrorMessage('Enter an employee document UUID.');
      return;
    }
    setErrorMessage('');
    setBusy(true);
    try {
      const doc = await readEmployeeDocument(
        employeeId,
        inspectDocId.trim(),
        accessPurpose.trim() || undefined,
      );
      setVerifiedDoc(doc);
    } catch (err: unknown) {
      setVerifiedDoc(null);
      setErrorMessage(err instanceof ApiError ? err.message : 'Access denied by sensitivity policy.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      {errorMessage && <div className="alert bad" role="alert">{errorMessage}</div>}

      <Card title="Upload & Register Employee Document">
        <form className="grid-form" onSubmit={(e) => void handleUploadAndRegister(e)}>
          <div className="fld full">
            <label htmlFor="emp-doc-file">Choose file</label>
            <input
              id="emp-doc-file"
              type="file"
              accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
              onChange={(e) => setSelectedFile(e.target.files?.[0] ?? null)}
            />
          </div>
          <div className="fld">
            <label htmlFor="emp-doc-type">Document type</label>
            <select
              id="emp-doc-type"
              value={docType}
              onChange={(e) => setDocType(e.target.value as EmployeeDocumentType)}
            >
              <option value="ID_PROOF">ID_PROOF</option>
              <option value="OFFER_LETTER">OFFER_LETTER</option>
              <option value="APPOINTMENT_LETTER">APPOINTMENT_LETTER</option>
              <option value="EDUCATION">EDUCATION</option>
              <option value="EXPERIENCE">EXPERIENCE</option>
              <option value="POLICY_ACK">POLICY_ACK</option>
              <option value="MEDICAL">MEDICAL</option>
              <option value="LEGAL">LEGAL</option>
              <option value="OTHER">OTHER</option>
            </select>
          </div>
          <div className="fld">
            <label htmlFor="emp-doc-class">Sensitivity class</label>
            <select
              id="emp-doc-class"
              value={sensitivityClass}
              onChange={(e) => setSensitivityClass(e.target.value as SensitivityClass)}
            >
              <option value="INTERNAL">INTERNAL</option>
              <option value="CONFIDENTIAL">CONFIDENTIAL</option>
              <option value="RESTRICTED_MEDICAL">RESTRICTED_MEDICAL</option>
              <option value="RESTRICTED_LEGAL">RESTRICTED_LEGAL</option>
            </select>
          </div>
          <div className="dlg-actions full">
            <button type="submit" className="btn primary" disabled={busy}>
              {busy ? 'Uploading…' : 'Upload & register document'}
            </button>
          </div>
        </form>
      </Card>

      {registeredDocs.length > 0 && (
        <Card title="Registered Documents in Session">
          <Table<EmployeeDocumentOut>
            rows={registeredDocs}
            keyOf={(r) => r.employee_document_id}
            cols={[
              { h: 'Record UUID', f: (r) => <span className="mono">{r.employee_document_id}</span> },
              { h: 'Type', k: 'document_type' },
              { h: 'Sensitivity', f: (r) => <Pill kind="warn">{r.sensitivity_class}</Pill> },
            ]}
          />
        </Card>
      )}

      <Card title="Purpose-Audited Document Inspection">
        <form className="grid-form" onSubmit={(e) => void handleVerifyAccess(e)}>
          <div className="fld">
            <label htmlFor="emp-doc-inspect-id">Employee document UUID</label>
            <input
              id="emp-doc-inspect-id"
              required
              value={inspectDocId}
              onChange={(e) => setInspectDocId(e.target.value)}
            />
          </div>
          <div className="fld">
            <label htmlFor="emp-doc-purpose">Access purpose</label>
            <input
              id="emp-doc-purpose"
              value={accessPurpose}
              onChange={(e) => setAccessPurpose(e.target.value)}
              placeholder="Required for RESTRICTED_* records"
            />
          </div>
          <div className="dlg-actions full">
            <button type="submit" className="btn primary" disabled={busy}>
              Verify access
            </button>
            {verifiedDoc && (
              <button
                type="button"
                className="btn"
                onClick={() => void openFile(verifiedDoc.document_id, accessPurpose.trim() || undefined)}
              >
                Download verified file
              </button>
            )}
          </div>
        </form>
      </Card>
    </div>
  );
}
