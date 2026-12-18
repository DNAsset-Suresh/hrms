import ExcelJS from 'exceljs';
import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';
import type { Request } from 'express';
import { and, eq } from 'drizzle-orm';
import { isDateOnly, todayIST, diffDays } from '../utils/dates.js';
import { badRequest } from '../utils/errors.js';
import { getDb } from '../config/db.js';
import { attendances, employees, expenses, leaves, leaveYearSplits, payrollAdjustments } from '../db/schema/index.js';
import { createEmployeeRecords } from './employees.js';
import { getSettings } from './settings.js';
import { nextCode } from './sequence.js';
import { withTxn } from './txn.js';
import { audit } from './audit.js';

export type ImportModule = 'employees' | 'attendance' | 'leave' | 'payroll' | 'expenses';

export type RawSourceMeta = {
  sourceFile: string;
  sheetOrPage: string;
  row: number;
};

export type ExtractedDataset = {
  filename: string;
  fileType: 'xlsx' | 'pdf' | 'csv';
  sheetsOrPages: Array<{
    name: string;
    pageOrSheet: number;
    headers: string[];
    rows: Array<{
      values: Record<string, string>;
      meta: RawSourceMeta;
    }>;
    requiresOcr?: boolean;
  }>;
  totalRows: number;
  unreadablePages?: number[];
  incomplete?: boolean;
};

/** Formula injection prevention for Excel and CSV: escape dangerous leading chars */
export function sanitizeCellFormula(val: unknown): unknown {
  if (typeof val !== 'string') return val;
  if (/^[=+\-@\t\r]/.test(val)) {
    return `'${val}`;
  }
  const trimmed = val.trim();
  if (/^[=+\-@\t\r]/.test(trimmed)) {
    return `'${trimmed}`;
  }
  return val;
}

