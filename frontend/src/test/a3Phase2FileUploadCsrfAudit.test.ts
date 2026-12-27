import { HttpResponse, http } from 'msw';
import { beforeEach, describe, expect, it } from 'vitest';
import { setCsrf, uploadFile } from '../services/api';
import { server } from './setup';

describe('Phase A3.2 — uploadFile cookie-CSRF & retry parity', () => {
  beforeEach(() => {
    setCsrf('initial-csrf-token');
  });

  it('forwards X-CSRF-Token on PUT /files/{id}/content and retries once on CSRF refresh', async () => {
    const fileId = '00000000-0000-0000-0000-00000000a320';
    let putAttempts = 0;
    const seenCsrfHeaders: string[] = [];

    server.use(
      http.post('/api/v1/files/upload-url', () =>
        HttpResponse.json(
          {
            fileId,
            uploadUrl: `/api/v1/files/${fileId}/content`,
            headers: { 'X-Upload-Token': 'up-tok', 'Content-Type': 'application/pdf' },
          },
          { status: 201 },
        ),
      ),
      http.put(`/api/v1/files/${fileId}/content`, ({ request }) => {
        putAttempts += 1;
        seenCsrfHeaders.push(request.headers.get('x-csrf-token') ?? '');
        if (putAttempts === 1) {
          return HttpResponse.json(
            {
              error: {
                code: 'CSRF_INVALID',
                message: 'Missing or invalid Security token (CSRF).',
              },
            },
            { status: 403 },
          );
        }
        return new HttpResponse(null, { status: 204 });
      }),
      http.get('/api/v1/auth/me', () =>
        HttpResponse.json({
          user_id: 'u1',
          company_id: 'c1',
          roles: ['EMPLOYEE'],
          csrf_token: 'refreshed-csrf-token',
        }),
      ),
      http.post(`/api/v1/files/${fileId}/complete`, () =>
        HttpResponse.json({ fileId, status: 'VERIFIED', sha256: 'sha256-ok' }),
      ),
    );

    const samplePdf = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])], 'doc.pdf', {
      type: 'application/pdf',
    });
    const uploaded = await uploadFile(samplePdf, 'document');
    expect(uploaded).toBe(fileId);
    expect(putAttempts).toBe(2);
    expect(seenCsrfHeaders).toEqual(['initial-csrf-token', 'refreshed-csrf-token']);
  });
});
