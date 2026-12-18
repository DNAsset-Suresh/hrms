import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { Async, FormFields, Modal, PageHead, Pill, Table, type Field } from '../components/ui';
import { AddFilterBar, resolveDateRange, type FilterValue } from '../components/AddFilter';
import { SetupLinkNotice } from '../features/accounts/SetupLinkNotice';
import { useMe } from '../hooks/auth';
import { useAction, useDialog, useGet } from '../hooks/data';
import { useEmployeeOptions, useSettings, useWorkLocationOptions } from '../hooks/options';
import { post, ApiError } from '../services/api';
import { fdate, inr } from '../services/format';

export interface ExtractedResumeData {
  sourceFile: string;
  name?: string;
  email?: string;
  phone?: string;
  gender?: string;
  dob?: string;
  state?: string;
  dept?: string;
  designation?: string;
  pan?: string;
  address?: string;
  skills?: string[];
  education?: string[];
  experience?: string[];
  ambiguities: string[];
  ocrRequired?: boolean;
  unreadablePages?: number[];
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

/** Extracts text from DOCX by reading word/document.xml from the PKZip archive without external libraries */
async function extractDocxText(file: File): Promise<string> {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  let offset = 0;
  while (offset + 30 <= bytes.length) {
    if (view.getUint32(offset, true) !== 0x04034b50) break;
    const method = view.getUint16(offset + 8, true);
    const compSize = view.getUint32(offset + 18, true);
    const fnLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    const fnBytes = bytes.subarray(offset + 30, offset + 30 + fnLen);
    const fn = new TextDecoder().decode(fnBytes);
    const dataStart = offset + 30 + fnLen + extraLen;
    if (fn === 'word/document.xml') {
      let xmlText = '';
      if (method === 0) {
        xmlText = new TextDecoder().decode(bytes.subarray(dataStart, dataStart + compSize));
      } else if (method === 8) {
        const ds = new DecompressionStream('deflate-raw');
        const writer = ds.writable.getWriter();
        writer.write(bytes.subarray(dataStart, dataStart + compSize));
        writer.close();
        const reader = ds.readable.getReader();
        const chunks: Uint8Array[] = [];
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
        }
        const total = chunks.reduce((acc, c) => acc + c.length, 0);
        const combined = new Uint8Array(total);
        let pos = 0;
        for (const c of chunks) {
          combined.set(c, pos);
          pos += c.length;
        }
        xmlText = new TextDecoder().decode(combined);
      }
      if (xmlText) {
        const textWithBreaks = xmlText.replace(/<\/w:p>/g, '\n').replace(/<[^>]+>/g, ' ');
        return decodeXmlEntities(textWithBreaks).replace(/[ \t]+/g, ' ').replace(/\n\s*\n/g, '\n').trim();
      }
    }
    if (compSize === 0) {
      offset = offset + 30 + fnLen + extraLen + 1;
      while (offset + 4 <= bytes.length && view.getUint32(offset, true) !== 0x04034b50) {
        offset++;
      }
    } else {
      offset = dataStart + compSize;
    }
  }
  return '';
}

/** Extracts text from PDF via backend import parser and detects scanned documents */
async function extractPdfText(file: File): Promise<{ text: string; ocrRequired: boolean; unreadablePages: number[] }> {
  const base64 = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result || '');
      const idx = res.indexOf('base64,');
      resolve(idx !== -1 ? res.slice(idx + 7) : res);
    };
    reader.onerror = () => reject(new Error('Failed to read PDF file.'));
    reader.readAsDataURL(file);
  });

  try {
    const res: any = await post('/admin/import/extract', {
      fileBase64: base64,
      filename: file.name,
      mimetype: 'application/pdf',
      module: 'employees',
    });

    const sheets = res.sheetsOrPages || [];
    const lines: string[] = [];
    for (const s of sheets) {
      for (const r of s.rows || []) {
        const vals = Object.values(r.values || {}).join(' ').trim();
        if (vals) lines.push(vals);
      }
    }
    const fullText = lines.join('\n');
    const unreadable = res.unreadablePages || [];
    const ocrRequired = Boolean((unreadable.length > 0 && !fullText.trim()) || res.incomplete || (unreadable.length > 0 && unreadable.length === sheets.length));
    return { text: fullText, ocrRequired, unreadablePages: unreadable };
  } catch {
    // If backend parsing fails or is unreachable, return graceful fallback
    return { text: '', ocrRequired: true, unreadablePages: [1] };
  }
}

export interface ExtractedFormResult {
  sourceFile: string;
  isTemplateForm: boolean;
  values: Record<string, any>;
  missingRequired: string[];
  notices: string[];
  fieldCount: number;
  resumeData?: ExtractedResumeData;
}

/** Parses date-of-birth string into YYYY-MM-DD */
function parseDobString(text: string): string | undefined {
  const m = text.match(/(?:DOB|Date\s+of\s+Birth|Birth\s+Date)\s*[:-]?\s*([0-9]{1,4}[/.-][0-9]{1,2}[/.-][0-9]{1,4})/i);
  if (!m) return undefined;
  return normalizeDateString(m[1]);
}

/** Normalizes date input from DD-MM-YYYY, DD/MM/YYYY, or YYYY-MM-DD into YYYY-MM-DD */
function normalizeDateString(val?: string): string | undefined {
  if (!val) return undefined;
  const s = val.trim().replace(/[/.]/g, '-');
  const parts = s.split('-');
  if (parts.length !== 3) return undefined;
  let y = 0, m = 0, d = 0;
  if (parts[0].length === 4) {
    y = +parts[0]; m = +parts[1]; d = +parts[2];
  } else if (parts[2].length === 4) {
    d = +parts[0]; m = +parts[1]; y = +parts[2];
  } else {
    return undefined;
  }
  if (y >= 1930 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31) {
    return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }
  return undefined;
}

