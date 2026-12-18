import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearTestMailbox,
  getEmailStatus,
  sendOfferLetter,
  sendUserInvitation,
  testMailbox,
} from '../src/services/email.js';

describe('email service & SMTP transport', () => {
  beforeEach(() => {
    clearTestMailbox();
  });

  it('detects email configuration accurately and provides truthful status', () => {
    const status = getEmailStatus();
    expect(status).toHaveProperty('configured');
    expect(status).toHaveProperty('statusText');
    expect(status).toHaveProperty('missingVariables');
  });

  it('sends user setup invitation to in-memory test mailbox in test environment', async () => {
    const result = await sendUserInvitation({
      to: 'newuser@dnasset.com',
      name: 'New User',
      setupUrl: 'http://localhost:5173/auth/setup?token=test-token-123',
      isReset: false,
    });

    expect(result.ok).toBe(true);
    expect(result.status).toBe('provider_accepted');
    expect(testMailbox.length).toBe(1);
    expect(testMailbox[0].to).toBe('newuser@dnasset.com');
    expect(testMailbox[0].subject).toContain('Welcome to DNAsset HRMS');
    expect(testMailbox[0].html).toContain('http://localhost:5173/auth/setup?token=test-token-123');
  });

  it('sends password reset invitation with appropriate subject and body', async () => {
    const result = await sendUserInvitation({
      to: 'existing@dnasset.com',
      name: 'Existing User',
      setupUrl: 'http://localhost:5173/auth/setup?token=reset-token-456',
      isReset: true,
    });

    expect(result.ok).toBe(true);
    expect(testMailbox.length).toBe(1);
    expect(testMailbox[0].subject).toContain('Reset your DNAsset HRMS password');
    expect(testMailbox[0].html).toContain('reset-token-456');
  });

  it('sends offer letter with attached PDF to candidate email', async () => {
    const fakePdf = Buffer.from('%PDF-1.4 mock pdf content');
    const result = await sendOfferLetter({
      to: 'candidate@example.com',
      candidateName: 'Priya Sharma',
      designation: 'Staff Product Designer',
      letterText: 'Dear Priya Sharma, We are pleased to offer you...',
      pdfBuffer: fakePdf,
    });

    expect(result.ok).toBe(true);
    expect(testMailbox.length).toBe(1);
    expect(testMailbox[0].to).toBe('candidate@example.com');
    expect(testMailbox[0].subject).toContain('Staff Product Designer');
    expect(testMailbox[0].attachments?.length).toBe(1);
    expect(testMailbox[0].attachments?.[0].filename).toBe('Offer-Letter-Priya-Sharma.pdf');
  });
});
