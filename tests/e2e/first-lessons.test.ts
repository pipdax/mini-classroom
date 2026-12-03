import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { fillPool } from '../../src/jobs/fill-pool';
import { settingsSource } from '../../src/settings';
import { insertItem } from '../../src/store/repo';
import { items, knowledgePoints } from '../../src/store/schema';
import { createHarness, DAY1 } from '../fixtures/harness';

describe('可分享的有效首讲', () => {
  it('首次生成后固定首讲，后续讲解不能取代它', async () => {
    const h = createHarness();
    await h.startTopic();
    const first = h.db.select().from(items).all().find(item => item.kind === 'lesson')!;
    const later = insertItem(h.db, {
      knowledgePointId: first.knowledgePointId, kind: 'lesson', form: first.form,
      questionForm: first.questionForm, estSeconds: first.estSeconds, content: first.content as any,
    }, new Date(DAY1.getTime() + 60_000));
    expect(later).not.toBe(first.id);
    expect(h.db.select().from(knowledgePoints).where(eq(knowledgePoints.id, first.knowledgePointId)).get()?.firstLessonId).toBe(first.id);
  });

  it('首次课堂按要求改写、再单项重新生成时，首讲始终指向替换后的内容', async () => {
    const h = createHarness();
    await h.startTopic();
    const session = (await h.call('POST', '/api/sessions/next', { guidance: '用生活中的例子讲解' })).body.session;
    const original = session.items[0];
    const point = () => h.db.select().from(knowledgePoints).where(eq(knowledgePoints.id, original.knowledgePointId)).get()!;
    expect(point().firstLessonId).toBe(original.id);
    const response = await h.call('POST', `/api/sessions/${session.id}/items/${original.id}/regenerate`);
    expect(response.status).toBe(200);
    expect(point().firstLessonId).toBe(response.body.item.id);
    expect(point().firstLessonId).not.toBe(original.id);
    expect(h.db.select().from(items).where(eq(items.id, original.id)).get()?.status).toBe('void');
  });

  it('导入首讲在低复习力度下仍可直接学习，不重新生成同一讲解', async () => {
    const h = createHarness();
    await h.startTopic();
    const first = h.db.select().from(items).all().find(item => item.kind === 'lesson' && item.questionForm === 'short_answer')!;
    expect(first).toBeDefined();
    h.db.update(items).set({ imported: true }).where(eq(items.kind, 'lesson')).run();
    await h.call('PUT', '/api/settings', { reviewIntensity: 'low' });
    const before = h.calls.length;
    await fillPool({ db: h.db, model: h.model, settings: settingsSource(h.db, {}), clock: () => DAY1, illustrations: false }, DAY1);
    const session = (await h.call('POST', '/api/sessions/next', { fresh: true })).body.session;
    expect(session.items.some((item: any) => item.id === first.id)).toBe(true);
    expect(h.calls.slice(before).filter(call => call === 'lesson')).toHaveLength(0);
  });
});
