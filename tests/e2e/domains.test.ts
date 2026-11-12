import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { CLASSIFY_BATCH, classifyPending } from '../../src/jobs/classify-domains';
import { jobs } from '../../src/store/schema';
import { MAX_REVIEW_POINTS } from '../../src/server/domains';
import { CORRECT_MARK, FAKE_DOMAIN_NAMES, FAKE_SUBDOMAIN_NAMES, MCQ, SUBDOMAIN_MARK, createFakeModel } from '../fixtures/fake-model';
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

describe('一节结束时确认归属', () => {
  /** 学一节：只作答 answer 指定的项（默认全部），然后结束 */
  async function learnSession(h: ReturnType<typeof createHarness>, answer: (item: any, index: number) => boolean = () => true) {
    const session = (await h.call('POST', '/api/sessions/next')).body.session;
    for (const [index, item] of session.items.entries()) {
      if (!answer(item, index)) continue;
      const choice = item.question?.type === 'mcq' || item.question?.type === 'pick_line';
      const res = await h.call('POST', '/api/attempts', { sessionId: session.id, itemId: item.id, answer: choice ? { choice: MCQ.answerIndex } : { text: `${CORRECT_MARK} 答案` } });
      expect(res.status).toBe(201);
      if (res.body.needsRating) await h.call('POST', `/api/attempts/${res.body.attemptId}/rating`, { selfRating: 'good' });
    }
    await h.call('POST', `/api/sessions/${session.id}/finish`);
    await h.worker.runUntilIdle();
    return session;
  }
  const review = async (h: ReturnType<typeof createHarness>, sessionId: string) => (await h.call('GET', `/api/sessions/${sessionId}/domain-review`)).body.pointIds;

  it(`列出本节新学、仍在学、归属没确认的知识点，按本节顺序最多 ${MAX_REVIEW_POINTS} 个`, async () => {
    const h = createHarness();
    await h.startTopic();
    const session = await learnSession(h);
    const learnedNew = [...new Set(session.items.filter((i: any) => i.purpose === 'new').map((i: any) => i.knowledgePointId))];
    expect(learnedNew.length).toBeGreaterThan(0);
    expect(await review(h, session.id)).toEqual(learnedNew.slice(0, MAX_REVIEW_POINTS));
  });

  it('没作答的、已确认的、不学的知识点不列出', async () => {
    const h = createHarness();
    await h.startTopic();
    const session = await learnSession(h, (item) => item.purpose === 'new');
    const newPoints: string[] = [...new Set<string>(session.items.filter((i: any) => i.purpose === 'new').map((i: any) => i.knowledgePointId))];
    expect(newPoints.length).toBeGreaterThanOrEqual(1);
    const [confirmed, ...rest] = newPoints;
    const { domains } = await map(h);
    await h.call('POST', '/api/domain-assignments', { assignments: [{ kind: 'point', id: confirmed, domainId: domains[0].id }] });
    if (rest[0]) await h.call('PATCH', `/api/points/${rest[0]}/learning`, { excluded: true });
    expect(await review(h, session.id)).toEqual(rest.slice(1, 1 + MAX_REVIEW_POINTS));

    const skipped = await learnSession(h, () => false);
    expect(await review(h, skipped.id)).toEqual([]);
    expect((await h.call('GET', '/api/sessions/nope/domain-review')).status).toBe(404);
  });
});

