import { describe, expect, it } from 'vitest';

import { problem } from './problem.ts';

describe('problem', () => {
  it('responde application/problem+json com status e título', async () => {
    const response = problem(404, 'Site não encontrado');
    expect(response.status).toBe(404);
    expect(response.headers.get('content-type')).toBe('application/problem+json');
    expect(await response.json()).toEqual({
      type: 'about:blank',
      title: 'Site não encontrado',
      status: 404,
    });
  });
});
