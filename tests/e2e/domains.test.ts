import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { CLASSIFY_BATCH, classifyPending } from '../../src/jobs/classify-domains';
import { jobs } from '../../src/store/schema';
import { FAKE_DOMAIN_NAMES, createFakeModel } from '../fixtures/fake-model';
import { DAY1, createHarness } from '../fixtures/harness';

const map = async (h: ReturnType<typeof createHarness>) => (await h.call('GET', '/api/map')).body;
const classifyCalls = (h: ReturnType<typeof createHarness>) => h.calls.filter((c) => c === 'domain_classification').length;

/**
 * 领域归类：AI 归类后立即生效；用户确认或指定过的归属锁定；失败时内容留在“未归类”，之后可重试。
 */
describe('AI 领域归类', () => {
  it('主题图谱生成后整主题归类：新领域默认用第一个候选名，3 个候选都保留', async () => {
    const h = createHarness();
    await h.startTopic();
    const m = await map(h);
    expect(m.domains).toHaveLength(1);
    expect(m.domains[0]).toMatchObject({ parentId: null, name: FAKE_DOMAIN_NAMES[0], candidates: [...FAKE_DOMAIN_NAMES] });
    expect(m.points.every((p: any) => p.domainId === m.domains[0].id && p.domainLocked === false)).toBe(true);
    expect(classifyCalls(h)).toBe(1);
  });

  it('新增的已有知识排队归类，优先放进已有领域；短时间内加入的多条合并成一次请求', async () => {
    const h = createHarness();
    await h.startTopic();
    const before = classifyCalls(h);
    await h.call('POST', '/api/existing-knowledge', { text: '会写 HTML' });
    await h.call('POST', '/api/existing-knowledge', { text: '会用 Git' });
    await h.worker.runUntilIdle();
    expect(classifyCalls(h) - before).toBe(1);
    const m = await map(h);
    expect(m.domains).toHaveLength(1);
    expect(m.existingKnowledge.map((k: any) => k.domainId)).toEqual([m.domains[0].id, m.domains[0].id]);
  });

  it(`待归类的内容超过 ${CLASSIFY_BATCH} 项时分批请求，后一批带上前一批建好的领域树`, async () => {
    // 先用总是失败的模型，让图谱的 15 个知识点和后加的已有知识都留在未归类，凑够两批
    const h = createHarness({ invalid: ['domain_classification'] });
    await h.startTopic();
    for (let i = 0; i < CLASSIFY_BATCH; i++) h.services.knowledge.addExistingKnowledge(`已有知识 ${i}`, DAY1);
    // 再用正常的模型在同一个数据库上归类
    const normal = createFakeModel();
    await classifyPending({ db: h.db, model: normal.model, clock: () => DAY1 });
    expect(normal.calls).toEqual(['domain_classification', 'domain_classification']);
    expect(normal.prompts[0]).toContain('（还没有领域）');
    expect(normal.prompts[1]).toContain(`d1：${FAKE_DOMAIN_NAMES[0]}`);
    const m = await map(h);
    expect(m.domains).toHaveLength(1);
    expect([...m.points, ...m.existingKnowledge].every((x: any) => x.domainId === m.domains[0].id)).toBe(true);
  });

  it('模型始终给不出合法结果时，内容留在未归类，任务不算失败；可以手动重试', async () => {
    const h = createHarness({ invalid: ['domain_classification'] });
    await h.startTopic();
    const m = await map(h);
    expect(m.domains).toEqual([]);
    expect(m.points.every((p: any) => p.domainId === null)).toBe(true);
    expect(h.db.select().from(jobs).where(eq(jobs.type, 'classify_domains')).all().map((j) => j.status)).toEqual(['done']);

    const retry = await h.call('POST', '/api/domains/classify');
    expect(retry.body.pending).toBe(m.points.length);
    expect(h.db.select().from(jobs).where(eq(jobs.status, 'pending')).all().map((j) => j.type)).toContain('classify_domains');
  });

  it('网络错误交给任务队列重试，恢复后照常归类', async () => {
    const h = createHarness({ networkFailures: { domain_classification: 1 } });
    await h.startTopic();
    const m = await map(h);
    expect(m.points.every((p: any) => p.domainId === m.domains[0].id)).toBe(true);
  });

  it('没有内容要归类时不调用模型', async () => {
    const h = createHarness();
    await h.startTopic();
    const before = classifyCalls(h);
    expect((await h.call('POST', '/api/domains/classify')).body).toEqual({ pending: 0 });
    await h.worker.runUntilIdle();
    expect(classifyCalls(h)).toBe(before);
  });
});

