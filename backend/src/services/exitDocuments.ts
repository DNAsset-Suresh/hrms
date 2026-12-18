import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { getSettings } from './settings.js';

export type ExitDocKind =
  | 'Resignation Letter'
  | 'Termination Letter'
  | 'Handover Confirmation'
  | 'Relieving Letter'
  | 'Experience Certificate'
  | 'F&F Settlement Statement';

const safeAscii = (s: unknown) =>
  String(s ?? '')
    .replace(/₹/g, 'INR ')
    .replace(/[—–]/g, '-')
    .replace(/[^\x20-\x7E\n]/g, ' ');

const fmtInrAscii = (paise: number) => {
  const neg = paise < 0;
  const r = Math.round(Math.abs(paise) / 100);
  return `${neg ? '-' : ''}INR ${r.toLocaleString('en-IN')}`;
};

const fmtDate = (d?: string) => {
  if (!d) return '-';
  const dt = new Date(`${d}T00:00:00Z`);
  if (Number.isNaN(dt.getTime())) return d;
  return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
};

function wrapLines(text: string, maxChars: number): string[] {
  const out: string[] = [];
  for (const para of safeAscii(text).split('\n')) {
    const words = para.trim().split(/\s+/).filter(Boolean);
    if (!words.length) {
      out.push('');
      continue;
    }
    let line = '';
    for (const w of words) {
      if ((line + ' ' + w).trim().length > maxChars) {
        if (line) out.push(line);
        line = w;
      } else {
        line = line ? `${line} ${w}` : w;
      }
    }
    if (line) out.push(line);
  }
  return out;
}