/** Normalizes CTC input string containing commas, INR symbols, or decimals into an integer */
function normalizeCtcString(val?: string | number): number | undefined {
  if (val === undefined || val === null || val === '') return undefined;
  if (typeof val === 'number') return val >= 0 ? val : undefined;
  const match = String(val).replace(/,/g, '').match(/\d+(?:\.\d+)?/);
  if (!match) return undefined;
  const num = Math.round(Number(match[0]));
  return Number.isFinite(num) && num >= 0 ? num : undefined;
}

/** Normalizes phone number into Indian 10 digits */
function normalizePhoneString(val?: string): string | undefined {
  if (!val) return undefined;
  const cleaned = val.replace(/\D/g, '');
  const last10 = cleaned.slice(-10);
  if (/^[6-9]\d{9}$/.test(last10)) return last10;
  return cleaned || undefined;
}

/** Matches reporting manager label from PDF against existing employee options */
function matchManagerId(val: string | undefined, mgrOpts: [string, string][]): { id: string; warning?: string } {
  if (!val || val === 'No manager' || val === 'Select manager' || val.startsWith('Select')) return { id: '' };
  const trimmed = val.trim().toLowerCase();
  for (const [id, label] of mgrOpts) {
    if (!id) continue;
    const l = label.toLowerCase();
    if (l === trimmed || l.includes(trimmed) || trimmed.includes(l)) {
      return { id };
    }
  }
  return { id: '', warning: `Reporting manager "${val}" in PDF was not found in active employees. Left as "No manager".` };
}

/** Matches department from PDF against active departments in settings */
function matchDepartment(val: string | undefined, departments: string[]): { dept?: string; warning?: string } {
  if (!val || val.startsWith('Select')) return {};
  const trimmed = val.trim().toLowerCase();
  for (const d of departments) {
    if (d.toLowerCase() === trimmed) return { dept: d };
  }
  return { warning: `Department "${val}" in PDF is not an active company department.` };
}

/** Matches work state from PDF against active work states */
function matchWorkState(val: string | undefined, workStates: string[]): string | undefined {
  if (!val || val.startsWith('Select')) return undefined;
  const trimmed = val.trim().toLowerCase();
  for (const st of workStates) {
    if (st.toLowerCase() === trimmed) return st;
  }
  return undefined;
}

/** Matches gender string from PDF */
function matchGender(val: string | undefined): string | undefined {
  if (!val || val.startsWith('Select')) return undefined;
  const lower = val.trim().toLowerCase();
  if (lower === 'male') return 'Male';
  if (lower === 'female') return 'Female';
  if (lower === 'non-binary') return 'Non-binary';
  if (lower === 'prefer not to say') return 'Prefer not to say';
  return undefined;
}

/** Enforces role security: PDFs cannot self-assign manager or HR admin */
function matchRole(val: string | undefined): { role: 'employee' | 'manager' | 'hr'; notice?: string } {
  if (!val) return { role: 'employee' };
  const lower = val.trim().toLowerCase();
  if (lower === 'manager' || lower === 'hr' || lower.includes('admin')) {
    return {
      role: 'employee',
      notice: `Application role in PDF was "${val}". For security, role defaults to "Employee"; an authorized HR admin may adjust it below.`,
    };
  }
  return { role: 'employee' };
}

