import { describe, expect, it } from 'vitest';
import { DAY1, createHarness } from '../fixtures/harness';

describe('服务端时间来源', () => {
  it.each(['2000-01-01T00:00:00Z', '2040-01-01T00:00:00Z', 'invalid'])('请求中的旧模拟时间 %s 不改变记录时间', async (header) => {
    const { app, db } = createHarness();
    try {
      const response = await app.request('/api/topic-drafts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Dev-Now': header },
        body: JSON.stringify({ idea: '学习如何阅读代码' }),
      });
      expect(response.status).toBe(201);
      expect(await response.json()).toMatchObject({
        createdAt: DAY1.toISOString(),
        updatedAt: DAY1.toISOString(),
      });
    } finally {
      db.$client.close();
    }
  });
});