export async function generateExitDocumentPdf(
  docType: ExitDocKind,
  exitRec: any,
  emp: any,
  settlementData?: any,
): Promise<Buffer> {
  const settings = await getSettings();
  const company = safeAscii(settings.company || 'DNAsset');
  const address = safeAscii(settings.address || '');
  const pdfDoc = await PDFDocument.create();
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const bold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const page = pdfDoc.addPage([595.28, 841.89]); // A4
  const { width, height } = page.getSize();
  const margin = 50;
  let y = height - 55;

  const drawText = (txt: string, opts: { x?: number; size?: number; b?: boolean; color?: [number, number, number] } = {}) => {
    const x = opts.x ?? margin;
    const size = opts.size ?? 10.5;
    const f = opts.b ? bold : font;
    const c = opts.color ?? [0.12, 0.12, 0.12];
    page.drawText(safeAscii(txt), { x, y, size, font: f, color: rgb(c[0], c[1], c[2]) });
  };

  // Header
  drawText(company, { size: 16, b: true, color: [0.55, 0.39, 0.12] });
  y -= 15;
  if (address) {
    drawText(address, { size: 9, color: [0.45, 0.43, 0.4] });
    y -= 14;
  }
  page.drawLine({ start: { x: margin, y }, end: { x: width - margin, y }, thickness: 1, color: rgb(0.82, 0.8, 0.76) });
  y -= 24;

  drawText(docType.toUpperCase(), { size: 13, b: true });
  y -= 18;
  drawText(`Ref: ${exitRec.code}   |   Date: ${fmtDate(new Date().toISOString().slice(0, 10))}`, {
    size: 9.5,
    color: [0.4, 0.38, 0.35],
  });
  y -= 22;

  const empName = safeAscii(emp?.name || '-');
  const empCode = safeAscii(emp?.code || '-');
  const empDept = safeAscii(emp?.dept || '-');
  const empDesig = safeAscii(emp?.designation || 'Employee');
  const doj = fmtDate(emp?.doj);
  const lwd = fmtDate(exitRec.actualLwd || exitRec.lwd || exitRec.proposedLwd);

  const paragraphs: string[] = [];

  if (docType === 'Resignation Letter') {
    paragraphs.push(
      `Employee: ${empName} (${empCode})`,
      `Department: ${empDept} | Designation: ${empDesig}`,
      `Submission Date: ${fmtDate(exitRec.submittedOn)} | Proposed Last Working Day: ${fmtDate(exitRec.proposedLwd)}`,
      '',
      'To Human Resources,',
      `I hereby submit my resignation from the position of ${empDesig} at ${company}.`,
      `Reason stated: ${safeAscii(exitRec.reason)}`,
      exitRec.remarks ? `Additional remarks: ${safeAscii(exitRec.remarks)}` : '',
    );
  } else if (docType === 'Termination Letter') {
    paragraphs.push(
      `To: ${empName} (${empCode})`,
      `Department: ${empDept} | Designation: ${empDesig}`,
      '',
      `This letter serves as formal notice that your employment with ${company} is terminated effective ${lwd}.`,
      `Reason: ${safeAscii(exitRec.reason)}`,
      'Please complete all handover, asset return, and exit clearance formalities on or before your last working day.',
    );
  } else if (docType === 'Handover Confirmation') {
    paragraphs.push(
      `Employee: ${empName} (${empCode}) | Department: ${empDept}`,
      `Last Working Day: ${lwd}`,
      '',
      'Clearance Checklist Status:',
    );
    for (const t of exitRec.tasks || []) {
      const st = t.doneAt ? `Completed (${fmtDate(new Date(t.doneAt).toISOString().slice(0, 10))})` : t.status || 'Pending';
      paragraphs.push(`- [${t.department || t.owner || 'HR'}] ${safeAscii(t.title)}: ${st}${t.note ? ` - ${safeAscii(t.note)}` : ''}`);
    }
  } else if (docType === 'Relieving Letter') {
    paragraphs.push(
      `To Whomsoever It May Concern,`,
      '',
      `This is to certify that ${empName} (Employee ID: ${empCode}) was employed with ${company} as ${empDesig} in the ${empDept} department from ${doj} to ${lwd}.`,
      '',
      `${empName} has been relieved from duties at the close of business hours on ${lwd} following completion of separation and clearance formalities.`,
      '',
      `We wish ${empName} every success in future endeavours.`,
    );
  } else if (docType === 'Experience Certificate') {
    paragraphs.push(
      `TO WHOMSOEVER IT MAY CONCERN`,
      '',
      `This certifies that ${empName} (Employee ID: ${empCode}) worked with ${company} from ${doj} to ${lwd}.`,
      `At the time of separation, ${empName} held the designation of ${empDesig} in the ${empDept} department.`,
      '',
      `During their tenure with us, their conduct and performance were found to be professional and satisfactory.`,
      '',
      `We wish them all the best for their future career.`,
    );
  } else if (docType === 'F&F Settlement Statement') {
    const s = settlementData || exitRec.settlement || {};
    paragraphs.push(
      `Employee: ${empName} (${empCode}) | Dept: ${empDept} | Designation: ${empDesig}`,
      `Date of Joining: ${doj} | Last Working Day: ${fmtDate(s.lwd || exitRec.actualLwd || exitRec.lwd)}`,
      `Settlement Status: ${exitRec.status === 'Settled' ? 'Final (Settled)' : 'Preview'} | Payment Status: ${exitRec.settlementPayment?.status || 'Pending'}${exitRec.settlementPayment?.ref ? ` (Ref: ${exitRec.settlementPayment.ref})` : ''}`,
      '',
      'EARNINGS & CREDITS:',
      `  Pending Salary:                     ${fmtInrAscii(s.salaryPaise || 0)}`,
      `  Leave Encashment (${s.leaveEncashment?.elDays ?? 0} EL days):    ${fmtInrAscii(s.leaveEncashment?.amountPaise || 0)}`,
      `  Gratuity (${s.gratuity?.exactYears ?? 0} yrs):                 ${fmtInrAscii(s.gratuity?.amountPaise || 0)}`,
      `  Approved Unpaid Reimbursements:     ${fmtInrAscii(s.reimbursements?.amountPaise || 0)}`,
      `  Arrears:                            ${fmtInrAscii(s.adjustments?.arrearsPaise || 0)}`,
      `  Incentives:                         ${fmtInrAscii(s.adjustments?.incentivesPaise || 0)}`,
      '',
      'DEDUCTIONS & RECOVERIES:',
      `  Statutory Salary Deductions:        ${fmtInrAscii(-(s.salaryDeductionsPaise || 0))}`,
      `  Notice Recovery (${s.notice?.shortfallDays ?? 0} days):         ${fmtInrAscii(-(s.notice?.recoveryPaise || 0))}`,
      `  Advances & Loans Recovery:          ${fmtInrAscii(-(s.adjustments?.advancesLoansPaise || 0))}`,
      `  Asset Recovery:                     ${fmtInrAscii(-(s.adjustments?.assetRecoveryPaise || 0))}`,
      `  Other Adjustments:                  ${fmtInrAscii(s.adjustments?.otherAdjustmentsPaise || 0)}${s.adjustments?.otherAdjustmentsNote ? ` (${safeAscii(s.adjustments.otherAdjustmentsNote)})` : ''}`,
      '',
      `NET PAYABLE SETTLEMENT:               ${fmtInrAscii(s.netPaise || 0)}`,
    );
  }

  for (const block of paragraphs) {
    const wrapped = wrapLines(block, 84);
    if (!wrapped.length) {
      y -= 10;
      continue;
    }
    for (const line of wrapped) {
      if (y < 90) break;
      const isHeading = line.endsWith(':') || line.startsWith('NET PAYABLE') || line.startsWith('TO WHOMSOEVER');
      drawText(line, { size: 10.5, b: isHeading });
      y -= 15;
    }
  }

  y = Math.min(y - 24, 150);
  drawText(`For ${company}`, { size: 10.5, b: true });
  y -= 28;
  drawText('Authorised Signatory · Human Resources', { size: 9.5, color: [0.4, 0.38, 0.35] });

  const bytes = await pdfDoc.save();
  return Buffer.from(bytes);
}
