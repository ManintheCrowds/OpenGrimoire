import { afterEach, describe, expect, it, vi } from 'vitest';
import { logAccessDenied } from './access-denial-log';

vi.mock('server-only', () => ({}));

// Placeholder values only.
const KEY = 'placeholder-graph-key';

describe('logAccessDenied', () => {
  afterEach(() => vi.restoreAllMocks());

  it('logs the route path only: no query string, no key, no headers', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const request = new Request(`http://localhost/api/brain-map/graph?x-brain-map-key=${KEY}`, {
      headers: { 'x-brain-map-key': KEY, authorization: `Bearer ${KEY}` },
    });
    logAccessDenied({ request, gate: 'brain_map', reason: 'invalid_secret', status: 401 });

    expect(info).toHaveBeenCalledOnce();
    const line = String(info.mock.calls[0][0]);
    expect(line).not.toContain(KEY);
    expect(JSON.parse(line)).toEqual({
      event: 'access_denied',
      gate: 'brain_map',
      route: '/api/brain-map/graph',
      reason: 'invalid_secret',
      status: 401,
    });
  });
});
