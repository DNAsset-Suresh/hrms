import { Anthropic } from '@anthropic-ai/sdk';
import { loadEnv } from '../config/env.js';
import { amountInWords, formatINR } from '../utils/money.js';
import { structureFor, rulesFor } from './statutory.js';
import { getSettings } from './settings.js';
import { unavailable, unprocessable } from '../utils/errors.js';

export const OFFER_TEMPLATES: Record<string, { label: string; clauses: string[] }> = {
  general: { label: 'General', clauses: ['You will be on probation for six months from your date of joining.', 'Either party may end employment by giving notice as per company policy, currently {{noticeDays}} days after confirmation.'] },
  engineering: { label: 'Engineering', clauses: ['You will be on probation for six months from your date of joining.', 'Work product, code and inventions created in the course of employment belong to the company.', 'You may be required to participate in an on-call rotation for production systems.'] },
  sales: { label: 'Sales', clauses: ['You will be on probation for six months.', 'Variable incentive, if any, is governed by the sales incentive plan issued separately and is not part of the CTC below unless stated.', 'Customer relationships and data remain company property.'] },
  hr: { label: 'Human Resources', clauses: ['You will be on probation for six months.', 'You will handle confidential employee information and must follow the data-protection policy.'] },
  finance: { label: 'Finance', clauses: ['You will be on probation for six months.', 'You must comply with the company’s financial controls and delegation-of-authority policy.'] },
  legal: { label: 'Legal', clauses: ['You will be on probation for six months.', 'You must disclose any existing professional engagements and avoid conflicts of interest.'] },
  management: { label: 'Management', clauses: ['You will be on probation for three months.', 'Notice period after confirmation is {{noticeDays}} days or as agreed in writing.', 'You will be responsible for the conduct and performance of your team.'] },
};

export type OfferFacts = { candidateName: string; designation: string; dept: string; location: string; joiningDate: string; ctcPaise: number; template: string };

const fmtDate = (d: string) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/** Deterministic letter generation: works with no AI credentials. */
export async function generateOffer(f: OfferFacts) {
  const s = await getSettings();
  const t = OFFER_TEMPLATES[f.template] || OFFER_TEMPLATES.general;
  const { rules } = await rulesFor(f.joiningDate);
  const st = structureFor(rules, f.ctcPaise, s.payroll as any);
  const clauses = t.clauses.map((c, i) => `${i + 1}. ${c.replace('{{noticeDays}}', String(s.noticeDays))}`).join('\n');
  const row = (l: string, m: number) => `${l.padEnd(28)}${formatINR(m).padStart(14)}${formatINR(m * 12).padStart(16)}`;
  return `${s.company}
${s.address || ''}

Date: ${fmtDate(new Date().toISOString().slice(0, 10))}

Dear ${f.candidateName},

Offer of employment: ${f.designation}

We are pleased to offer you the position of ${f.designation} in our ${f.dept} team${f.location ? `, based at ${f.location}` : ''}. Your expected date of joining is ${fmtDate(f.joiningDate)}.

Your annual cost to company (CTC) will be ${formatINR(f.ctcPaise)} (Rupees ${amountInWords(f.ctcPaise)} only), as detailed in Annexure A.

Terms
${clauses}

This offer is subject to satisfactory background and reference checks and submission of the documents listed in your joining checklist. Please confirm your acceptance by signing and returning a copy of this letter.

We look forward to welcoming you to ${s.company}.

For ${s.company}

Authorised signatory
Human Resources

Annexure A: Salary structure
${'Component'.padEnd(28)}${'Monthly'.padStart(14)}${'Annual'.padStart(16)}
${row('Basic', st.basic)}
${row('House rent allowance', st.hra)}
${row('Special allowance', st.special)}
${row('Gross salary', st.gross)}
${row('Employer PF contribution', st.employerPf)}
${'Total CTC'.padEnd(28)}${formatINR(st.monthlyPaise).padStart(14)}${formatINR(f.ctcPaise).padStart(16)}

Statutory deductions (PF, ESI, professional tax, income tax) apply as per law and company policy.`;
}

/** Facts that must survive AI polishing verbatim. */
export function requiredFacts(f: OfferFacts) {
  return [f.candidateName, f.designation, fmtDate(f.joiningDate), formatINR(f.ctcPaise)];
}

/**
 * Optional AI polishing. The draft is never modified unless the AI output keeps
 * every protected fact and the full annexure; on any failure the caller keeps
 * the saved draft untouched.
 */
export async function polishWithAI(body: string, f: OfferFacts) {
  const env = loadEnv();
  if (!env.anthropic) throw unavailable('AI polishing is not configured (ANTHROPIC_API_KEY is not set). The template letter is ready to use as is.');
  const AnthropicClient: any = Anthropic || (Anthropic as any).default;
  const client = new AnthropicClient({ apiKey: env.anthropic.apiKey, timeout: 60_000, maxRetries: 1 });
  const annexIdx = body.indexOf('Annexure A');
  const letter = annexIdx > 0 ? body.slice(0, annexIdx) : body;
  const annex = annexIdx > 0 ? body.slice(annexIdx) : '';
  const msg = await client.messages.create({
    model: env.anthropic.model,
    max_tokens: 4000,
    output_config: { effort: 'low' },
    system:
      'You edit Indian employment offer letters for clarity and a warm, professional tone. Keep every name, date, amount, designation and numbered clause meaning exactly as given. Do not add new terms, benefits, legal promises or figures. Return only the revised letter text, no commentary.',
    messages: [{ role: 'user', content: `Polish this offer letter:\n\n${letter}` }],
  } as any);
  if ((msg as any).stop_reason === 'refusal' || (msg as any).stop_reason === 'max_tokens') throw unprocessable('AI polishing did not complete. Your saved draft is unchanged.');
  const text = (msg.content as any[]).filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
  const missing = requiredFacts(f).filter((fact) => !text.includes(fact));
  if (!text || missing.length) throw unprocessable(`AI output changed protected details (${missing.join(', ') || 'empty response'}). Your saved draft is unchanged.`);
  return `${text}\n\n${annex}`.trim();
}
