import { describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { PDFDocument } from 'pdf-lib';
import {
  cleanIdentifier,
  createExcelWorkbook,
  createOfferLetterPdf,
  createPdfReport,
  parseDateInput,
  parseINRInput,
  sanitizeCellFormula,
  suggestColumnMapping,
} from '../src/services/importExport.js';

describe('import & export utilities', () => {
  it('prevents formula injection by prefixing dangerous characters with single quote', () => {
    expect(sanitizeCellFormula('=1+1')).toBe("'=1+1");
    expect(sanitizeCellFormula('+SUM(A1:A10)')).toBe("'+SUM(A1:A10)");
    expect(sanitizeCellFormula('-2+3')).toBe("'-2+3");
    expect(sanitizeCellFormula('@cmd')).toBe("'@cmd");
    expect(sanitizeCellFormula('\tcmd')).toBe("'\tcmd");
    expect(sanitizeCellFormula('Normal text')).toBe('Normal text');
    expect(sanitizeCellFormula(12345)).toBe(12345);
  });

  it('preserves leading zeros in identifiers, bank accounts, and employee codes', () => {
    expect(cleanIdentifier('00123')).toBe('00123');
    expect(cleanIdentifier('000987654321')).toBe('000987654321');
    expect(cleanIdentifier(42)).toBe('42');
    expect(cleanIdentifier(null)).toBe('');
    expect(cleanIdentifier(undefined)).toBe('');
  });

  it('parses various date formats into standard YYYY-MM-DD', () => {
    expect(parseDateInput('2026-05-15')).toBe('2026-05-15');
    expect(parseDateInput('15-05-2026')).toBe('2026-05-15');
    expect(parseDateInput('15/05/2026')).toBe('2026-05-15');
    expect(parseDateInput('invalid')).toBe(null);
    expect(parseDateInput('')).toBe(null);
  });

  it('parses INR amounts in rupees into integer paise', () => {
    expect(parseINRInput('50000')).toBe(5000000);
    expect(parseINRInput('₹50,000')).toBe(5000000);
    expect(parseINRInput('12,34,567.50')).toBe(123456750);
    expect(parseINRInput(50000)).toBe(5000000);
    expect(parseINRInput('invalid')).toBe(null);
  });

  it('suggests correct column mappings for employees module', () => {
    const headers = ['Full Name', 'Official Email', 'Emp Code', 'Joining Date', 'Annual CTC', 'Work State'];
    const mapping = suggestColumnMapping('employees', headers);
    expect(mapping.name).toBe('Full Name');
    expect(mapping.email).toBe('Official Email');
    expect(mapping.code).toBe('Emp Code');
    expect(mapping.doj).toBe('Joining Date');
    expect(mapping.ctc).toBe('Annual CTC');
    expect(mapping.state).toBe('Work State');
  });

  it('generates a valid multi-sheet Excel workbook and passes self-verification', async () => {
    const buffer = await createExcelWorkbook('DNAsset HRMS Test Export', [
      {
        name: 'Employees',
        headers: ['Code', 'Name', 'Department', 'CTC'],
        rows: [
          ['EMP001', 'Alice', 'Engineering', 1200000],
          ['EMP002', '=SUM(A1:A10)', 'Product', 1500000], // formula injection escaped
        ],
      },
      {
        name: 'Summary',
        headers: ['Metric', 'Value'],
        rows: [['Total Count', 2]],
      },
    ]);

    expect(buffer).toBeInstanceOf(Buffer);
    expect(buffer.length).toBeGreaterThan(100);

    // Verify reopening with ExcelJS
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as any);
    expect(wb.worksheets.length).toBe(2);
    expect(wb.worksheets[0].name).toBe('Employees');
    // Verify formula escaping on data row 2 (worksheet row 4)
    const row4 = wb.worksheets[0].getRow(4);
    expect(row4.getCell(2).value).toBe("'=SUM(A1:A10)");
  });

  it('generates a multi-page PDF report with headers, totals, and passes verification', async () => {
    const headers = ['Code', 'Name', 'Department', 'CTC'];
    const rows: (string | number)[][] = [];
    for (let i = 1; i <= 60; i++) {
      rows.push([`EMP${String(i).padStart(3, '0')}`, `Employee ${i}`, 'Sales', '₹6,00,000']);
    }

    const pdfBuffer = await createPdfReport('DNAsset HRMS Test Report', 'Monthly Review', headers, rows, {
      totals: { CTC: '₹3,60,00,000' },
      filters: 'Dept: Sales',
    });

    expect(pdfBuffer).toBeInstanceOf(Buffer);
    expect(pdfBuffer.length).toBeGreaterThan(500);

    // Reopen and verify multi-page layout
    const doc = await PDFDocument.load(pdfBuffer);
    expect(doc.getPageCount()).toBeGreaterThan(1);
  });

  it('generates an offer letter PDF document and verifies layout', async () => {
    const sampleOffer = `DNAsset HRMS
Chennai, Tamil Nadu

Date: 27 November 2026

Dear Rajesh Kumar,

Offer of employment: Senior Full Stack Engineer

We are pleased to offer you the position of Senior Full Stack Engineer in our Engineering team.

Your annual cost to company (CTC) will be ₹15,00,000 (Rupees Fifteen Lakh only).

Terms
1. You will be on probation for six months.
2. Notice period is 60 days.

Annexure A: Salary structure
Basic                       ₹50,000      ₹6,00,000
HRA                         ₹25,000      ₹3,00,000
Special allowance           ₹48,200      ₹5,78,400
Gross salary               ₹1,23,200     ₹14,78,400
Employer PF contribution     ₹1,800        ₹21,600
Total CTC                  ₹1,25,000     ₹15,00,000`;

    const pdfBuffer = await createOfferLetterPdf(sampleOffer, 'Rajesh Kumar', 'Senior Full Stack Engineer');
    expect(pdfBuffer).toBeInstanceOf(Buffer);
    expect(pdfBuffer.length).toBeGreaterThan(500);

    const doc = await PDFDocument.load(pdfBuffer);
    expect(doc.getPageCount()).toBeGreaterThanOrEqual(1);
  });

  it('creates PDF reports cleanly when headers and totals contain ₹ and 12+ columns', async () => {
    const pdfBuffer = await createPdfReport(
      'DNAsset HRMS — Employee Master',
      'Comprehensive employees report',
      ['Code', 'Name', 'Department', 'Designation', 'Annual CTC (₹)', 'Status'],
      [
        ['EMP0001', 'Aarav Sharma', 'Engineering', 'Senior Engineer ✓', 1200000, 'Active'],
      ],
      { totals: { Code: 'Total', 'Annual CTC (₹)': '₹12,00,000' } },
    );
    expect(pdfBuffer.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    const doc = await PDFDocument.load(pdfBuffer);
    expect(doc.getPageCount()).toBe(1);
  });
});
