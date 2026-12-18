import { describe, expect, it } from 'vitest';
import { requiredFacts, type OfferFacts } from '../src/services/offers.js';
import { polishOfferWithGemini } from '../src/services/gemini.js';

describe('Google Gemini AI offer polishing', () => {
  const sampleFacts: OfferFacts = {
    candidateName: 'Amit Patel',
    designation: 'Senior DevOps Architect',
    dept: 'Engineering',
    location: 'Bangalore',
    joiningDate: '2026-12-01',
    ctcPaise: 240000000, // ₹24,00,000
    template: 'engineering',
  };

  it('extracts required facts that must survive AI polishing verbatim', () => {
    const facts = requiredFacts(sampleFacts);
    expect(facts).toContain('Amit Patel');
    expect(facts).toContain('Senior DevOps Architect');
    expect(facts).toContain('1 December 2026');
    expect(facts).toContain('₹24,00,000');
  });

  it('rejects empty offer bodies before calling API', async () => {
    await expect(polishOfferWithGemini('', sampleFacts)).rejects.toThrow('Draft offer body is empty');
    await expect(polishOfferWithGemini('   ', sampleFacts)).rejects.toThrow('Draft offer body is empty');
  });

  it('rejects excessively long content to protect token limits', async () => {
    const hugeBody = 'A'.repeat(25000);
    await expect(polishOfferWithGemini(hugeBody, sampleFacts)).rejects.toThrow('exceeds the maximum allowable length');
  });
});