describe('领域的人工维护', () => {
  async function classified() {
    const h = createHarness();
    await h.startTopic();
    const m = await map(h);
    return { h, domain: m.domains[0], points: m.points };
  }

  it('可以改选候选名或手动改名，之后的 AI 归类看到的是新名字', async () => {
    const { h, domain } = await classified();
    expect((await h.call('PATCH', `/api/domains/${domain.id}`, { name: FAKE_DOMAIN_NAMES[1] })).body.name).toBe(FAKE_DOMAIN_NAMES[1]);
    expect((await h.call('PATCH', `/api/domains/${domain.id}`, { name: '  我的类型笔记 ' })).body).toMatchObject({ name: '我的类型笔记', candidates: [...FAKE_DOMAIN_NAMES] });
    await h.call('POST', '/api/existing-knowledge', { text: '会写 HTML' });
    await h.worker.runUntilIdle();
    expect(h.prompts.at(-1)).toContain('d1：我的类型笔记');
    expect((await h.call('PATCH', `/api/domains/${domain.id}`, { name: '   ' })).status).toBe(400);
  });

  it('确认或指定归属后锁定；锁定的内容之后不会被 AI 改动', async () => {
    const { h, domain, points } = await classified();
    const mine = (await h.call('POST', '/api/domains', { name: '我的领域', parentId: domain.id })).body;
    const [agree, moved] = points;
    const res = await h.call('POST', '/api/domain-assignments', {
      assignments: [
        { kind: 'point', id: agree.id, domainId: domain.id },
        { kind: 'point', id: moved.id, domainId: mine.id },
      ],
    });
    expect(res.body).toEqual({ assigned: 2 });
    await h.call('POST', '/api/existing-knowledge', { text: '会写 HTML' });
    await h.worker.runUntilIdle();
    const after = (await map(h)).points;
    expect(after.find((p: any) => p.id === agree.id)).toMatchObject({ domainId: domain.id, domainLocked: true });
    expect(after.find((p: any) => p.id === moved.id)).toMatchObject({ domainId: mine.id, domainLocked: true });
    expect(after.find((p: any) => p.id === points[2].id).domainLocked).toBe(false);
  });

  it('指定到不存在的领域或内容时拒绝，什么都不改', async () => {
    const { h, domain, points } = await classified();
    expect((await h.call('POST', '/api/domain-assignments', { assignments: [{ kind: 'point', id: points[0].id, domainId: 'nope' }] })).status).toBe(404);
    expect((await h.call('POST', '/api/domain-assignments', {
      assignments: [
        { kind: 'point', id: points[0].id, domainId: domain.id },
        { kind: 'existing', id: 'nope', domainId: domain.id },
      ],
    })).status).toBe(404);
    expect((await map(h)).points[0].domainLocked).toBe(false);
  });

  it('新建领域：可作为顶层或挂在已有领域下，最深 5 层', async () => {
    const { h, domain } = await classified();
    expect((await h.call('POST', '/api/domains', { name: '新顶层', parentId: null })).body).toMatchObject({ parentId: null, name: '新顶层', candidates: ['新顶层'] });
    let parentId = domain.id;
    for (let depth = 2; depth <= 5; depth++) parentId = (await h.call('POST', '/api/domains', { name: `第 ${depth} 层`, parentId })).body.id;
    const tooDeep = await h.call('POST', '/api/domains', { name: '第 6 层', parentId });
    expect(tooDeep.status).toBe(409);
    expect((await h.call('POST', '/api/domains', { name: '无父', parentId: 'nope' })).status).toBe(404);
  });

  it('只能删除空领域：有内容或有子领域时拒绝', async () => {
    const { h, domain } = await classified();
    expect((await h.call('DELETE', `/api/domains/${domain.id}`)).status).toBe(409);
    const empty = (await h.call('POST', '/api/domains', { name: '空领域', parentId: domain.id })).body;
    const parent = (await h.call('POST', '/api/domains', { name: '有子领域', parentId: null })).body;
    await h.call('POST', '/api/domains', { name: '子领域', parentId: parent.id });
    expect((await h.call('DELETE', `/api/domains/${parent.id}`)).status).toBe(409);
    expect((await h.call('DELETE', `/api/domains/${empty.id}`)).body).toEqual({ ok: true });
    expect((await map(h)).domains.map((d: any) => d.id)).not.toContain(empty.id);
  });
});
