import { describe, expect, it } from 'vitest';
import { createHarness } from '../fixtures/harness';
import { MCQ } from '../fixtures/fake-model';

async function download(h: ReturnType<typeof createHarness>) {
  const response = await h.app.request('/api/backups/download');
  expect(response.status).toBe(200);
  expect(response.headers.get('Content-Type')).toBe('application/gzip');
  expect(response.headers.get('Content-Disposition')).toContain('attachment;');
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  return Buffer.from(await response.arrayBuffer());
}

function upload(h: ReturnType<typeof createHarness>, action: 'preview' | 'restore', data: Uint8Array) {
  return h.app.request(`/api/backups/${action}`, {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: new Uint8Array(data),
  });
}

describe('页面中的备份与恢复接口', () => {
  it('直接下载压缩备份，经预览和导入后可继续使用原主题', async () => {
    const source = createHarness();
    const topicId = await source.startTopic('我的学习资料');
    const data = await download(source);
    expect([...data.subarray(0, 2)]).toEqual([0x1f, 0x8b]);
    const target = createHarness();
    const preview = await upload(target, 'preview', data);
    expect(preview.status).toBe(200);
    expect(await preview.json()).toMatchObject({ topics: 1, overwrittenRecords: 0 });
    expect((await target.call('GET', '/api/topics')).body.topics).toEqual([]);
    const restored = await upload(target, 'restore', data);
    expect(restored.status).toBe(200);
    expect((await target.call('GET', '/api/topics')).body.topics).toMatchObject([{ id: topicId, title: '我的学习资料' }]);
    const session = (await target.call('POST', '/api/sessions/next', {})).body.session;
    expect(session.items.length).toBeGreaterThan(0);
    expect(target.calls).toEqual([]);
  });

  it('作答仍在等待模型时拒绝覆盖，作答完成后允许恢复', async () => {
    const h = createHarness();
    await h.startTopic();
    const data = await download(h);
    const session = (await h.call('POST', '/api/sessions/next', {})).body.session;
    const item = session.items.find((entry: any) => entry.question.type === 'short_answer');
    expect(item).toBeDefined();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const generate = h.model.generate;
    h.model.generate = async request => {
      entered.resolve();
      await release.promise;
      return generate(request);
    };
    const writing = h.call('POST', '/api/attempts', { sessionId: session.id, itemId: item.id, answer: { text: '我还不清楚' } });
    await entered.promise;
    try {
      const response = await upload(h, 'restore', data);
      expect(response.status).toBe(409);
      expect((await response.json()).error).toContain('正在进行');
    } finally {
      release.resolve();
    }
    expect((await writing).status).toBe(201);
    expect((await upload(h, 'restore', data)).status).toBe(200);
  });

  it('错误文件类型和损坏压缩内容不能触发恢复', async () => {
    const h = createHarness();
    const invalidType = await h.call('POST', '/api/backups/restore', { package: '不是备份' });
    expect(invalidType.status).toBe(415);
    expect((await upload(h, 'restore', new Uint8Array([1, 2, 3]))).status).toBe(400);
    expect((await h.call('GET', '/api/topics')).body.topics).toEqual([]);
  });

  it('备份后重新生成并作答，再恢复时同一课程位置只显示备份条目，新增课程和作答本体仍保留', async () => {
    const h = createHarness();
    try {
      await h.startTopic();
      const session = (await h.call('POST', '/api/sessions/next', {})).body.session;
      const original = session.items.find((entry: any) => entry.question.type === 'mcq');
      const data = await download(h);
      const regenerated = await h.call('POST', `/api/sessions/${session.id}/items/${original.id}/regenerate`);
      expect(regenerated.status).toBe(200);
      const replacement = regenerated.body.item;
      expect(replacement.id).not.toBe(original.id);
      const answer = await h.call('POST', '/api/attempts', { sessionId: session.id, itemId: replacement.id, answer: { choice: MCQ.answerIndex } });
      if (answer.body.needsRating) await h.call('POST', `/api/attempts/${answer.body.attemptId}/rating`, { selfRating: 'good' });
      const savedItem = h.db.$client.prepare('SELECT * FROM items WHERE id = ?').get(replacement.id);
      const savedAnswers = h.db.$client.prepare('SELECT * FROM attempts WHERE item_id = ?').all(replacement.id);
      expect(savedAnswers).toHaveLength(1);
      const preview = await upload(h, 'preview', data);
      expect(preview.status).toBe(200);
      const counts = await preview.json();
      expect((await upload(h, 'restore', data)).status).toBe(200);
      const restored = (await h.call('POST', '/api/sessions/next', {})).body.session;
      expect(restored.id).toBe(session.id);
      expect(restored.items.map((entry: any) => entry.id)).toEqual(session.items.map((entry: any) => entry.id));
      expect(h.db.$client.prepare('SELECT position FROM session_items WHERE session_id = ? GROUP BY position HAVING count(*) > 1').all(session.id)).toEqual([]);
      expect(h.db.$client.prepare('SELECT * FROM items WHERE id = ?').get(replacement.id)).toEqual(savedItem);
      expect(h.db.$client.prepare('SELECT * FROM attempts WHERE item_id = ?').all(replacement.id)).toEqual(savedAnswers);
      expect(counts.addedRecords).toBe(0);
      expect(counts.overwrittenRecords).toBe(counts.records);
    } finally { h.db.$client.close(); }
  });
});