describe('和 AI 商量归属', () => {
  async function discussing(question: string) {
    const h = createHarness();
    await h.startTopic();
    const { domains, points } = await map(h);
    const point = points[0];
    const thread = (await h.call('POST', '/api/ask-threads', { pointId: point.id })).body;
    await h.call('POST', '/api/asks', { threadId: thread.id, pointId: point.id, question, aboutDomain: true });
    return { h, domain: domains[0], point, thread };
  }

  it('商量时回答模型看得到领域树和这个知识点现在的归属；普通提问不带', async () => {
    const { h, point, thread } = await discussing('它应该归到哪里？');
    const prompt = h.prompts.at(-1)!;
    expect(prompt).toContain(`- ${FAKE_DOMAIN_NAMES[0]}`);
    expect(prompt).toContain(`这个知识点现在归在：${FAKE_DOMAIN_NAMES[0]}（AI 自动归类，学习者还没确认）`);
    await h.call('POST', '/api/asks', { threadId: thread.id, pointId: point.id, question: '再讲讲它的用法' });
    expect(h.prompts.at(-1)).not.toContain('领域树');
  });

  it('AI 按商量结果给出建议（含要新建的子领域和 3 个候选名），采用前什么都不改', async () => {
    const { h, domain, point, thread } = await discussing(`我觉得应该单独放一类 ${SUBDOMAIN_MARK}`);
    const advice = await h.call('POST', '/api/domain-advice', { pointId: point.id, threadId: thread.id });
    expect(advice.body).toEqual({
      domainId: domain.id,
      create: [{ name: FAKE_SUBDOMAIN_NAMES[0], candidates: [...FAKE_SUBDOMAIN_NAMES] }],
      path: [FAKE_DOMAIN_NAMES[0], FAKE_SUBDOMAIN_NAMES[0]],
    });
    expect(h.prompts.at(-1)).toContain(SUBDOMAIN_MARK);
    const before = await map(h);
    expect(before.domains).toHaveLength(1);
    expect(before.points.find((p: any) => p.id === point.id)).toMatchObject({ domainId: domain.id, domainLocked: false });

    const adopted = await h.call('POST', '/api/domain-advice/adopt', { pointId: point.id, domainId: advice.body.domainId, create: advice.body.create });
    const after = await map(h);
    const created = after.domains.find((d: any) => d.id === adopted.body.domainId);
    expect(created).toMatchObject({ parentId: domain.id, name: FAKE_SUBDOMAIN_NAMES[0], candidates: [...FAKE_SUBDOMAIN_NAMES] });
    expect(after.points.find((p: any) => p.id === point.id)).toMatchObject({ domainId: created.id, domainLocked: true });
  });

  it('建议放进已有领域时，采用即确认归属', async () => {
    const { h, domain, point, thread } = await discussing('放在现在的位置可以吗？');
    const advice = (await h.call('POST', '/api/domain-advice', { pointId: point.id, threadId: thread.id })).body;
    expect(advice).toEqual({ domainId: domain.id, create: [], path: [FAKE_DOMAIN_NAMES[0]] });
    expect((await h.call('POST', '/api/domain-advice/adopt', { pointId: point.id, ...advice })).body).toEqual({ domainId: domain.id });
    expect((await map(h)).points.find((p: any) => p.id === point.id)).toMatchObject({ domainId: domain.id, domainLocked: true });
  });

  it('没有问答、AI 给不出合法结果、超过 5 层或没指定领域时拒绝，什么都不改', async () => {
    const { h, domain, point } = await discussing('随便聊聊');
    const empty = (await h.call('POST', '/api/ask-threads', { pointId: point.id })).body;
    expect((await h.call('POST', '/api/domain-advice', { pointId: point.id, threadId: empty.id })).status).toBe(400);
    expect((await h.call('POST', '/api/domain-advice/adopt', { pointId: point.id, domainId: null, create: [] })).status).toBe(400);
    const tooDeep = Array.from({ length: 5 }, (_, i) => ({ name: `第 ${i + 2} 层`, candidates: [] }));
    expect((await h.call('POST', '/api/domain-advice/adopt', { pointId: point.id, domainId: domain.id, create: tooDeep })).status).toBe(409);
    expect((await h.call('POST', '/api/domain-advice/adopt', { pointId: 'nope', domainId: domain.id, create: [] })).status).toBe(404);
    const m = await map(h);
    expect(m.domains).toHaveLength(1);
    expect(m.points.find((p: any) => p.id === point.id).domainLocked).toBe(false);

    const broken = createHarness({ invalid: ['domain_classification'] });
    await broken.startTopic();
    const p = (await map(broken)).points[0];
    const t = (await broken.call('POST', '/api/ask-threads', { pointId: p.id })).body;
    await broken.call('POST', '/api/asks', { threadId: t.id, pointId: p.id, question: '放哪？', aboutDomain: true });
    expect((await broken.call('POST', '/api/domain-advice', { pointId: p.id, threadId: t.id })).status).toBe(502);
  });
});
