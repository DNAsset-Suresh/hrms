import { describe, expect, it } from 'vitest';
import { parseResumeText } from '../src/services/resumeParser.js';

describe('Resume parser extraction', () => {
  it('extracts name, international phone, location, and multi-line company/designation from 2-column resumes', () => {
    const sample = `
      San Francisco, CA 12345
      +1 234 567-890
      first.last@resumeworded.com
      linkedin.com/in/resumeworded
      SKILLS
      Blackboard Software, Apache Ant, Microsoft PowerShell, ABAP, MYSQL
      First Last
      Full-Stack Developer
      EXPERIENCE
      Resume Worded, New York, NY
      Full-Stack Developer
      January 2020 - Present
      Growthsi, Remote
      Web Developer
      July 2016 - January 2020
      EDUCATION
      Resume Worded University
      Master of Software Engineering
    `;

    const parsed = parseResumeText(sample);
    expect(parsed.name).toBe('First Last');
    expect(parsed.email).toBe('first.last@resumeworded.com');
    expect(parsed.phone).toBe('+1 234 567-890');
    expect(parsed.location).toBe('San Francisco, CA 12345');
    expect(parsed.currentDesignation).toBe('Full-Stack Developer');
    expect(parsed.currentCompany).toBe('Resume Worded');
    expect(parsed.department).toBe('Engineering');
    expect(parsed.fieldStatus.name).toBe('extracted');
    expect(parsed.fieldStatus.phone).toBe('extracted');
    expect(parsed.fieldStatus.currentCompany).toBe('extracted');
  });

  it('falls back to email name when header name is missing and marks needs_verification', () => {
    const sample = `
      EXPERIENCE
      HR Executive - Acme Corp
      Jan 2022 - Present
      arun.kumar@example.com
      +91 98765 43210
      Bengaluru
    `;

    const parsed = parseResumeText(sample);
    expect(parsed.name).toBe('Arun Kumar');
    expect(parsed.fieldStatus.name).toBe('needs_verification');
    expect(parsed.phone).toBe('+91 98765 43210');
    expect(parsed.location).toBe('Bengaluru');
    expect(parsed.currentDesignation).toBe('HR Executive');
    expect(parsed.currentCompany).toBe('Acme Corp');
  });
});
