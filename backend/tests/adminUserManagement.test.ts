import { describe, expect, it } from 'vitest';
import { checkPasswordPolicy, hashPassword, verifyPassword } from '../src/services/auth.js';

describe('Admin configuration and user management security', () => {
  it('enforces strong password policy', () => {
    // Too short
    expect(() => checkPasswordPolicy('Ab1!short', 'user@example.com')).toThrow();
    // No letters
    expect(() => checkPasswordPolicy('1234567890123', 'user@example.com')).toThrow();
    // No digits
    expect(() => checkPasswordPolicy('NoDigitsHereAtAll!@#', 'user@example.com')).toThrow();
    // Starts with guessable word
    expect(() => checkPasswordPolicy('adminSuperPass123', 'user@example.com')).toThrow();
    // Contains username
    expect(() => checkPasswordPolicy('userSecretPass123', 'user@example.com')).toThrow();

    // Valid strong password
    expect(() => checkPasswordPolicy('SuperStr0ngPass!2026', 'user@example.com')).not.toThrow();
  });

  it('hashes passwords with scrypt and verifies correctly', async () => {
    const raw = 'SecurePassword#2026';
    const hashed = await hashPassword(raw);
    expect(hashed).toMatch(/^scrypt\$65536\$/);

    const match = await verifyPassword(hashed, raw);
    expect(match).toBe(true);

    const wrong = await verifyPassword(hashed, 'WrongPassword#2026');
    expect(wrong).toBe(false);
  });
});