/** Generates a real fillable AcroForm PDF template matching the application layout */
export async function generateEmployeeTemplatePdf(settings: any, mgrOpts: [string, string][]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595.28, 841.89]); // A4 portrait
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const fontBold = await doc.embedFont(StandardFonts.HelveticaBold);
  const form = doc.getForm();

  // Header
  page.drawText('DNAsset HRMS', { x: 50, y: 805, size: 18, font: fontBold, color: rgb(0.12, 0.12, 0.12) });
  page.drawText('Employee Details Form (Fillable PDF Template)', { x: 50, y: 788, size: 12, font: fontBold, color: rgb(0.2, 0.2, 0.2) });
  page.drawText('Instructions: Fill in a PDF viewer (Adobe Acrobat, Chrome, Edge), save the completed PDF, then upload to HRMS.', { x: 50, y: 772, size: 8.5, font, color: rgb(0.4, 0.4, 0.4) });

  page.drawLine({ start: { x: 50, y: 760 }, end: { x: 545, y: 760 }, thickness: 1, color: rgb(0.85, 0.85, 0.85) });

  const col1X = 50;
  const col2X = 310;
  const colW = 235;
  const rowH = 22;

  const deptOptions = ['Select department', ...(settings?.departments || ['Engineering', 'Sales', 'Human Resources', 'Finance', 'Administration'])];
  const stateOptions = ['Select state', ...(settings?.workStates || ['Karnataka', 'Maharashtra', 'Tamil Nadu', 'West Bengal', 'Telangana', 'Gujarat', 'Delhi', 'Haryana', 'Uttar Pradesh'])];
  const managerLabels = ['No manager', ...mgrOpts.map(([, l]) => l).filter((l) => l && l !== 'No manager')];
  const genderOptions = ['Select gender', 'Female', 'Male', 'Non-binary', 'Prefer not to say'];
  const roleOptions = ['Employee', 'Manager', 'HR admin'];

  const rows = [
    {
      c1: { id: 'full_name', l: 'Full name', req: true, t: 'text' },
      c2: { id: 'work_email', l: 'Work email', req: true, t: 'text' },
    },
    {
      c1: { id: 'mobile', l: 'Mobile', ph: '10 digits, starts 6–9', t: 'text' },
      c2: { id: 'gender', l: 'Gender', t: 'select', o: genderOptions },
    },
    {
      c1: { id: 'date_of_birth', l: 'Date of birth', ph: 'DD-MM-YYYY', t: 'text' },
      c2: { id: 'date_of_joining', l: 'Date of joining', req: true, ph: 'DD-MM-YYYY', t: 'text' },
    },
    {
      c1: { id: 'department', l: 'Department', t: 'select', o: deptOptions },
      c2: { id: 'designation', l: 'Designation', req: true, t: 'text' },
    },
    {
      c1: { id: 'reporting_manager', l: 'Reporting manager', t: 'select', o: managerLabels },
      c2: { id: 'application_role', l: 'Application role', t: 'select', o: roleOptions },
    },
    {
      c1: { id: 'work_state', l: 'Work state (for PT)', t: 'select', o: stateOptions },
      c2: { id: 'annual_ctc', l: 'Annual CTC (INR)', req: true, ph: 'Annual gross amount in rupees', t: 'text' },
    },
    {
      c1: { id: 'pan', l: 'PAN', ph: 'ABCDE1234F', t: 'text' },
      c2: { id: 'uan', l: 'UAN', ph: '12 digits', t: 'text' },
    },
    {
      c1: { id: 'esic', l: 'ESI IP number', ph: '10 digits', t: 'text' },
      c2: { id: 'bank_account', l: 'Bank account number', ph: '9–18 digits', t: 'text' },
    },
    {
      c1: { id: 'ifsc', l: 'IFSC', ph: 'HDFC0001234', t: 'text' },
      c2: { id: 'address', l: 'Address', t: 'text' },
    },
  ];

  let curY = 730;
  for (const r of rows) {
    page.drawText(r.c1.l + (r.c1.req ? ' *' : ''), {
      x: col1X,
      y: curY + 6,
      size: 9,
      font: fontBold,
      color: r.c1.req ? rgb(0.75, 0.15, 0.15) : rgb(0.2, 0.2, 0.2),
    });
    if (r.c1.t === 'select') {
      const dd = form.createDropdown(r.c1.id);
      dd.addOptions(r.c1.o || []);
      dd.select(r.c1.o?.[0] || '');
      dd.addToPage(page, { x: col1X, y: curY - rowH, width: colW, height: rowH, borderWidth: 1, borderColor: rgb(0.75, 0.75, 0.75) });
    } else {
      const tf = form.createTextField(r.c1.id);
      tf.addToPage(page, { x: col1X, y: curY - rowH, width: colW, height: rowH, borderWidth: 1, borderColor: rgb(0.75, 0.75, 0.75) });
    }

    page.drawText(r.c2.l + (r.c2.req ? ' *' : ''), {
      x: col2X,
      y: curY + 6,
      size: 9,
      font: fontBold,
      color: r.c2.req ? rgb(0.75, 0.15, 0.15) : rgb(0.2, 0.2, 0.2),
    });
    if (r.c2.t === 'select') {
      const dd = form.createDropdown(r.c2.id);
      dd.addOptions(r.c2.o || []);
      dd.select(r.c2.o?.[0] || '');
      dd.addToPage(page, { x: col2X, y: curY - rowH, width: colW, height: rowH, borderWidth: 1, borderColor: rgb(0.75, 0.75, 0.75) });
    } else {
      const tf = form.createTextField(r.c2.id);
      tf.addToPage(page, { x: col2X, y: curY - rowH, width: colW, height: rowH, borderWidth: 1, borderColor: rgb(0.75, 0.75, 0.75) });
    }

    curY -= 48;
  }

  page.drawText('Template ID: DNAsset_Employee_Template_v1.0 • Save after editing and upload to Add Employee modal.', {
    x: 50,
    y: 35,
    size: 8,
    font,
    color: rgb(0.5, 0.5, 0.5),
  });

  return doc.save();
}

