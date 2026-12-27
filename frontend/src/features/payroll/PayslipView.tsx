import { useState } from 'react';
import { Card, KV, Pill, Table, useToast } from '../../components/ui';
import { ApiError, openFile } from '../../services/api';
import type { PayslipOut } from '../../services/api/payroll';
import { fdt } from '../../services/format';

export function PayslipView({
  payslip,
}: {
  readonly payslip: PayslipOut;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  const handleOpen = async () => {
    setBusy(true);
    try {
      await openFile(payslip.document_id, 'Employee self-service payslip inspection');
    } catch (ex: unknown) {
      toast(ex instanceof ApiError ? ex.message : 'Unable to open signed payslip URL.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card
      title="Published Payslip"
      actions={
        <button type="button" className="btn sm primary" disabled={busy} onClick={() => void handleOpen()}>
          {busy ? 'Opening…' : 'Open Signed PDF'}
        </button>
      }
    >
      <KV
        rows={[
          ['Payslip ID', <span key="pid" className="mono sm">{payslip.payslip_id}</span>],
          ['Payroll Result ID', <span key="rid" className="mono sm">{payslip.payroll_result_id}</span>],
          ['Document ID', <span key="did" className="mono sm">{payslip.document_id}</span>],
          ['Published At', fdt(payslip.published_at)],
          ['Classification', <Pill key="sc" kind="warn">RESTRICTED_PAYROLL</Pill>],
        ]}
      />
    </Card>
  );
}

export function PayslipsList({
  payslips,
  onSelect,
}: {
  readonly payslips: readonly PayslipOut[];
  readonly onSelect?: (payslip: PayslipOut) => void;
}) {
  const toast = useToast();

  const handleDownload = async (docId: string) => {
    try {
      await openFile(docId, 'Self-service payslip download');
    } catch (ex: unknown) {
      toast(ex instanceof ApiError ? ex.message : 'Could not fetch payslip download link.');
    }
  };

  return (
    <Card title="My Published Payslips">
      <Table<PayslipOut>
        rows={[...payslips]}
        keyOf={(p) => p.payslip_id}
        empty="No published payslips yet."
        cols={[
          { h: 'Document ID', f: (p) => <span className="mono sm">{p.document_id}</span> },
          { h: 'Result ID', f: (p) => <span className="mono sm">{p.payroll_result_id}</span> },
          { h: 'Published', f: (p) => fdt(p.published_at) },
          {
            h: 'Actions',
            f: (p) => (
              <div className="inline">
                {onSelect && (
                  <button type="button" className="btn sm" onClick={() => onSelect(p)}>
                    View
                  </button>
                )}
                <button type="button" className="btn sm primary" onClick={() => void handleDownload(p.document_id)}>
                  Download
                </button>
              </div>
            ),
          },
        ]}
      />
    </Card>
  );
}
