import crypto from 'node:crypto';

export const MAX_RESUME_BYTES = 5 * 1024 * 1024; // 5 MB
export const ALLOWED_RESUME_MIMES = [
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
] as const;

export type FieldConfidence = 'verified' | 'extracted' | 'needs_verification' | 'unavailable';

export interface EmploymentEntry {
  company: string;
  designation: string;
  startDate: string;
  endDate: string;
  isCurrent: boolean;
  isInternship: boolean;
  durationLabel: string;
}

export interface ParsedResumeData {
  name: string;
  email: string;
  phone: string;
  altPhone: string;
  location: string;
  linkedin: string;
  portfolio: string;
  currentDesignation: string;
  currentCompany: string;
  summary: string;
  department: string;
  totalExperienceMonths: number;
  internshipMonths: number;
  experienceLabel: string;
  experienceUncertain: boolean;
  isFresher: boolean;
  skills: string[];
  education: string[];
  certifications: string[];
  employmentHistory: EmploymentEntry[];
  fieldStatus: Record<string, FieldConfidence>;
}

/** Computes SHA-256 hex digest of a resume buffer for duplicate detection. */
export function computeFileHash(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

/** Validates actual file size, extension, mime type, and magic bytes on the server. */
export function validateResumeBuffer(file: { originalname: string; mimetype: string; size: number; buffer: Buffer }): {
  ext: 'pdf' | 'docx';
  contentType: string;
} {
  if (!file || !file.buffer || file.buffer.length === 0) {
    throw new Error('The uploaded file is empty.');
  }
  if (file.size > MAX_RESUME_BYTES || file.buffer.length > MAX_RESUME_BYTES) {
    throw new Error('File size exceeds the 5 MB limit.');
  }
  const lower = (file.originalname || '').toLowerCase();
  const isPdfMagic = file.buffer.subarray(0, 5).toString('ascii') === '%PDF-';
  const isZipMagic = file.buffer[0] === 0x50 && file.buffer[1] === 0x4b && (file.buffer[2] === 0x03 || file.buffer[2] === 0x05);

  if (lower.endsWith('.pdf') || file.mimetype === 'application/pdf') {
    if (!isPdfMagic) throw new Error('Invalid or corrupted PDF file.');
    return { ext: 'pdf', contentType: 'application/pdf' };
  }
  if (
    lower.endsWith('.docx') ||
    file.mimetype === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    if (!isZipMagic) throw new Error('Invalid or corrupted DOCX file.');
    return { ext: 'docx', contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
  }
  throw new Error('Unsupported file format. Only PDF and DOCX resumes are allowed.');
}

/** Extracts raw text from a validated PDF or DOCX buffer. */
export async function extractResumeText(buffer: Buffer, ext: 'pdf' | 'docx'): Promise<string> {
  if (ext === 'pdf') {
    if (typeof (globalThis as any).DOMMatrix === 'undefined') (globalThis as any).DOMMatrix = class DOMMatrix {};
    if (typeof (globalThis as any).ImageData === 'undefined') (globalThis as any).ImageData = class ImageData {};
    if (typeof (globalThis as any).Path2D === 'undefined') (globalThis as any).Path2D = class Path2D {};
    const { PDFParse } = await import('pdf-parse');
    const parser = new PDFParse({ data: buffer });
    try {
      const result = await parser.getText();
      const text = (result?.text || '').replace(/\u0000/g, '').trim();
      if (!text) {
        throw new Error('Unable to extract text from this PDF. It may be scanned or image-only.');
      }
      return text;
    } catch (err: any) {
      const msg = String(err?.name || err?.message || '');
      if (/password/i.test(msg)) {
        throw new Error('This PDF is password-protected. Please upload an unlocked copy.');
      }
      if (/invalid|corrupt/i.test(msg)) {
        throw new Error('Corrupted or unreadable PDF file.');
      }
      throw new Error(err?.message || 'Unable to extract text from PDF.');
    } finally {
      try {
        await parser.destroy?.();
      } catch {
        // ignore cleanup errors
      }
    }
  }

  try {
    const mammothMod: any = await import('mammoth');
    const mammoth = mammothMod.default || mammothMod;
    const result = await mammoth.extractRawText({ buffer });
    const text = (result?.value || '').trim();
    if (!text) {
      throw new Error('Unable to extract text from this DOCX document.');
    }
    return text;
  } catch (err: any) {
    throw new Error(err?.message || 'Corrupted or unreadable DOCX file.');
  }
}

const MONTHS: Record<string, number> = {
  jan: 0, january: 0,
  feb: 1, february: 1,
  mar: 2, march: 2,
  apr: 3, april: 3,
  may: 4,
  jun: 5, june: 5,
  jul: 6, july: 6,
  aug: 7, august: 7,
  sep: 8, sept: 8, september: 8,
  oct: 9, october: 9,
  nov: 10, november: 10,
  dec: 11, december: 11,
};

function parseMonthYear(raw: string): { year: number; month: number } | null {
  const s = raw.trim().toLowerCase();
  const named = s.match(/(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s*[\s,'./-]*(\d{2,4})/);
  if (named) {
    const m = MONTHS[named[1]];
    let y = Number(named[2]);
    if (y < 100) y += y > 50 ? 1900 : 2000;
    if (m !== undefined && y >= 1970 && y <= 2035) return { year: y, month: m };
  }
  const num = s.match(/\b(0?[1-9]|1[0-2])[/-](\d{4})\b/);
  if (num) {
    const y = Number(num[2]);
    if (y >= 1970 && y <= 2035) return { year: y, month: Number(num[1]) - 1 };
  }
  const yrOnly = s.match(/\b(19[89]\d|20[0-3]\d)\b/);
  if (yrOnly) return { year: Number(yrOnly[1]), month: 0 };
  return null;
}

export function formatMonths(totalMonths: number): string {
  if (totalMonths <= 0) return '0 Months';
  const y = Math.floor(totalMonths / 12);
  const m = totalMonths % 12;
  const parts: string[] = [];
  if (y > 0) parts.push(`${y} Year${y === 1 ? '' : 's'}`);
  if (m > 0) parts.push(`${m} Month${m === 1 ? '' : 's'}`);
  return parts.join(' ');
}

function mergeIntervals(intervals: [number, number][]): number {
  if (!intervals.length) return 0;
  const sorted = [...intervals].sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const prev = merged[merged.length - 1];
    const curr = sorted[i];
    if (curr[0] <= prev[1]) {
      prev[1] = Math.max(prev[1], curr[1]);
    } else {
      merged.push(curr);
    }
  }
  return merged.reduce((sum, [s, e]) => sum + Math.max(0, e - s), 0);
}

const DEPT_KEYWORDS: [string, RegExp][] = [
  ['Human Resources', /\b(human resources?|hr\s+executive|hr\s+manager|talent acquisition|recruiter|payroll|employee relations)\b/i],
  ['Finance', /\b(finance|chartered accountant|financial analyst|treasury|auditor|taxation|gst|tds)\b/i],
  ['Accounts', /\b(accountant|accounts\s+(payable|receivable|executive|manager)|bookkeeping|tally)\b/i],
  ['Sales', /\b(sales\s+(executive|manager|head)|key account|b2b sales|inside sales)\b/i],
  ['Business Development', /\b(business development|bdm|bde|lead generation|client acquisition)\b/i],
  ['Marketing', /\b(marketing|seo|social media|brand manager|digital marketing|content strategist)\b/i],
  ['Real Estate', /\b(real estate|property consultant|leasing|rera|brokerage|channel partner)\b/i],
  ['Legal', /\b(legal counsel|advocate|company secretary|compliance officer|litigation|contracts?)\b/i],
  ['Administration', /\b(admin(?:istration)?\s+(executive|manager)|office manager|facility|front office)\b/i],
  ['Operations', /\b(operations\s+(executive|manager|lead)|supply chain|logistics|procurement)\b/i],
  ['Engineering', /\b(software\s+(engineer|developer)|full[\s-]?stack|backend|frontend|devops|qa engineer|react|node\.?js|python|java)\b/i],
];

const DEGREE_RE = /\b(m\.?tech|b\.?tech|b\.?e\.?|m\.?e\.?|mba|bba|bca|mca|b\.?com|m\.?com|b\.?sc|m\.?sc|b\.?a\.?|m\.?a\.?|ll\.?b|ll\.?m|ph\.?d|chartered accountant|\bca\b|pgdm|diploma|high school|hsc|sslc)\b/i;

const SECTION_HEADING_RE = /^(?:professional\s+|work\s+|core\s+|key\s+|technical\s+|functional\s+|educational\s+|academic\s+)?(?:summary|profile|objective|about(?:\s+me)?|experience|employment(?:\s+history)?|career\s+history|education|academic(?:\s+background|\s+qualifications?)?|skills|competencies|expertise|technologies|certifications?|licenses?|projects?|languages?|awards?|interests?|references?)\s*:?$/i;
const TITLE_ONLY_RE = /^(?:full[\s-]?stack|front[\s-]?end|back[\s-]?end|software|senior|junior|lead|principal|associate|assistant|chief|business|sales|marketing|hr|human\s+resources|finance|accounts|legal|operations|project|product)\s+(?:developer|engineer|manager|executive|analyst|consultant|architect|designer|specialist|coordinator|officer|intern|director|head|lead)$/i;

function toTitleCase(s: string): string {
  return s
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(' ');
}

function extractCandidateName(lines: string[], email: string): { name: string; inferred: boolean } {
  // 1. Explicit "Name: ..." label
  for (const line of lines.slice(0, 15)) {
    const labeled = line.match(/^(?:candidate\s+)?name\s*[:\-]\s*([a-zA-Z][a-zA-Z .'-]{1,46})$/i);
    if (labeled && !SECTION_HEADING_RE.test(labeled[1].trim())) {
      return { name: labeled[1].trim(), inferred: false };
    }
  }

  // 2. Clean header name line (handles 2-column PDFs where right column may appear first)
  for (const line of lines.slice(0, 20)) {
    if (line.length < 3 || line.length > 48) continue;
    if (SECTION_HEADING_RE.test(line) || TITLE_ONLY_RE.test(line)) continue;
    if (/[@\d]|http|linkedin|github|resume|curriculum vitae|cv\b|page\s+\d|^[•\-*]/i.test(line)) continue;
    // Skip "City, ST" or "City, Country" lines like "New York, NY" or "San Francisco, CA"
    if (/^[a-zA-Z .'-]+,\s*[A-Z]{2}$/.test(line)) continue;
    const words = line.split(/\s+/).filter(Boolean);
    if (words.length >= 2 && words.length <= 4 && /^[a-zA-Z][a-zA-Z .'-]+$/.test(line)) {
      return { name: line, inferred: false };
    }
  }

  // 3. Fallback from email local-part if it looks like first.last@...
  if (email && email.includes('@')) {
    const local = email.split('@')[0].replace(/\d+$/, '');
    const parts = local.split(/[._-]+/).filter((p) => p.length >= 2 && /^[a-zA-Z]+$/.test(p));
    if (parts.length >= 2 && parts.length <= 3) {
      return { name: toTitleCase(parts.join(' ')), inferred: true };
    }
  }

  return { name: '', inferred: false };
}

/** Extracts structured, cross-industry candidate information from raw resume text. */
export function parseResumeText(rawText: string): ParsedResumeData {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  // Email
  const emailMatch = rawText.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
  const email = emailMatch ? emailMatch[0].toLowerCase() : '';

  // Phones (Indian & international formats: +1 234 567-890, (234) 567-8901, +91 98765 43210, etc.)
  const phoneCandidates = Array.from(
    rawText.matchAll(/(?<![+\d])(?:\+91[\s.-]?[6-9]\d{4}[\s.-]?\d{5}|(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,5}\)[\s.-]?|\d{2,5}[\s.-])\d{3,5}[\s.-]?\d{3,5}(?:[\s.-]?\d{2,4})?|\d{10})\b/g),
  )
    .map((m) => m[0].trim())
    .filter((raw) => {
      // Ignore year ranges like "2016 - 2020" or zip codes
      if (/^(?:19|20)\d{2}\s*[-–—]\s*(?:19|20)\d{2}$/.test(raw)) return false;
      const digits = raw.replace(/\D/g, '');
      return digits.length >= 9 && digits.length <= 13;
    })
    .map((raw) => raw.replace(/\s+/g, ' ').trim());
  const uniquePhones = Array.from(new Set(phoneCandidates));
  const phone = uniquePhones[0] || '';
  const altPhone = uniquePhones[1] || '';

  // LinkedIn & portfolio
  const linkedinMatch = rawText.match(/(?:https?:\/\/)?(?:www\.)?linkedin\.com\/in\/[a-zA-Z0-9_-]+\/?/i);
  const linkedin = linkedinMatch ? (linkedinMatch[0].startsWith('http') ? linkedinMatch[0] : `https://${linkedinMatch[0]}`) : '';
  const urlMatches = Array.from(rawText.matchAll(/https?:\/\/[^\s,)]+/gi))
    .map((m) => m[0])
    .filter((u) => !/linkedin\.com/i.test(u));
  const portfolio = urlMatches[0] || '';

  // Candidate name
  const { name, inferred: nameInferred } = extractCandidateName(lines, email);

  // Location heuristic (Indian cities/states + general "City, ST" / "City, Country" header lines)
  const indianLocMatch = rawText.match(/\b(Chennai|Bengaluru|Bangalore|Mumbai|Delhi|New Delhi|Hyderabad|Pune|Kolkata|Coimbatore|Madurai|Noida|Gurugram|Gurgaon|Kochi|Ahmedabad|Jaipur|Chandigarh|Indore|Surat|Nagpur|Visakhapatnam|Tamil Nadu|Karnataka|Maharashtra|Telangana)\b/i);
  const cityStateMatch = !indianLocMatch
    ? rawText.match(/\b([A-Z][a-zA-Z]+(?:\s+[A-Z][a-zA-Z]+){0,2},\s*(?:[A-Z]{2}(?:\s+\d{5})?|India|USA|UK|Canada|Singapore|UAE))\b/)
    : null;
  const location = indianLocMatch ? indianLocMatch[0] : cityStateMatch ? cityStateMatch[1].trim() : '';

  // Detect fresher
  const isFresher = /\b(fresher|entry[\s-]?level|recent graduate|no prior experience)\b/i.test(rawText);

  // Extract sections by heading
  const sections: Record<string, string[]> = { general: [] };
  let currentSec = 'general';
  const secPatterns: [string, RegExp][] = [
    ['summary', /^(?:professional\s+)?(?:summary|profile|objective|about(?:\s+me)?)\s*:?$/i],
    ['experience', /^(?:work\s+|professional\s+)?(?:experience|employment(?:\s+history)?|career\s+history)\s*:?$/i],
    ['education', /^(?:education(?:al\s+qualifications?)?|academic(?:\s+background|\s+qualifications?)?)\s*:?$/i],
    ['skills', /^(?:technical\s+|core\s+|key\s+|functional\s+)?(?:skills|competencies|expertise|technologies)\s*:?$/i],
    ['certifications', /^(?:certifications?|licenses?(?:\s*&\s*certifications?)?|professional\s+qualifications?)\s*:?$/i],
  ];

  for (const line of lines) {
    const matched = secPatterns.find(([, re]) => re.test(line));
    if (matched) {
      currentSec = matched[0];
      sections[currentSec] ??= [];
      continue;
    }
    sections[currentSec] ??= [];
    sections[currentSec].push(line);
  }

  const summary = (sections.summary || []).slice(0, 4).join(' ').slice(0, 500);

  // Education
  const eduLines = (sections.education && sections.education.length ? sections.education : lines.filter((l) => DEGREE_RE.test(l)))
    .filter((l) => l.length > 2 && l.length < 180)
    .slice(0, 6);
  const education = Array.from(new Set(eduLines));

  // Certifications
  const certifications = Array.from(new Set((sections.certifications || []).slice(0, 8)));

  // Skills (preserve original cross-industry terms)
  const rawSkillLines = sections.skills || [];
  const skillTokens = rawSkillLines
    .join(', ')
    .split(/[,|•·;\/]+/)
    .map((s) => s.replace(/^[-*\u2022\s]+/, '').trim())
    .filter((s) => s.length >= 2 && s.length <= 42 && !/^\d+$/.test(s));
  const skills = Array.from(new Set(skillTokens)).slice(0, 30);

  // Employment history & overlapping-safe experience calculation
  const now = new Date();
  const nowIdx = now.getFullYear() * 12 + now.getMonth();
  const rangeRe = /((?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s*[\s,'./-]*\d{2,4}|\b(?:0?[1-9]|1[0-2])[/-]\d{4}\b|\b(?:19[89]\d|20[0-3]\d)\b)\s*(?:–|—|-|\bto\b)\s*(present|current|till\s+date|now|(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s*[\s,'./-]*\d{2,4}|\b(?:0?[1-9]|1[0-2])[/-]\d{4}\b|\b(?:19[89]\d|20[0-3]\d)\b)/i;

  const expSource = sections.experience && sections.experience.length ? sections.experience : lines;
  const employmentHistory: EmploymentEntry[] = [];
  const fullTimeIntervals: [number, number][] = [];
  const internIntervals: [number, number][] = [];

  for (let i = 0; i < expSource.length; i++) {
    const line = expSource[i];
    const m = line.match(rangeRe);
    if (!m) continue;
    const startParsed = parseMonthYear(m[1]);
    const isCurrent = /present|current|till\s+date|now/i.test(m[2]);
    const endParsed = isCurrent ? { year: now.getFullYear(), month: now.getMonth() } : parseMonthYear(m[2]);
    if (!startParsed || !endParsed) continue;
    const startIdx = startParsed.year * 12 + startParsed.month;
    const endIdx = Math.max(startIdx + 1, endParsed.year * 12 + endParsed.month + (isCurrent ? 0 : 1));
    if (startIdx > nowIdx) continue;

    // Context lines around the date range (handles "Company, Location\nDesignation\nJan 2020 - Present")
    const contextBefore = expSource[i - 1] || '';
    const contextTwoBefore = expSource[i - 2] || '';
    const cleanedLine = line.replace(rangeRe, '').replace(/[|•()[\],–—-]+$/g, '').trim();
    const isInternship = /\bintern(?:ship)?\b/i.test(`${line} ${contextBefore}`);

    const parts = (cleanedLine || contextBefore).split(/\s+(?:at|@|\||–|—|-)\s+/i).map((p) => p.trim()).filter(Boolean);
    const designation = parts[0] || '';
    let company = parts[1] || (cleanedLine ? contextBefore : '');
    if (!company && !cleanedLine && contextTwoBefore && !SECTION_HEADING_RE.test(contextTwoBefore) && !/^[•\-*]/.test(contextTwoBefore) && !rangeRe.test(contextTwoBefore) && contextTwoBefore.length <= 90) {
      company = contextTwoBefore.split(',')[0].trim();
    }
    const dur = Math.max(1, endIdx - startIdx);

    employmentHistory.push({
      company: company.slice(0, 100),
      designation: designation.slice(0, 100),
      startDate: m[1].trim(),
      endDate: isCurrent ? 'Present' : m[2].trim(),
      isCurrent,
      isInternship,
      durationLabel: formatMonths(dur),
    });

    if (isInternship) internIntervals.push([startIdx, Math.min(endIdx, nowIdx + 1)]);
    else fullTimeIntervals.push([startIdx, Math.min(endIdx, nowIdx + 1)]);
  }

  let totalExperienceMonths = mergeIntervals(fullTimeIntervals);
  const internshipMonths = mergeIntervals(internIntervals);
  let experienceUncertain = employmentHistory.length === 0 && !isFresher;

  // Fallback: explicit "X years Y months experience" statement in text
  if (totalExperienceMonths === 0 && !isFresher) {
    const expStmt = rawText.match(/(\d{1,2}(?:\.\d)?)\s*\+?\s*(?:years?|yrs?)(?:\s*(?:and)?\s*(\d{1,2})\s*(?:months?|mos?))?\s*(?:of\s+)?(?:experience|exp)/i);
    if (expStmt) {
      const yrs = Number(expStmt[1]);
      const mos = Number(expStmt[2] || 0);
      totalExperienceMonths = Math.round(yrs * 12) + mos;
      experienceUncertain = true; // mark for HR verification since not computed from dated records
    }
  }

  const currentJob = employmentHistory.find((e) => e.isCurrent && !e.isInternship) || employmentHistory.find((e) => !e.isInternship) || employmentHistory[0];
  const currentDesignation = currentJob?.designation || '';
  const currentCompany = currentJob?.company || '';

  // Department inference
  let department = '';
  const deptMatch = DEPT_KEYWORDS.find(([, re]) => re.test(`${currentDesignation} ${summary} ${skills.join(' ')}`));
  if (deptMatch) department = deptMatch[0];

  const experienceLabel = isFresher && totalExperienceMonths === 0
    ? 'Fresher'
    : totalExperienceMonths > 0
      ? `${formatMonths(totalExperienceMonths)}${internshipMonths > 0 ? ` (+ ${formatMonths(internshipMonths)} internship)` : ''}`
      : 'Not specified';

  // Per-field verification status indicators
  const fieldStatus: Record<string, FieldConfidence> = {
    name: name ? (nameInferred ? 'needs_verification' : 'extracted') : 'unavailable',
    email: email ? 'extracted' : 'unavailable',
    phone: phone ? 'extracted' : 'unavailable',
    location: location ? 'extracted' : 'unavailable',
    currentDesignation: currentDesignation ? 'extracted' : 'needs_verification',
    currentCompany: currentCompany ? 'extracted' : 'unavailable',
    experienceLabel: totalExperienceMonths > 0 || isFresher ? (experienceUncertain ? 'needs_verification' : 'extracted') : 'needs_verification',
    education: education.length ? 'extracted' : 'unavailable',
    skills: skills.length ? 'extracted' : 'unavailable',
    department: department ? 'extracted' : 'needs_verification',
  };

  return {
    name,
    email,
    phone,
    altPhone,
    location,
    linkedin,
    portfolio,
    currentDesignation,
    currentCompany,
    summary,
    department,
    totalExperienceMonths,
    internshipMonths,
    experienceLabel,
    experienceUncertain,
    isFresher,
    skills,
    education,
    certifications,
    employmentHistory: employmentHistory.slice(0, 12),
    fieldStatus,
  };
}