/** Triggers browser download of the fillable employee details PDF template */
export async function downloadEmployeeTemplate(settings: any, mgrOpts: [string, string][]) {
  const bytes = await generateEmployeeTemplatePdf(settings, mgrOpts);
  const blob = new Blob([bytes.buffer as ArrayBuffer], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'DNAsset_Employee_Details_Template.pdf';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/** Extracts field values from an uploaded PDF template or general resume */
export async function extractPdfFormOrResume(
  file: File,
  settings: any,
  mgrOpts: [string, string][]
): Promise<ExtractedFormResult> {
  const buffer = await file.arrayBuffer();
  let doc: PDFDocument | null = null;
  try {
    doc = await PDFDocument.load(buffer, { ignoreEncryption: true });
  } catch (_err) {
    void _err;
    throw new Error('Could not open or decrypt the PDF file. Please ensure it is not password-protected or corrupted.');
  }

  const form = doc.getForm();
  let fields: any[] = [];
  try {
    fields = form.getFields();
  } catch (_err) {
    void _err;
    fields = [];
  }

  if (fields.length > 0) {
    const getVal = (name: string): string | undefined => {
      try {
        const f = form.getField(name);
        if ('getText' in f) {
          const t = (f as any).getText();
          return typeof t === 'string' ? t.trim() : undefined;
        }
        if ('getSelected' in f) {
          const s = (f as any).getSelected();
          return Array.isArray(s) && s[0] ? String(s[0]).trim() : undefined;
        }
      } catch (_err) {
        void _err;
      }
      return undefined;
    };

    const notices: string[] = [];
    const values: Record<string, any> = {};

    const rawName = getVal('full_name') || getVal('name');
    if (rawName) values.name = rawName;

    const rawEmail = getVal('work_email') || getVal('email');
    if (rawEmail) values.email = rawEmail.toLowerCase();

    const rawMobile = getVal('mobile') || getVal('phone');
    const phone = normalizePhoneString(rawMobile);
    if (phone) values.phone = phone;

    const rawGender = getVal('gender');
    const gender = matchGender(rawGender);
    if (gender) values.gender = gender;

    const rawDob = getVal('date_of_birth') || getVal('dob');
    const dob = normalizeDateString(rawDob);
    if (dob) values.dob = dob;

    const rawDoj = getVal('date_of_joining') || getVal('doj');
    const doj = normalizeDateString(rawDoj);
    if (doj) values.doj = doj;

    const rawDept = getVal('department') || getVal('dept');
    const { dept, warning: deptWarn } = matchDepartment(rawDept, settings?.departments || []);
    if (dept) values.dept = dept;
    if (deptWarn) notices.push(deptWarn);

    const rawDesig = getVal('designation');
    if (rawDesig) values.designation = rawDesig;

    const rawMgr = getVal('reporting_manager') || getVal('manager');
    const { id: mgrId, warning: mgrWarn } = matchManagerId(rawMgr, mgrOpts);
    values.managerId = mgrId;
    if (mgrWarn) notices.push(mgrWarn);

    const rawRole = getVal('application_role') || getVal('role');
    const { role, notice: roleNotice } = matchRole(rawRole);
    values.role = role;
    if (roleNotice) notices.push(roleNotice);

    const rawState = getVal('work_state') || getVal('state');
    const st = matchWorkState(rawState, settings?.workStates || []);
    if (st) values.state = st;

    const rawCtc = getVal('annual_ctc') || getVal('ctc');
    const ctc = normalizeCtcString(rawCtc);
    if (ctc !== undefined) values.ctc = ctc;

    const rawPan = getVal('pan');
    if (rawPan) values.pan = rawPan.toUpperCase();
    const rawUan = getVal('uan');
    if (rawUan) values.uan = rawUan;
    const rawEsic = getVal('esic');
    if (rawEsic) values.esic = rawEsic;
    const rawBank = getVal('bank_account') || getVal('bankAccount');
    if (rawBank) values.bankAccount = rawBank;
    const rawIfsc = getVal('ifsc');
    if (rawIfsc) values.ifsc = rawIfsc.toUpperCase();
    const rawAddress = getVal('address');
    if (rawAddress) values.address = rawAddress;

    const requiredSpecs = [
      { k: 'name', l: 'Full name' },
      { k: 'email', l: 'Work email' },
      { k: 'doj', l: 'Date of joining' },
      { k: 'designation', l: 'Designation' },
      { k: 'ctc', l: 'Annual CTC' },
    ];
    const missingRequired = requiredSpecs.filter((f) => !values[f.k]).map((f) => f.l);
    const fieldCount = Object.keys(values).filter((k) => values[k] !== undefined && values[k] !== '').length;

    return {
      sourceFile: file.name,
      isTemplateForm: true,
      values,
      missingRequired,
      notices,
      fieldCount,
    };
  }

  // Fallback: No form fields (flattened PDF or general resume)
  const pdfTextRes = await extractPdfText(file);
  const text = pdfTextRes.text;
  if (!text.trim() || pdfTextRes.ocrRequired) {
    return {
      sourceFile: file.name,
      isTemplateForm: false,
      values: {},
      missingRequired: ['Full name', 'Work email', 'Date of joining', 'Designation', 'Annual CTC'],
      notices: [
        'Automatic extraction is unavailable because this document contains no text layer or form fields. Scanned documents require OCR; please enter details manually.',
      ],
      fieldCount: 0,
    };
  }

  const parsedResume = parseResumeText(text, file.name, settings?.workStates || [], settings?.departments || []);
  const values: Record<string, any> = {
    name: parsedResume.name,
    email: parsedResume.email,
    phone: parsedResume.phone,
    gender: parsedResume.gender,
    dob: parsedResume.dob,
    state: parsedResume.state,
    dept: parsedResume.dept,
    designation: parsedResume.designation,
    pan: parsedResume.pan,
  };

  const dojMatch = text.match(/(?:Date\s+of\s+joining|Joining\s+Date)\s*[:-]\s*([0-9]{1,4}[/.-][0-9]{1,2}[/.-][0-9]{1,4})/i);
  if (dojMatch) {
    const doj = normalizeDateString(dojMatch[1]);
    if (doj) values.doj = doj;
  }
  const ctcMatch = text.match(/(?:Annual\s+CTC|CTC|Salary)\s*[:-]\s*([^\n,]+)/i);
  if (ctcMatch) {
    const ctc = normalizeCtcString(ctcMatch[1]);
    if (ctc !== undefined) values.ctc = ctc;
  }

  const fieldCount = Object.keys(values).filter((k) => values[k] !== undefined && values[k] !== '').length;

  return {
    sourceFile: file.name,
    isTemplateForm: false,
    values,
    missingRequired: [],
    notices: parsedResume.ambiguities,
    fieldCount,
    resumeData: parsedResume,
  };
}

/** Extracts candidate facts while strictly respecting negative constraints (never invent salary, doj, or IDs) */
export function parseResumeText(
  text: string,
  filename: string,
  workStates: string[] = [],
  departments: string[] = []
): ExtractedResumeData {
  const ambiguities: string[] = [];
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  // 1. Candidate Full Name
  let name: string | undefined;
  const explicitName = text.match(/(?:Full\s*Name|Candidate\s*Name|Name)\s*[:-]\s*([A-Za-z\s.'-]{2,60})/i);
  if (explicitName && explicitName[1]) {
    name = explicitName[1].trim();
  } else {
    for (let i = 0; i < Math.min(8, lines.length); i++) {
      const line = lines[i];
      if (/resume|curriculum|vitae|email|http|www|github|linkedin|phone|mobile|tel:|\d/i.test(line)) continue;
      if (/^[A-Za-z][A-Za-z.'-]+(?:\s+[A-Za-z][A-Za-z.'-]+){1,3}$/.test(line) && line.length <= 50) {
        name = line;
        break;
      }
    }
  }

  // 2. Email addresses
  const emailMatches = Array.from(new Set(text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || []));
  let email: string | undefined;
  if (emailMatches.length === 1) {
    email = emailMatches[0].toLowerCase();
  } else if (emailMatches.length > 1) {
    email = emailMatches[0].toLowerCase();
    ambiguities.push(`Multiple email addresses found (${emailMatches.join(', ')}). Using ${email}.`);
  }

  // 3. Mobile phone numbers (Indian 10-digit)
  const phoneMatches = Array.from(
    new Set(
      (text.match(/(?:(?:\+91|91|0)?[ -]?)?([6-9]\d{4}[ -]?\d{5}|[6-9]\d{9})\b/g) || []).map((p) =>
        p.replace(/[\s-]/g, '').slice(-10)
      )
    )
  );
  let phone: string | undefined;
  if (phoneMatches.length === 1) {
    phone = phoneMatches[0];
  } else if (phoneMatches.length > 1) {
    phone = phoneMatches[0];
    ambiguities.push(`Multiple mobile numbers found (${phoneMatches.join(', ')}). Using ${phone}.`);
  }

  // 4. PAN number
  const panMatch = text.match(/\b([A-Z]{5}[0-9]{4}[A-Z])\b/);
  const pan = panMatch ? panMatch[1] : undefined;

  // 5. Date of birth
  const dob = parseDobString(text);

  // 6. Gender
  let gender: string | undefined;
  const genderMatch = text.match(/(?:Gender|Sex)\s*[:-]?\s*(Male|Female|Non-binary|Prefer not to say)/i);
  if (genderMatch) {
    const g = genderMatch[1].toLowerCase();
    if (g === 'male') gender = 'Male';
    else if (g === 'female') gender = 'Female';
    else if (g === 'non-binary') gender = 'Non-binary';
  }

  // 7. Work State
  let state: string | undefined;
  for (const st of workStates) {
    if (new RegExp(`\\b${st}\\b`, 'i').test(text)) {
      state = st;
      break;
    }
  }
  if (!state) {
    if (/\b(?:Chennai|Coimbatore|Madurai)\b/i.test(text)) state = 'Tamil Nadu';
    else if (/\b(?:Bangalore|Bengaluru|Mysore)\b/i.test(text)) state = 'Karnataka';
    else if (/\b(?:Mumbai|Pune|Nagpur)\b/i.test(text)) state = 'Maharashtra';
    else if (/\b(?:Hyderabad)\b/i.test(text)) state = 'Telangana';
    else if (/\b(?:Kolkata)\b/i.test(text)) state = 'West Bengal';
    else if (/\b(?:Delhi|New Delhi)\b/i.test(text)) state = 'Delhi';
  }

  // 8. Department
  let dept: string | undefined;
  for (const d of departments) {
    if (new RegExp(`\\b${d}\\b`, 'i').test(text)) {
      dept = d;
      break;
    }
  }

  // 9. Designation / Job Title
  let designation: string | undefined;
  const desigMatch = text.match(/(?:Designation|Current Role|Job Title|Role)\s*[:-]\s*([^\n,;]{2,60})/i);
  if (desigMatch && desigMatch[1]) {
    designation = desigMatch[1].trim();
  }

  // 10. Education, Skills, and Experience notes
  const skills: string[] = [];
  const skMatch = text.match(/(?:Skills|Technical Skills|Competencies)\s*[:-]([^\n]+)/i);
  if (skMatch && skMatch[1]) {
    skills.push(...skMatch[1].split(/[,|•]/).map((s) => s.trim()).filter(Boolean));
  }

  const education: string[] = [];
  for (const line of lines) {
    if (/\b(?:B\.E\.|B\.Tech|M\.Tech|B\.Sc|M\.Sc|BCA|MCA|MBA|Bachelor|Master|Diploma|University|College)\b/i.test(line)) {
      if (education.length < 3) education.push(line);
    }
  }

  const experience: string[] = [];
  for (const line of lines) {
    if (/\b(?:Engineer|Developer|Manager|Consultant|Specialist|Analyst|Lead|Executive)\b/i.test(line) && /\b(?:at|in|from|20\d\d)\b/i.test(line)) {
      if (experience.length < 3) experience.push(line);
    }
  }

  return {
    sourceFile: filename,
    name,
    email,
    phone,
    gender,
    dob,
    state,
    dept,
    designation,
    pan,
    skills: skills.length ? skills : undefined,
    education: education.length ? education : undefined,
    experience: experience.length ? experience : undefined,
    ambiguities,
  };
}

export function employeeFields(settings: any, mgrOpts: [string, string][], create: boolean, workLocOpts: [string, string][] = [['', 'None']]): Field[] {
  return [
    { n: 'name', l: 'Full name', req: true },
    { n: 'email', l: 'Work email', t: 'email', req: true },
    { n: 'phone', l: 'Mobile', ph: '10 digits, starts 6–9' },
    { n: 'gender', l: 'Gender', t: 'select', o: ['', 'Female', 'Male', 'Non-binary', 'Prefer not to say'] },
    { n: 'dob', l: 'Date of birth', t: 'date' },
    ...(create ? [{ n: 'doj', l: 'Date of joining', t: 'date', req: true } as Field] : []),
    { n: 'dept', l: 'Department', t: 'select', o: settings?.departments || [] },
    { n: 'designation', l: 'Designation', req: true },
    { n: 'employmentType', l: 'Employment type', t: 'select', o: ['Full-Time', 'Part-Time', 'Contract', 'Intern'] },
    { n: 'status', l: 'Employment status', t: 'select', o: create ? ['Active', 'On Probation'] : ['Active', 'On Probation', 'Notice Period', 'Notice', 'Resigned', 'Inactive'] },
    { n: 'probationMonths', l: 'Probation period (months)', t: 'number', min: 0, max: 36 },
    ...(create ? [] : [{ n: 'probationEndDate', l: 'Probation end date', t: 'date' } as Field, { n: 'confirmationDate', l: 'Confirmation date', t: 'date' } as Field]),
    { n: 'managerId', l: 'Reporting manager', t: 'select', o: mgrOpts },
    { n: 'role', l: 'Application role', t: 'select', o: [['employee', 'Employee'], ['manager', 'Manager'], ['hr', 'HR admin']] },
    { n: 'state', l: 'Work state (for PT)', t: 'select', o: settings?.workStates || [] },
    { n: 'workLocationId', l: 'Work location (GPS geofence)', t: 'select', o: workLocOpts },
    ...(create ? [{ n: 'ctc', l: 'Annual CTC (₹)', t: 'number', min: 0, step: 1000, req: true, help: 'Later changes go through Compensation → revisions.' } as Field] : []),
    { n: 'pan', l: 'PAN', ph: 'ABCDE1234F', uppercaseAlnum: true, maxLength: 10 },
    { n: 'uan', l: 'UAN', ph: '12 digits' },
    { n: 'esic', l: 'ESI IP number', ph: '10 digits, if ESI applies' },
    { n: 'bankAccount', l: 'Bank account number', ph: '9–18 digits' },
    { n: 'ifsc', l: 'IFSC', ph: 'HDFC0001234', uppercaseAlnum: true, maxLength: 11 },
    { n: 'address', l: 'Address', t: 'textarea' },
  ];
}

export function AddEmployeeModal({
  onClose,
  onCreated,
  settings,
  mgrOpts,
  workLocOpts,
  defaultRole = 'employee',
  title,
}: {
  onClose: () => void;
  onCreated: (setupUrl: string) => void;
  settings: any;
  mgrOpts: [string, string][];
  workLocOpts: [string, string][];
  defaultRole?: 'employee' | 'manager' | 'hr';
  title?: string;
}) {
  const [values, setValues] = useState<Record<string, any>>(() => ({
    role: defaultRole,
    employmentType: 'Full-Time',
    status: 'Active',
    probationMonths: 6,
    createLogin: true,
    state: settings?.workStates?.[0] || 'Karnataka',
    dept: defaultRole === 'hr' && settings?.departments?.includes('Human Resources') ? 'Human Resources' : (settings?.departments?.[0] || 'Engineering'),
    managerId: '',
    workLocationId: '',
  }));
  const [extracting, setExtracting] = useState(false);
  const [extractProgress, setExtractProgress] = useState('');
  const [extractError, setExtractError] = useState('');
  const [extractedResult, setExtractedResult] = useState<ExtractedFormResult | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const manualEdits = useRef<Set<string>>(new Set());
  const reqSeq = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const act = useAction();

  const fields = employeeFields(settings, mgrOpts, true, workLocOpts);

  const setField = (n: string, v: any) => {
    manualEdits.current.add(n);
    setValues((prev) => ({ ...prev, [n]: v }));
  };

  const applyExtractedValues = (dataValues: Record<string, any>, overwriteManual: boolean) => {
    setValues((prev) => {
      const next = { ...prev };
      for (const [k, val] of Object.entries(dataValues)) {
        if (val !== undefined && val !== '') {
          if (overwriteManual || !manualEdits.current.has(k) || !next[k]) {
            next[k] = val;
          }
        }
      }
      return next;
    });
  };

  const handleFileUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    e.target.value = '';
    const seq = ++reqSeq.current;
    setExtractError('');
    setErr('');

    if (file.size > 5 * 1024 * 1024) {
      setExtractError('File exceeds maximum size of 5 MB.');
      return;
    }

    const ext = file.name.split('.').pop()?.toLowerCase() || '';
    if (!['pdf', 'docx', 'doc', 'txt'].includes(ext)) {
      setExtractError(`Unsupported format ".${ext}". Please upload a .pdf, .docx, or .txt file.`);
      return;
    }

    setExtracting(true);
    setExtractProgress(`Reading and extracting ${file.name}…`);

    try {
      let result: ExtractedFormResult;

      if (ext === 'pdf') {
        result = await extractPdfFormOrResume(file, settings, mgrOpts);
      } else if (ext === 'docx') {
        const text = await extractDocxText(file);
        if (!text.trim()) {
          throw new Error('Could not read readable text from the DOCX file. The document may be empty or encrypted.');
        }
        const parsed = parseResumeText(text, file.name, settings?.workStates || [], settings?.departments || []);
        result = {
          sourceFile: file.name,
          isTemplateForm: false,
          values: {
            name: parsed.name,
            email: parsed.email,
            phone: parsed.phone,
            gender: parsed.gender,
            dob: parsed.dob,
            state: parsed.state,
            dept: parsed.dept,
            designation: parsed.designation,
            pan: parsed.pan,
          },
          missingRequired: [],
          notices: parsed.ambiguities,
          fieldCount: [parsed.name, parsed.email, parsed.phone, parsed.gender, parsed.dob, parsed.state, parsed.dept, parsed.designation, parsed.pan].filter(Boolean).length,
          resumeData: parsed,
        };
      } else {
        const text = await file.text();
        const parsed = parseResumeText(text, file.name, settings?.workStates || [], settings?.departments || []);
        result = {
          sourceFile: file.name,
          isTemplateForm: false,
          values: {
            name: parsed.name,
            email: parsed.email,
            phone: parsed.phone,
            gender: parsed.gender,
            dob: parsed.dob,
            state: parsed.state,
            dept: parsed.dept,
            designation: parsed.designation,
            pan: parsed.pan,
          },
          missingRequired: [],
          notices: parsed.ambiguities,
          fieldCount: [parsed.name, parsed.email, parsed.phone, parsed.gender, parsed.dob, parsed.state, parsed.dept, parsed.designation, parsed.pan].filter(Boolean).length,
          resumeData: parsed,
        };
      }

      if (reqSeq.current !== seq) return;

      setExtractedResult(result);
      applyExtractedValues(result.values, false);

      if (result.fieldCount === 0 && result.notices.length > 0) {
        setExtractError(result.notices[0]);
      }
    } catch (ex: any) {
      if (reqSeq.current === seq) {
        const raw = ex instanceof ApiError || ex instanceof Error ? ex.message : 'Failed to extract details from file.';
        const msg = raw === 'Something went wrong. Please try again.'
          ? 'Automatic extraction is unavailable for this file structure. Please enter employee details manually below.'
          : raw;
        setExtractError(msg);
      }
    } finally {
      if (reqSeq.current === seq) {
        setExtracting(false);
        setExtractProgress('');
      }
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const missing = fields.find((f) => f.req && (values[f.n] === undefined || values[f.n] === '' || values[f.n] === null));
    if (missing) {
      setErr(`${missing.l} is required.`);
      return;
    }
    setBusy(true);
    setErr('');
    try {
      const payload = {
        ...values,
        probationMonths:
          values.probationMonths !== undefined && values.probationMonths !== '' && values.probationMonths !== null
            ? Number(values.probationMonths)
            : undefined,
      };
      const res: any = await act(() => post('/employees', payload), 'Employee created');
      if (res.setupUrl) onCreated(res.setupUrl);
      onClose();
    } catch (ex: any) {
      setErr(ex instanceof ApiError || ex instanceof Error ? ex.message : 'Could not create employee. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const modalTitle =
    title ||
    (defaultRole === 'manager'
      ? 'Add manager'
      : defaultRole === 'hr'
        ? 'Add HR admin'
        : 'Add employee');

  return (
    <Modal title={modalTitle} onClose={onClose} wide>
      <form className="grid-form" noValidate onSubmit={handleSubmit}>
        <div className="full">

        </div>

        {/* Fillable PDF & Resume actions card */}
        <div className="card full" style={{ background: 'var(--sunk)', padding: '14px', border: '1px dashed var(--line-2)' }}>
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
            <div>
              <b>Employee Details PDF Template & Autofill</b>

            </div>
            <div className="row" style={{ gap: '8px' }}>
              <button
                type="button"
                className="btn sm"
                disabled={extracting || busy}
                onClick={() => downloadEmployeeTemplate(settings, mgrOpts)}
                title="Download blank fillable AcroForm PDF"
              >
                Download Employee Details PDF
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".pdf,.docx,.doc,.txt"
                style={{ display: 'none' }}
                onChange={handleFileUpload}
                disabled={extracting || busy}
              />
              <button
                type="button"
                className="btn sm primary"
                disabled={extracting || busy}
                onClick={() => fileInputRef.current?.click()}
              >
                {extracting ? 'Processing…' : 'Upload filled PDF / resume'}
              </button>
            </div>
          </div>

          {extracting && (
            <div className="pill info" style={{ marginTop: '8px' }}>
              {extractProgress || 'Processing document…'}
            </div>
          )}

          {extractError && (
            <div className="alert warn" role="alert" style={{ marginTop: '8px' }}>
              <b>Notice:</b> {extractError}
            </div>
          )}

          {extractedResult && (
            <div style={{ marginTop: '10px', display: 'grid', gap: '8px' }}>
              <div className="row" style={{ alignItems: 'center', justifyContent: 'space-between' }}>
                <span className="sm">
                  <b>{extractedResult.isTemplateForm ? 'Filled PDF Template' : 'Extracted Document'}:</b> {extractedResult.sourceFile}{' '}
                  <span className="pill good" style={{ marginLeft: '6px' }}>{extractedResult.fieldCount} fields autofilled</span>
                </span>
                <button
                  type="button"
                  className="btn ghost sm"
                  onClick={() => applyExtractedValues(extractedResult.values, true)}
                >
                  Overwrite manual entries with extracted data
                </button>
              </div>

              {extractedResult.missingRequired.length > 0 && (
                <div className="alert warn sm" style={{ padding: '8px 10px' }}>
                  <b>Missing required fields in PDF:</b> {extractedResult.missingRequired.join(', ')}. Please complete them below before saving.
                </div>
              )}

              {extractedResult.notices.length > 0 && (
                <div className="alert info sm" style={{ padding: '8px 10px' }}>
                  <b>Review notices:</b>
                  <ul style={{ margin: '4px 0 0', paddingLeft: '18px' }}>
                    {extractedResult.notices.map((n, i) => (
                      <li key={i}>{n}</li>
                    ))}
                  </ul>
                </div>
              )}

              {extractedResult.resumeData && (extractedResult.resumeData.skills || extractedResult.resumeData.education || extractedResult.resumeData.experience) && (
                <div className="kcard" style={{ fontSize: '0.8rem', background: 'var(--panel)' }}>
                  {extractedResult.resumeData.skills && (
                    <div><b>Skills:</b> {extractedResult.resumeData.skills.join(', ')}</div>
                  )}
                  {extractedResult.resumeData.education && (
                    <div><b>Education:</b> {extractedResult.resumeData.education.join(' • ')}</div>
                  )}
                  {extractedResult.resumeData.experience && (
                    <div><b>Experience:</b> {extractedResult.resumeData.experience.join(' • ')}</div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        <FormFields fields={fields} values={values} set={setField} />

        <label className="full" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <input
            type="checkbox"
            checked={values.createLogin !== false}
            onChange={(e) => setField('createLogin', e.target.checked)}
          />
          <span>Create login account now (uncheck to create an employee record without login access and activate later)</span>
        </label>

        {err && <div className="form-err full" role="alert">{err}</div>}

        <div className="dlg-actions full">
          <button type="button" className="btn ghost" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn primary" type="submit" disabled={busy || extracting}>{busy ? 'Saving…' : 'Create employee'}</button>
        </div>
      </form>
    </Modal>
  );
}

export function Employees() {
  const me = useMe();
  const [q, setQ] = useState('');
  const [dept, setDept] = useState('');
  const [status, setStatus] = useState('Current');
  const [employmentType, setEmploymentType] = useState('');
  const [workLocationId, setWorkLocationId] = useState('');
  const [managerId, setManagerId] = useState('');
  const [loginAccess, setLoginAccess] = useState('');
  const [dojFrom, setDojFrom] = useState('');
  const [dojTo, setDojTo] = useState('');
  const [filterVal, setFilterVal] = useState<FilterValue>({ statuses: ['Current'] });
  const [page, setPage] = useState(1);
  const settings = useSettings();
  const { opts } = useEmployeeOptions(me.user.role === 'hr');
  const { opts: workLocOpts } = useWorkLocationOptions(me.user.role === 'hr');
  const queryUrl =
    `/employees?page=${page}&limit=25&status=${status}` +
    `${dept ? `&dept=${encodeURIComponent(dept)}` : ''}` +
    `${employmentType ? `&employmentType=${encodeURIComponent(employmentType)}` : ''}` +
    `${workLocationId ? `&workLocationId=${encodeURIComponent(workLocationId)}` : ''}` +
    `${managerId ? `&managerId=${encodeURIComponent(managerId)}` : ''}` +
    `${loginAccess ? `&loginAccess=${encodeURIComponent(loginAccess)}` : ''}` +
    `${dojFrom ? `&dojFrom=${encodeURIComponent(dojFrom)}` : ''}` +
    `${dojTo ? `&dojTo=${encodeURIComponent(dojTo)}` : ''}` +
    `${q ? `&q=${encodeURIComponent(q)}` : ''}`;
  const list = useGet<any>(queryUrl);
  const [dlg, open, close] = useDialog<any>();
  const [link, setLink] = useState('');
  const [sp, setSp] = useSearchParams();
  useEffect(() => {
    if (sp.get('add') === '1' && me.user.role === 'hr') {
      open({ kind: 'add' });
      setSp({}, { replace: true });
    }
  }, [sp, setSp, me.user.role, open]);

  const resetFilters = () => {
    setQ('');
    setDept('');
    setStatus('Current');
    setEmploymentType('');
    setWorkLocationId('');
    setManagerId('');
    setLoginAccess('');
    setDojFrom('');
    setDojTo('');
    setPage(1);
  };

  return (
    <>
      <PageHead
        title="Employee List"
        desc={me.user.role === 'hr' ? '' : ''}
        actions={
          <div className="row">
            <Link className="btn" to="/employees/profiles">Employee Profiles</Link>
            {me.user.role === 'hr' && <button className="btn primary" onClick={() => open({ kind: 'add' })}>Add Candidate</button>}
          </div>
        }
      />
      {link && <SetupLinkNotice url={link} />}
      <AddFilterBar
        search={{
          value: q,
          onChange: (v) => { setQ(v); setPage(1); },
          placeholder: 'Search name, email, ID, designation',
          ariaLabel: 'Search employees',
        }}
        date={{ label: 'Joining date' }}
        tag={{
          label: 'Department',
          multi: false,
          options: (settings.data?.departments || []).map((d: string) => ({ value: d, label: d })),
        }}
        status={{
          label: 'Status',
          multi: false,
          options: ['Current', 'Active', 'On Probation', 'Notice Period', 'Notice', 'Resigned', 'Inactive', 'Exited', 'All'].map((s) => ({ value: s, label: s })),
        }}
        value={filterVal}
        onApply={(next) => {
          setFilterVal(next);
          const { from, to } = resolveDateRange(next);
          setDojFrom(from);
          setDojTo(to);
          setDept(next.tags?.[0] || '');
          setStatus(next.statuses?.[0] || 'Current');
          setPage(1);
        }}
        onClear={() => {
          setFilterVal({ statuses: ['Current'] });
          resetFilters();
        }}
        extra={
          <div className="filters" style={{ margin: 0 }}>
            <select aria-label="Employment type" value={employmentType} onChange={(e) => { setEmploymentType(e.target.value); setPage(1); }}>
              <option value="">All types</option>
              {['Full-Time', 'Part-Time', 'Contract', 'Intern'].map((t) => <option key={t}>{t}</option>)}
            </select>
            {me.user.role === 'hr' && (
              <>
                <select aria-label="Work location" value={workLocationId} onChange={(e) => { setWorkLocationId(e.target.value); setPage(1); }}>
                  {workLocOpts('All work locations').map(([val, lbl]) => <option key={val} value={val}>{lbl}</option>)}
                </select>
                <select aria-label="Reporting manager" value={managerId} onChange={(e) => { setManagerId(e.target.value); setPage(1); }}>
                  {opts('All managers').map(([val, lbl]) => <option key={val} value={val}>{lbl}</option>)}
                </select>
              </>
            )}
            <select aria-label="Login access" value={loginAccess} onChange={(e) => { setLoginAccess(e.target.value); setPage(1); }}>
              <option value="">All login statuses</option>
              <option value="active">Login: Active</option>
              <option value="invited">Login: Invited</option>
              <option value="disabled">Login: Disabled</option>
              <option value="none">Login: No account</option>
            </select>
          </div>
        }
      />
      <Async q={list}>
        {(d) => (
          <>
            <Table
              rows={d.items}
              cols={[
                { h: 'ID', f: (r: any) => <span className="mono">{r.code}</span> },
                { h: 'Name', f: (r: any) => <Link className="btn ghost sm" to={`/employees/profiles/${r.id}`}>{r.name}</Link> },
                { h: 'Department', k: 'dept' },
                { h: 'Designation', k: 'designation' },
                { h: 'Type', f: (r: any) => r.employmentType || 'Full-Time' },
                { h: 'Joined', f: (r: any) => fdate(r.doj) },
                ...(me.user.role === 'hr' ? [{ h: 'Annual CTC', f: (r: any) => inr(r.ctcPaise), num: true }] : []),
                { h: 'Login', f: (r: any) => <Pill>{r.loginStatus === 'none' ? 'No login' : r.loginStatus}</Pill> },
                { h: 'Status', f: (r: any) => <Pill>{r.status}</Pill> },
                { h: 'Action', f: (r: any) => <Link className="btn sm" to={`/employees/profiles/${r.id}`}>View Profile</Link> },
              ]}
              empty="No employees match these filters."
            />
            <div className="pager">
              <span className="sm muted">{d.total} total</span>
              <button className="btn sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
              <span className="sm">Page {page} of {Math.max(1, Math.ceil(d.total / d.limit))}</span>
              <button className="btn sm" disabled={page * d.limit >= d.total} onClick={() => setPage(page + 1)}>Next</button>
            </div>
          </>
        )}
      </Async>
      {dlg?.kind === 'add' && (
        <AddEmployeeModal
          onClose={close}
          defaultRole={dlg.role || 'employee'}
          onCreated={(url) => {
            setLink(url);
            list.refetch();
          }}
          settings={settings.data}
          mgrOpts={opts('No manager')}
          workLocOpts={workLocOpts('None (no office geofence)')}
        />
      )}
    </>
  );
}