/** Parses dates in multiple common formats into YYYY-MM-DD */
export function parseDateInput(val: unknown): string | null {
  if (!val) return null;
  if (typeof val === 'number') {
    // Excel serial date (days since 1899-12-30)
    if (val > 1000 && val < 100000) {
      const utcDays = Math.floor(val - 25569);
      const date = new Date(utcDays * 86400 * 1000);
      return date.toISOString().slice(0, 10);
    }
  }
  if (val instanceof Date) {
    return val.toISOString().slice(0, 10);
  }
  const s = String(val).trim();
  if (isDateOnly(s)) return s;

  // DD-MM-YYYY or DD/MM/YYYY
  const dmy = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s);
  if (dmy) {
    const [, d, m, y] = dmy;
    const formatted = `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
    if (isDateOnly(formatted)) return formatted;
  }
  return null;
}

/** Parses INR amounts in rupees with symbols and commas into integer paise */
export function parseINRInput(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val === 'number' && Number.isFinite(val)) {
    return Math.round(val * 100);
  }
  const s = String(val).replace(/[₹,\s]/g, '').trim();
  if (!s) return null;
  const num = Number(s);
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.round(num * 100);
}

/** Preserves leading zeros for codes, bank accounts, identifiers */
export function cleanIdentifier(val: unknown): string {
  if (val === null || val === undefined) return '';
  return String(val).trim();
}

/** RFC 4180 CSV parser preserving leading zeros */
export function parseCsvContent(text: string, filename = 'data.csv'): ExtractedDataset {
  const rows: string[][] = [];
  let row: string[] = [], cur = '', inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') inQuotes = false;
      else cur += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ',') { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cur); rows.push(row); row = []; cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  const nonEmpty = rows.filter((r) => r.some((c) => c.trim().length > 0));
  if (!nonEmpty.length) {
    return { filename, fileType: 'csv', sheetsOrPages: [], totalRows: 0 };
  }
  const headers = nonEmpty[0].map((h) => h.replace(/^\uFEFF/, '').trim());
  const dataRows = nonEmpty.slice(1).map((r, idx) => ({
    values: Object.fromEntries(headers.map((h, colIdx) => [h, cleanIdentifier(r[colIdx] ?? '')])),
    meta: { sourceFile: filename, sheetOrPage: 'CSV', row: idx + 2 },
  }));
  return {
    filename,
    fileType: 'csv',
    sheetsOrPages: [{ name: 'CSV', pageOrSheet: 1, headers, rows: dataRows }],
    totalRows: dataRows.length,
  };
}

/** Extracts content from Excel (.xlsx) workbooks */
export async function parseExcelContent(buffer: Buffer, filename = 'data.xlsx'): Promise<ExtractedDataset> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as any);
  const sheets: ExtractedDataset['sheetsOrPages'] = [];
  let totalRows = 0;

  workbook.eachSheet((worksheet, sheetId) => {
    const rows: Array<{ values: Record<string, string>; meta: RawSourceMeta }> = [];
    let headers: string[] = [];

    worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      const values = (row.values as any[]).slice(1); // ExcelJS values are 1-indexed
      if (rowNumber === 1 || !headers.length) {
        headers = values.map((v) => cleanIdentifier(v));
        return;
      }
      const record: Record<string, string> = {};
      headers.forEach((h, colIdx) => {
        let rawVal = values[colIdx];
        if (rawVal && typeof rawVal === 'object' && 'text' in rawVal) rawVal = rawVal.text;
        else if (rawVal && typeof rawVal === 'object' && 'result' in rawVal) rawVal = rawVal.result;
        record[h] = cleanIdentifier(rawVal);
      });
      rows.push({
        values: record,
        meta: { sourceFile: filename, sheetOrPage: worksheet.name, row: rowNumber },
      });
    });

    if (rows.length) {
      sheets.push({
        name: worksheet.name,
        pageOrSheet: sheetId,
        headers,
        rows,
      });
      totalRows += rows.length;
    }
  });

  return {
    filename,
    fileType: 'xlsx',
    sheetsOrPages: sheets,
    totalRows,
  };
}

/** Extracts readable text and tables from PDF files */
export async function parsePdfContent(buffer: Buffer, filename = 'data.pdf'): Promise<ExtractedDataset> {
  const sheets: ExtractedDataset['sheetsOrPages'] = [];
  const unreadablePages: number[] = [];
  let totalRows = 0;

  try {
    const { PDFParse } = await import('pdf-parse');
    const pdfParser = new (PDFParse as any)({ data: buffer });
    await pdfParser.load();

    const textResult = await pdfParser.getText();
    const pages: Array<{ text: string; num: number }> = textResult?.pages || [];

    if (!pages.length && textResult?.text) {
      pages.push({ text: textResult.text, num: 1 });
    }

    const numPages = pages.length || 1;

    for (let pageNum = 1; pageNum <= numPages; pageNum++) {
      const pageItem = pages[pageNum - 1];
      const textContent = String(pageItem?.text || '').trim();

      if (!textContent || textContent.length < 15) {
        unreadablePages.push(pageNum);
        continue;
      }

      // Line-based extraction: detect lines with tab, multiple spaces, or colon delimiters
      const lines = textContent.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const tableRows: string[][] = [];
      for (const line of lines) {
        const parts = line.split(/\t|\s{2,}|[,;|]/).map((p) => p.trim()).filter(Boolean);
        if (parts.length >= 2) tableRows.push(parts);
      }

      if (tableRows.length >= 2) {
        const headers = tableRows[0].map((h, i) => cleanIdentifier(h) || `Column_${i + 1}`);
        const rows = tableRows.slice(1).map((r, idx) => ({
          values: Object.fromEntries(headers.map((h, colIdx) => [h, cleanIdentifier(r[colIdx] ?? '')])),
          meta: { sourceFile: filename, sheetOrPage: `Page ${pageNum}`, row: idx + 2 },
        }));
        sheets.push({
          name: `Page ${pageNum}`,
          pageOrSheet: pageNum,
          headers,
          rows,
        });
        totalRows += rows.length;
      } else {
        // Text fallback
        sheets.push({
          name: `Page ${pageNum}`,
          pageOrSheet: pageNum,
          headers: ['TextContent'],
          rows: textContent.split(/\r?\n/).map((line, idx) => ({
            values: { TextContent: line },
            meta: { sourceFile: filename, sheetOrPage: `Page ${pageNum}`, row: idx + 1 },
          })),
        });
        totalRows += textContent.split(/\r?\n/).length;
      }
    }
  } catch {
    unreadablePages.push(1);
  }

  return {
    filename,
    fileType: 'pdf',
    sheetsOrPages: sheets,
    totalRows,
    unreadablePages,
    incomplete: unreadablePages.length > 0,
  };
}

/** Unified extraction router supporting xlsx, pdf, csv */
export async function extractUploadedFile(buffer: Buffer, filename: string, mimetype?: string): Promise<ExtractedDataset> {
  const ext = filename.split('.').pop()?.toLowerCase();
  if (buffer.length > 20 * 1024 * 1024) {
    throw badRequest('File exceeds maximum size of 20 MB.');
  }

  if (ext === 'xlsx' || mimetype === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') {
    return parseExcelContent(buffer, filename);
  }
  if (ext === 'pdf' || mimetype === 'application/pdf') {
    return parsePdfContent(buffer, filename);
  }
  if (ext === 'csv' || ext === 'txt' || mimetype?.includes('csv') || mimetype?.includes('text/plain')) {
    return parseCsvContent(buffer.toString('utf-8'), filename);
  }
  throw badRequest(`Unsupported file format ".${ext || 'unknown'}". Supported formats: .xlsx, .pdf, .csv`);
}

/** Canonical module field definitions for column auto-mapping and validation */
export const MODULE_SPECS: Record<ImportModule, {
  name: string;
  fields: Array<{ key: string; label: string; req?: boolean; type: 'string' | 'date' | 'inr' | 'select'; options?: string[] }>;
  matchHints: Record<string, string[]>;
}> = {
  employees: {
    name: 'Employees',
    fields: [
      { key: 'name', label: 'Full Name', req: true, type: 'string' },
      { key: 'email', label: 'Work Email', req: true, type: 'string' },
      { key: 'code', label: 'Employee Code', type: 'string' },
      { key: 'doj', label: 'Date of Joining', req: true, type: 'date' },
      { key: 'dob', label: 'Date of Birth', type: 'date' },
      { key: 'dept', label: 'Department', req: true, type: 'string' },
      { key: 'designation', label: 'Designation', req: true, type: 'string' },
      { key: 'ctc', label: 'Annual CTC (₹)', req: true, type: 'inr' },
      { key: 'role', label: 'Role', type: 'select', options: ['employee', 'manager', 'hr'] },
      { key: 'state', label: 'Work State', req: true, type: 'string' },
      { key: 'phone', label: 'Mobile Phone', type: 'string' },
      { key: 'gender', label: 'Gender', type: 'string' },
      { key: 'pan', label: 'PAN', type: 'string' },
      { key: 'uan', label: 'UAN', type: 'string' },
      { key: 'bankAccount', label: 'Bank Account', type: 'string' },
      { key: 'ifsc', label: 'IFSC', type: 'string' },
    ],
    matchHints: {
      name: ['name', 'full name', 'employee name', 'emp name'],
      email: ['email', 'work email', 'email address', 'official email'],
      code: ['code', 'employee code', 'emp code', 'employee id', 'emp id', 'id'],
      doj: ['doj', 'joining date', 'date of joining', 'joined on', 'hire date'],
      dob: ['dob', 'date of birth', 'birth date'],
      dept: ['dept', 'department', 'team', 'division'],
      designation: ['designation', 'role title', 'job title', 'position'],
      ctc: ['ctc', 'annual ctc', 'package', 'salary', 'annual salary'],
      role: ['role', 'application role', 'system role'],
      state: ['state', 'work state', 'location state'],
      phone: ['phone', 'mobile', 'contact', 'mobile number'],
      gender: ['gender', 'sex'],
      pan: ['pan', 'pan number', 'pan card'],
      uan: ['uan', 'uan number', 'pf uan'],
      bankAccount: ['bank account', 'account number', 'bank ac', 'account no'],
      ifsc: ['ifsc', 'ifsc code'],
    },
  },
  attendance: {
    name: 'Attendance',
    fields: [
      { key: 'code', label: 'Employee Code', req: true, type: 'string' },
      { key: 'date', label: 'Date', req: true, type: 'date' },
      { key: 'inTime', label: 'In Time', type: 'string' },
      { key: 'outTime', label: 'Out Time', type: 'string' },
      { key: 'status', label: 'Status', type: 'select', options: ['Present', 'Absent', 'Half Day', 'Holiday', 'Weekend'] },
      { key: 'mode', label: 'Mode', type: 'select', options: ['Office', 'WFH', 'Client site'] },
    ],
    matchHints: {
      code: ['employee code', 'emp code', 'code', 'emp id', 'id'],
      date: ['date', 'attendance date', 'punch date'],
      inTime: ['in time', 'check in', 'in', 'punch in'],
      outTime: ['out time', 'check out', 'out', 'punch out'],
      status: ['status', 'attendance status'],
      mode: ['mode', 'work mode', 'location'],
    },
  },
  leave: {
    name: 'Leave',
    fields: [
      { key: 'code', label: 'Employee Code', req: true, type: 'string' },
      { key: 'type', label: 'Leave Type', req: true, type: 'select', options: ['CL', 'SL', 'EL', 'LOP'] },
      { key: 'from', label: 'From Date', req: true, type: 'date' },
      { key: 'to', label: 'To Date', req: true, type: 'date' },
      { key: 'days', label: 'Days', type: 'string' },
      { key: 'reason', label: 'Reason', type: 'string' },
    ],
    matchHints: {
      code: ['employee code', 'emp code', 'code', 'emp id', 'id'],
      type: ['leave type', 'type', 'category'],
      from: ['from date', 'start date', 'from'],
      to: ['to date', 'end date', 'to'],
      days: ['days', 'total days', 'leave days'],
      reason: ['reason', 'purpose', 'notes'],
    },
  },
  payroll: {
    name: 'Payroll Adjustments',
    fields: [
      { key: 'code', label: 'Employee Code', req: true, type: 'string' },
      { key: 'period', label: 'Period (YYYY-MM)', req: true, type: 'string' },
      { key: 'kind', label: 'Kind', req: true, type: 'select', options: ['Addition', 'Deduction'] },
      { key: 'label', label: 'Label/Description', req: true, type: 'string' },
      { key: 'amount', label: 'Amount (₹)', req: true, type: 'inr' },
      { key: 'notes', label: 'Notes', type: 'string' },
    ],
    matchHints: {
      code: ['employee code', 'emp code', 'code', 'emp id', 'id'],
      period: ['period', 'month', 'payroll period'],
      kind: ['kind', 'type', 'adjustment type'],
      label: ['label', 'component', 'description'],
      amount: ['amount', 'value', 'rupees'],
      notes: ['notes', 'remarks'],
    },
  },
  expenses: {
    name: 'Expenses',
    fields: [
      { key: 'code', label: 'Employee Code', req: true, type: 'string' },
      { key: 'date', label: 'Expense Date', req: true, type: 'date' },
      { key: 'category', label: 'Category', req: true, type: 'string' },
      { key: 'amount', label: 'Amount (₹)', req: true, type: 'inr' },
      { key: 'description', label: 'Description', req: true, type: 'string' },
    ],
    matchHints: {
      code: ['employee code', 'emp code', 'code', 'emp id', 'id'],
      date: ['date', 'expense date', 'spent on'],
      category: ['category', 'expense category', 'type'],
      amount: ['amount', 'bill amount', 'claimed amount', 'total'],
      description: ['description', 'particulars', 'purpose'],
    },
  },
};

/** Suggests column mappings automatically based on header names */
export function suggestColumnMapping(module: ImportModule, headers: string[]): Record<string, string> {
  const spec = MODULE_SPECS[module];
  const mapping: Record<string, string> = {};
  if (!spec) return mapping;

  for (const header of headers) {
    const clean = header.toLowerCase().replace(/[_\W]+/g, ' ').trim();
    for (const [targetKey, hints] of Object.entries(spec.matchHints)) {
      if (clean === targetKey.toLowerCase() || hints.includes(clean)) {
        if (!mapping[targetKey]) {
          mapping[targetKey] = header;
        }
        break;
      }
    }
  }
  return mapping;
}

export type PreviewIssue = {
  row: number;
  source: RawSourceMeta;
  field?: string;
  message: string;
  severity: 'error' | 'warning';
};

export type RowActionPlan = {
  row: number;
  source: RawSourceMeta;
  targetIdentifier: string;
  action: 'create' | 'update' | 'skip';
  reason: string;
  data: Record<string, any>;
  issues: string[];
};

export type ImportAnalysisResult = {
  module: ImportModule;
  totalExtracted: number;
  validRows: number;
  invalidRows: number;
  existingCount: number;
  issues: PreviewIssue[];
  summaries: {
    totalAmountPaise?: number;
    amountLabel?: string;
    categories?: Record<string, number>;
    unreadablePages?: number[];
  };
  plan: RowActionPlan[];
  canCommit: boolean;
};

/** Generates multi-sheet formatted Excel workbook buffer */
export async function createExcelWorkbook(
  title: string,
  sheets: Array<{ name: string; headers: string[]; rows: (string | number | null | undefined)[][] }>
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'DNAsset HRMS';
  wb.created = new Date();

  for (const s of sheets) {
    const ws = wb.addWorksheet(s.name.slice(0, 31)); // Excel max sheet name 31 chars
    // Title row
    ws.addRow([title]);
    ws.mergeCells(1, 1, 1, Math.max(s.headers.length, 2));
    const titleCell = ws.getCell('A1');
    titleCell.font = { name: 'Segoe UI', size: 14, bold: true, color: { argb: 'FF1E293B' } };
    titleCell.alignment = { vertical: 'middle', horizontal: 'left' };
    ws.getRow(1).height = 28;

    // Header row
    const headerRow = ws.addRow(s.headers.map((h) => sanitizeCellFormula(h)));
    headerRow.height = 24;
    headerRow.eachCell((cell) => {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } }; // Dark navy
      cell.font = { name: 'Segoe UI', size: 10, bold: true, color: { argb: 'FFF8FAFC' } };
      cell.alignment = { vertical: 'middle', horizontal: 'left' };
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        bottom: { style: 'medium', color: { argb: 'FFE2E8F0' } },
      };
    });

    // Data rows
    for (const r of s.rows) {
      const row = ws.addRow(
        r.map((v) => {
          if (typeof v === 'string') return sanitizeCellFormula(v);
          return v;
        })
      );
      row.height = 20;
      row.eachCell((cell) => {
        cell.font = { name: 'Segoe UI', size: 9 };
        cell.alignment = { vertical: 'middle' };
        cell.border = {
          bottom: { style: 'thin', color: { argb: 'FFF1F5F9' } },
        };
      });
    }

    // Auto fit column widths
    ws.columns.forEach((col) => {
      let maxLen = 12;
      col.eachCell?.({ includeEmpty: false }, (cell) => {
        const len = String(cell.value || '').length;
        if (len > maxLen) maxLen = Math.min(len + 3, 50);
      });
      col.width = maxLen;
    });
  }

  const rawBuffer = await wb.xlsx.writeBuffer();
  const buffer = Buffer.from(rawBuffer);

  // Self-verification: reopen and verify integrity
  const testWb = new ExcelJS.Workbook();
  await testWb.xlsx.load(buffer as any);
  if (!testWb.worksheets.length) {
    throw new Error('Self-verification failed: generated Excel workbook has no sheets.');
  }

  return buffer;
}

/** Generates readable multi-page PDF report with headers, totals, page numbers */
export async function createPdfReport(
  title: string,
  subtitle: string,
  headers: string[],
  rows: (string | number | null | undefined)[][],
  meta: { totals?: Record<string, string | number>; filters?: string } = {}
): Promise<Buffer> {
  const pdfDoc = await PDFDocument.create();
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  // Page geometry (A4 Landscape for data tables)
  const pageWidth = 841.89;
  const pageHeight = 595.28;
  const margin = 28;
  const usableWidth = pageWidth - margin * 2;
  const cellPad = 4;
  const headerSize = headers.length >= 10 ? 7.5 : 8.5;
  const bodySize = headers.length >= 10 ? 7.5 : 8;
  const rowHeight = 19;
  const headerHeight = 24;
  const maxY = pageHeight - margin - 60; // Title banner space
  const minY = margin + 30; // Footer space

  const sanitizePdfText = (val: unknown) =>
    String(val ?? '')
      .replace(/₹/g, 'Rs. ')
      .replace(/[→←↔]/g, '->')
      .replace(/[✓✔]/g, 'Yes')
      .replace(/[✕✖✗]/g, 'No')
      .replace(/[\r\n]+/g, ' ')
      // Strip any remaining characters outside WinAnsi/Latin-1 + standard punctuation range
      .replace(/[^\x20-\x7E\xA0-\xFF\u2013\u2014\u2018\u2019\u201C\u201D\u2022\u2026]/g, '')
      .trim();

  // Compute proportional column widths from actual header + content text widths
  const rawWidths = headers.map((h, colIdx) => {
    let maxW = fontBold.widthOfTextAtSize(sanitizePdfText(h), headerSize) + cellPad * 2;
    const sampleRows = rows.slice(0, 200);
    for (const r of sampleRows) {
      const txt = sanitizePdfText(r?.[colIdx]);
      if (!txt) continue;
      const w = font.widthOfTextAtSize(txt, bodySize) + cellPad * 2;
      if (w > maxW) maxW = w;
    }
    if (meta.totals?.[h] !== undefined) {
      const tw = fontBold.widthOfTextAtSize(sanitizePdfText(meta.totals[h]), bodySize) + cellPad * 2;
      if (tw > maxW) maxW = tw;
    }
    return Math.max(36, Math.min(180, maxW));
  });
  const totalRaw = rawWidths.reduce((a, b) => a + b, 0) || usableWidth;
  const colWidths = rawWidths.map((w) => (w / totalRaw) * usableWidth);
  const colX: number[] = [];
  let accX = margin;
  for (const w of colWidths) {
    colX.push(accX);
    accX += w;
  }

  const fitText = (text: string, f: typeof font, size: number, maxW: number): string => {
    if (!text) return '';
    if (f.widthOfTextAtSize(text, size) <= maxW) return text;
    const ell = '…';
    let lo = 0;
    let hi = text.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      const candidate = text.slice(0, mid) + ell;
      if (f.widthOfTextAtSize(candidate, size) <= maxW) lo = mid;
      else hi = mid - 1;
    }
    return lo > 0 ? text.slice(0, lo) + ell : '';
  };

  let page = pdfDoc.addPage([pageWidth, pageHeight]);
  let currentY = maxY;

  const drawHeaderBanner = (p: typeof page) => {
    // Title Banner
    p.drawText(title, { x: margin, y: pageHeight - margin - 15, size: 16, font: fontBold, color: rgb(0.06, 0.09, 0.16) });
    p.drawText(`${subtitle} · Generated on ${todayIST()}`, { x: margin, y: pageHeight - margin - 32, size: 9, font, color: rgb(0.39, 0.45, 0.55) });
    if (meta.filters) {
      p.drawText(`Filters: ${meta.filters}`, { x: margin, y: pageHeight - margin - 44, size: 8, font, color: rgb(0.39, 0.45, 0.55) });
    }
  };

  const drawTableHead = (p: typeof page, y: number) => {
    p.drawRectangle({
      x: margin,
      y: y - headerHeight + 5,
      width: usableWidth,
      height: headerHeight,
      color: rgb(0.06, 0.09, 0.16),
    });
    headers.forEach((h, i) => {
      const text = fitText(sanitizePdfText(h), fontBold, headerSize, colWidths[i] - cellPad * 2);
      p.drawText(text, {
        x: colX[i] + cellPad,
        y: y - 10,
        size: headerSize,
        font: fontBold,
        color: rgb(0.97, 0.98, 0.99),
      });
    });
    return y - headerHeight;
  };

  drawHeaderBanner(page);
  currentY = drawTableHead(page, currentY - 10);

  for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    if (currentY - rowHeight < minY) {
      // Add page and repeat header
      page = pdfDoc.addPage([pageWidth, pageHeight]);
      drawHeaderBanner(page);
      currentY = drawTableHead(page, maxY - 10);
    }

    const row = rows[rowIndex];
    const isAlt = rowIndex % 2 === 1;
    if (isAlt) {
      page.drawRectangle({
        x: margin,
        y: currentY - rowHeight + 5,
        width: usableWidth,
        height: rowHeight,
        color: rgb(0.96, 0.97, 0.98),
      });
    }

    row.forEach((cellVal, colIdx) => {
      if (colIdx >= colWidths.length) return;
      const cellText = fitText(sanitizePdfText(cellVal), font, bodySize, colWidths[colIdx] - cellPad * 2);
      page.drawText(cellText, {
        x: colX[colIdx] + cellPad,
        y: currentY - 10,
        size: bodySize,
        font,
        color: rgb(0.12, 0.16, 0.22),
      });
    });

    currentY -= rowHeight;
  }

  // Draw totals row if provided
  if (meta.totals && Object.keys(meta.totals).length) {
    if (currentY - rowHeight < minY) {
      page = pdfDoc.addPage([pageWidth, pageHeight]);
      drawHeaderBanner(page);
      currentY = drawTableHead(page, maxY - 10);
    }
    page.drawRectangle({
      x: margin,
      y: currentY - rowHeight + 5,
      width: usableWidth,
      height: rowHeight,
      color: rgb(0.92, 0.94, 0.96),
    });
    headers.forEach((h, i) => {
      const tVal = meta.totals![h];
      if (tVal !== undefined) {
        const text = fitText(sanitizePdfText(tVal), fontBold, bodySize, colWidths[i] - cellPad * 2);
        page.drawText(text, {
          x: colX[i] + cellPad,
          y: currentY - 10,
          size: bodySize,
          font: fontBold,
          color: rgb(0.06, 0.09, 0.16),
        });
      }
    });
    currentY -= rowHeight;
  }

  // Draw Page Numbers
  const totalPages = pdfDoc.getPageCount();
  pdfDoc.getPages().forEach((p, idx) => {
    p.drawText(`Page ${idx + 1} of ${totalPages}`, {
      x: pageWidth - margin - 70,
      y: margin,
      size: 8,
      font,
      color: rgb(0.45, 0.52, 0.62),
    });
  });

  const pdfBytes = await pdfDoc.save();
  const buffer = Buffer.from(pdfBytes);

  // Self-verification: reopen and verify page count
  const verifyDoc = await PDFDocument.load(buffer);
  if (verifyDoc.getPageCount() < 1) {
    throw new Error('Self-verification failed: generated PDF has 0 pages.');
  }

  return buffer;
}

/** Generates a professional multi-page PDF document for an employment offer letter */
export async function createOfferLetterPdf(
  offerText: string,
  candidateName: string,
  designation: string
): Promise<Buffer> {
  const pdfDoc = await PDFDocument.create();
  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const pageWidth = 595.28; // A4 Portrait
  const pageHeight = 841.89;
  const margin = 50;
  const usableWidth = pageWidth - margin * 2;
  const fontSize = 10;
  const lineHeight = 15;
  const maxY = pageHeight - margin - 40;
  const minY = margin + 40;

  let page = pdfDoc.addPage([pageWidth, pageHeight]);
  let currentY = maxY;

  // Header banner on first page
  page.drawText('DNASSET HRMS', {
    x: margin,
    y: currentY,
    size: 14,
    font: fontBold,
    color: rgb(0.77, 0.61, 0.15), // Gold #c59b27
  });
  page.drawText('EMPLOYMENT OFFER LETTER', {
    x: pageWidth - margin - 170,
    y: currentY,
    size: 10,
    font: fontBold,
    color: rgb(0.2, 0.25, 0.33),
  });
  currentY -= 20;

  page.drawLine({
    start: { x: margin, y: currentY },
    end: { x: pageWidth - margin, y: currentY },
    thickness: 1,
    color: rgb(0.85, 0.88, 0.92),
  });
  currentY -= 25;

  // Split offer text into lines and clean currency symbol for WinAnsi compatibility
  const rawLines = offerText.replace(/₹/g, 'Rs. ').split(/\r?\n/);

  for (const rawLine of rawLines) {
    if (!rawLine.trim()) {
      currentY -= 10;
      if (currentY < minY) {
        page = pdfDoc.addPage([pageWidth, pageHeight]);
        currentY = maxY;
      }
      continue;
    }

    // Word wrap line to fit within usableWidth
    const words = rawLine.split(/\s+/);
    let currentLine = '';

    const isHeaderLine = /^(Terms|Annexure A|For [^:]+|Offer of employment)/i.test(rawLine.trim());
    const currentFont = isHeaderLine ? fontBold : fontRegular;
    const currentSize = isHeaderLine ? 10.5 : fontSize;

    for (const word of words) {
      const testLine = currentLine ? `${currentLine} ${word}` : word;
      const width = currentFont.widthOfTextAtSize(testLine, currentSize);
      if (width > usableWidth && currentLine) {
        if (currentY < minY) {
          page = pdfDoc.addPage([pageWidth, pageHeight]);
          currentY = maxY;
        }
        page.drawText(currentLine, {
          x: margin,
          y: currentY,
          size: currentSize,
          font: currentFont,
          color: rgb(0.12, 0.16, 0.22),
        });
        currentY -= lineHeight;
        currentLine = word;
      } else {
        currentLine = testLine;
      }
    }

    if (currentLine) {
      if (currentY < minY) {
        page = pdfDoc.addPage([pageWidth, pageHeight]);
        currentY = maxY;
      }
      page.drawText(currentLine, {
        x: margin,
        y: currentY,
        size: currentSize,
        font: currentFont,
        color: rgb(0.12, 0.16, 0.22),
      });
      currentY -= lineHeight;
    }
  }

  // Draw Page Numbers and footer on all pages
  const totalPages = pdfDoc.getPageCount();
  pdfDoc.getPages().forEach((p, idx) => {
    p.drawLine({
      start: { x: margin, y: margin + 20 },
      end: { x: pageWidth - margin, y: margin + 20 },
      thickness: 0.5,
      color: rgb(0.9, 0.92, 0.95),
    });
    p.drawText(`Confidential · DNAsset HRMS · ${candidateName} (${designation})`, {
      x: margin,
      y: margin + 8,
      size: 8,
      font: fontRegular,
      color: rgb(0.5, 0.55, 0.62),
    });
    p.drawText(`Page ${idx + 1} of ${totalPages}`, {
      x: pageWidth - margin - 60,
      y: margin + 8,
      size: 8,
      font: fontRegular,
      color: rgb(0.5, 0.55, 0.62),
    });
  });

  const pdfBytes = await pdfDoc.save();
  const buffer = Buffer.from(pdfBytes);

  // Self-verification
  const verifyDoc = await PDFDocument.load(buffer);
  if (verifyDoc.getPageCount() < 1) {
    throw new Error('Self-verification failed: generated offer letter PDF has 0 pages.');
  }

  return buffer;
}

export async function previewAndAnalyzeImport(
  module: ImportModule,
  rawRows: Array<{ values: Record<string, string>; meta: RawSourceMeta }>,
  columnMapping: Record<string, string>,
  defaultAction: 'create' | 'update' | 'skip' = 'create'
): Promise<ImportAnalysisResult> {
  const settings = await getSettings();
  const issues: PreviewIssue[] = [];
  const plan: RowActionPlan[] = [];
  const seenKeys = new Set<string>();

  let totalAmountPaise = 0;
  const categories: Record<string, number> = {};

  const db = getDb();
  const allEmployees = await db
    .select({ id: employees.id, code: employees.code, email: employees.email, name: employees.name, dept: employees.dept })
    .from(employees);
  const empByCode = new Map(allEmployees.map((e) => [e.code.toLowerCase(), e]));
  const empByEmail = new Map(allEmployees.map((e) => [e.email.toLowerCase(), e]));

  for (let idx = 0; idx < rawRows.length; idx++) {
    const raw = rawRows[idx];
    const rowIssues: string[] = [];
    const mapped: Record<string, any> = {};

    for (const [colName, targetKey] of Object.entries(columnMapping)) {
      if (!targetKey) continue;
      const rawVal = raw.values[colName];
      mapped[targetKey] = rawVal !== undefined ? rawVal : '';
    }

    let targetIdentifier = '';
    let existingRecord: any = null;

    if (module === 'employees') {
      const email = String(mapped.email || '').trim().toLowerCase();
      const code = String(mapped.code || '').trim().toUpperCase();
      targetIdentifier = email || code;

      if (!mapped.name?.trim()) rowIssues.push('Full Name is required.');
      if (!email) rowIssues.push('Work Email is required.');
      else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) rowIssues.push('Invalid email format.');

      const doj = parseDateInput(mapped.doj);
      if (!doj) rowIssues.push('Date of Joining is required (YYYY-MM-DD or DD-MM-YYYY).');
      else mapped.doj = doj;

      if (mapped.dob) {
        const dob = parseDateInput(mapped.dob);
        if (!dob) rowIssues.push('Date of Birth format is invalid.');
        else mapped.dob = dob;
      }

      if (!mapped.dept?.trim()) rowIssues.push('Department is required.');
      else if (!settings.departments.includes(mapped.dept.trim())) {
        rowIssues.push(`Department "${mapped.dept}" is not configured in Settings.`);
      }

      if (!mapped.designation?.trim()) rowIssues.push('Designation is required.');
      if (!mapped.state?.trim()) rowIssues.push('Work State is required.');

      const ctcPaise = parseINRInput(mapped.ctc);
      if (ctcPaise === null) rowIssues.push('Annual CTC must be a positive rupee amount.');
      else {
        mapped.ctcPaise = ctcPaise;
        totalAmountPaise += ctcPaise;
      }

      if (email && seenKeys.has(email)) {
        rowIssues.push(`Duplicate email "${email}" in file.`);
      } else if (email) {
        seenKeys.add(email);
      }

      existingRecord = (email && empByEmail.get(email)) || (code && empByCode.get(code.toLowerCase()));
      if (existingRecord) {
        mapped.existingEmployeeId = existingRecord.id;
      }
    } else if (module === 'attendance') {
      const code = String(mapped.code || '').trim().toLowerCase();
      targetIdentifier = code;
      const emp = empByCode.get(code);
      if (!emp) rowIssues.push(`Employee with code "${mapped.code}" not found.`);
      else mapped.employeeId = emp.id;

      const date = parseDateInput(mapped.date);
      if (!date) rowIssues.push('Valid attendance date is required.');
      else mapped.date = date;

      const dupKey = `${code}:${mapped.date}`;
      if (seenKeys.has(dupKey)) rowIssues.push(`Duplicate attendance for ${mapped.code} on ${mapped.date} in file.`);
      else seenKeys.add(dupKey);
    } else if (module === 'leave') {
      const code = String(mapped.code || '').trim().toLowerCase();
      targetIdentifier = code;
      const emp = empByCode.get(code);
      if (!emp) rowIssues.push(`Employee with code "${mapped.code}" not found.`);
      else mapped.employeeId = emp.id;

      const from = parseDateInput(mapped.from);
      const to = parseDateInput(mapped.to);
      if (!from || !to) rowIssues.push('Valid from and to dates are required.');
      else {
        mapped.from = from;
        mapped.to = to;
      }
      if (!['CL', 'SL', 'EL', 'LOP'].includes(mapped.type)) {
        rowIssues.push('Leave type must be CL, SL, EL, or LOP.');
      }
    } else if (module === 'payroll') {
      const code = String(mapped.code || '').trim().toLowerCase();
      targetIdentifier = code;
      const emp = empByCode.get(code);
      if (!emp) rowIssues.push(`Employee with code "${mapped.code}" not found.`);
      else mapped.employeeId = emp.id;

      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mapped.period || '')) {
        rowIssues.push('Period must be YYYY-MM.');
      }
      if (!['Addition', 'Deduction'].includes(mapped.kind)) {
        rowIssues.push('Kind must be Addition or Deduction.');
      }
      if (!mapped.label?.trim()) rowIssues.push('Label is required.');

      const amtPaise = parseINRInput(mapped.amount);
      if (amtPaise === null || amtPaise <= 0) rowIssues.push('Amount must be positive.');
      else {
        mapped.amountPaise = amtPaise;
        totalAmountPaise += amtPaise;
      }
    } else if (module === 'expenses') {
      const code = String(mapped.code || '').trim().toLowerCase();
      targetIdentifier = code;
      const emp = empByCode.get(code);
      if (!emp) rowIssues.push(`Employee with code "${mapped.code}" not found.`);
      else mapped.employeeId = emp.id;

      const date = parseDateInput(mapped.date);
      if (!date) rowIssues.push('Valid date is required.');
      else mapped.date = date;

      if (!mapped.category?.trim()) rowIssues.push('Category is required.');
      const amtPaise = parseINRInput(mapped.amount);
      if (amtPaise === null || amtPaise <= 0) rowIssues.push('Amount must be positive.');
      else {
        mapped.amountPaise = amtPaise;
        totalAmountPaise += amtPaise;
      }
    }

    let action: 'create' | 'update' | 'skip' = defaultAction;
    let reason = 'New record to create';

    if (rowIssues.length > 0) {
      action = 'skip';
      reason = `Validation failed: ${rowIssues.join(', ')}`;
      rowIssues.forEach((msg) => {
        issues.push({
          row: idx + 1,
          source: raw.meta,
          message: msg,
          severity: 'error',
        });
      });
    } else if (existingRecord) {
      if (defaultAction === 'update') {
        action = 'update';
        reason = `Matches existing record (${existingRecord.code || existingRecord.email}). Will update.`;
      } else if (defaultAction === 'create') {
        action = 'skip';
        reason = `Record already exists (${existingRecord.code || existingRecord.email}). Skipped to prevent duplicate.`;
        issues.push({
          row: idx + 1,
          source: raw.meta,
          message: `Already exists in database (${existingRecord.code}).`,
          severity: 'warning',
        });
      } else {
        action = 'skip';
        reason = 'Skipped by choice';
      }
    }

    plan.push({
      row: idx + 1,
      source: raw.meta,
      targetIdentifier: targetIdentifier || `Row ${idx + 1}`,
      action,
      reason,
      data: mapped,
      issues: rowIssues,
    });
  }

  const validRows = plan.filter((p) => p.issues.length === 0).length;
  const invalidRows = plan.filter((p) => p.issues.length > 0).length;
  const existingCount = plan.filter((p) => p.reason.includes('existing record') || p.reason.includes('Already exists')).length;

  return {
    module,
    totalExtracted: rawRows.length,
    validRows,
    invalidRows,
    existingCount,
    issues,
    summaries: {
      totalAmountPaise: totalAmountPaise > 0 ? totalAmountPaise : undefined,
      amountLabel: module === 'employees' ? 'Total Annual CTC' : module === 'expenses' ? 'Total Expenses' : module === 'payroll' ? 'Total Adjustments' : undefined,
      categories: Object.keys(categories).length ? categories : undefined,
    },
    plan,
    canCommit: validRows > 0,
  };
}

export async function confirmAndExecuteImport(
  req: Request,
  module: ImportModule,
  plan: RowActionPlan[]
): Promise<{ added: number; updated: number; skipped: number; failed: number; details: Array<{ row: number; status: string; reason?: string; code?: string }> }> {
  let added = 0;
  let updated = 0;
  let skipped = 0;
  let failed = 0;
  const details: Array<{ row: number; status: string; reason?: string; code?: string }> = [];

  await withTxn(async (tx) => {
    for (const item of plan) {
      if (item.action === 'skip') {
        skipped++;
        details.push({ row: item.row, status: 'skipped', reason: item.reason });
        continue;
      }

      try {
        await tx.transaction(async (subTx) => {
          if (module === 'employees') {
            if (item.action === 'create') {
              const { emp } = await createEmployeeRecords(req, {
                name: item.data.name,
                email: item.data.email,
                doj: item.data.doj,
                dob: item.data.dob,
                dept: item.data.dept,
                designation: item.data.designation,
                role: item.data.role || 'employee',
                state: item.data.state,
                ctcPaise: item.data.ctcPaise,
                phone: item.data.phone,
                gender: item.data.gender,
                pan: item.data.pan,
                uan: item.data.uan,
                bankAccount: item.data.bankAccount,
                ifsc: item.data.ifsc,
                address: item.data.address,
              }, subTx);
              added++;
              details.push({ row: item.row, status: 'created', code: emp.code });
            } else if (item.action === 'update' && item.data.existingEmployeeId) {
              await subTx
                .update(employees)
                .set({
                  name: item.data.name,
                  dept: item.data.dept,
                  designation: item.data.designation,
                  state: item.data.state,
                  phone: item.data.phone || '',
                  gender: item.data.gender || '',
                  pan: item.data.pan || null,
                  uan: item.data.uan || null,
                  bankAccount: item.data.bankAccount || null,
                  ifsc: item.data.ifsc || null,
                  updatedAt: new Date(),
                })
                .where(eq(employees.id, item.data.existingEmployeeId));
              updated++;
              details.push({ row: item.row, status: 'updated' });
            }
          } else if (module === 'attendance') {
            if (item.action === 'create') {
              await subTx.insert(attendances).values({
                employeeId: item.data.employeeId,
                date: item.data.date,
                inTime: item.data.inTime || '09:00',
                outTime: item.data.outTime || '18:00',
                mode: item.data.mode || 'Office',
                status: item.data.status || 'Present',
                source: 'hr',
              });
              added++;
              details.push({ row: item.row, status: 'created' });
            } else if (item.action === 'update') {
              await subTx
                .update(attendances)
                .set({
                  inTime: item.data.inTime,
                  outTime: item.data.outTime,
                  mode: item.data.mode,
                  status: item.data.status,
                  source: 'hr',
                  updatedAt: new Date(),
                })
                .where(and(eq(attendances.employeeId, item.data.employeeId), eq(attendances.date, item.data.date)));
              updated++;
              details.push({ row: item.row, status: 'updated' });
            }
          } else if (module === 'leave') {
            const days = Math.max(1, diffDays(item.data.from, item.data.to) + 1);
            const [lv] = await subTx
              .insert(leaves)
              .values({
                employeeId: item.data.employeeId,
                type: item.data.type,
                from: item.data.from,
                to: item.data.to,
                days,
                reason: item.data.reason || 'Bulk import',
                status: 'Approved',
              })
              .returning({ id: leaves.id });
            const yFrom = +String(item.data.from).slice(0, 4);
            await subTx.insert(leaveYearSplits).values({ leaveId: lv.id, year: yFrom, days });
            added++;
            details.push({ row: item.row, status: 'created' });
          } else if (module === 'payroll') {
            const amt = Number(item.data.amountPaise) || 0;
            const signedAmt = item.data.kind === 'Deduction' ? -Math.abs(amt) : Math.abs(amt);
            await subTx.insert(payrollAdjustments).values({
              employeeId: item.data.employeeId,
              sourcePeriod: item.data.period,
              amountPaise: signedAmt,
              reason: item.data.notes || item.data.label || 'Bulk import',
              status: 'Pending',
            });
            added++;
            details.push({ row: item.row, status: 'created' });
          } else if (module === 'expenses') {
            const code = await nextCode('expense', 'EXP', 4, subTx);
            await subTx.insert(expenses).values({
              employeeId: item.data.employeeId,
              date: item.data.date,
              category: item.data.category,
              amountPaise: item.data.amountPaise,
              description: item.data.description || 'Imported expense',
              status: 'Approved',
            });
            added++;
            details.push({ row: item.row, status: 'created', code });
          }
        });
      } catch (err: any) {
        failed++;
        details.push({ row: item.row, status: 'failed', reason: err.message || 'Database write error' });
      }
    }
  });

  await audit(req, `${module} imported via bulk tool`, module, null, { added, updated, skipped, failed });
  return { added, updated, skipped, failed, details };
}
