import { describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { ClosePositionButton } from '../features/org/ClosePositionButton';
import { server } from './setup';
import { renderWithProviders, screen, userEvent, waitFor } from './testUtils';

const position = {
  position_id: 'p1',
  company_id: 'c1',
  position_code: 'POS-1',
  designation_id: 'd1',
  branch_id: 'b1',
  department_id: null,
  team_id: null,
  grade_id: null,
  reports_to_position_id: null,
  position_status: 'VACANT' as const,
  valid_from: '2026-01-01',
  valid_until: null,
};

describe('HR-FR-002 — closing a position', () => {
  it('asks before closing and then closes it', async () => {
    let closed = 0;
    server.use(
      http.get('/api/v1/auth/csrf', () => HttpResponse.json({ csrf_token: 'test' })),
      http.post('/api/v1/org/positions/p1/close', () => {
        closed += 1;
        return HttpResponse.json({ ...position, position_status: 'CLOSED' });
      }),
    );
    const user = userEvent.setup();
    renderWithProviders(<ClosePositionButton position={position} />);
    await user.click(screen.getByRole('button', { name: 'Close position POS-1' }));
    expect(closed).toBe(0);
    await user.click(screen.getByRole('button', { name: 'Close position' }));
    await waitFor(() => expect(closed).toBe(1));
  });
});
