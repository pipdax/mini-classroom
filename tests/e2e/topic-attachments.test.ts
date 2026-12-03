import { describe, expect, it } from 'vitest';
import { createServices } from '../../src/server/services';
import { settingsSource } from '../../src/settings';
import { createHarness } from '../fixtures/harness';
import { DOCUMENT_TEXT, PDF_DOCUMENT, TOPIC_DOCUMENT, WORD_DOCUMENT, documentFixture } from '../fixtures/topic-document';
import { TOPIC_IMAGE } from '../fixtures/topic-image';

describe('通过学习资料开始及继续主题讨论', () => {
  it('只发文档可以创建讨论，保存原文件和正文，刷新或重建服务仍可继续', async () => {
    const h = createHarness();
    const created = await h.call('POST', '/api/topic-drafts', { documents: [TOPIC_DOCUMENT] });
    expect(created.status).toBe(201);
    const { id } = created.body;
    const expected = [{ role: 'user', content: '', documents: [{ ...TOPIC_DOCUMENT, text: DOCUMENT_TEXT }] }];
    expect(created.body.messages).toEqual(expected);
    expect((await h.call('GET', `/api/topic-drafts/${id}`)).body.messages).toEqual(expected);
    const restored = createServices({ db: h.db, model: h.model, settings: settingsSource(h.db, {}) });
    expect(restored.topicPlanning.get(id).messages).toEqual(expected);
    expect((await h.call('GET', '/api/topic-drafts')).body.drafts[0].idea).toContain(TOPIC_DOCUMENT.name);
    expect(h.calls).toEqual([]);
    expect((await h.call('GET', '/api/topics')).body.topics).toEqual([]);
    expect((await h.call('POST', `/api/topic-drafts/${id}/reply`, { revision: 0 })).status).toBe(200);
    const request = h.requests.at(-1)!;
    expect(request.prompt).toContain(TOPIC_DOCUMENT.name);
    expect(request.prompt).toContain('叶绿体与光能转换');
    expect(request.prompt).not.toContain(TOPIC_DOCUMENT.dataUrl);
  });

  it('首页 PDF 和聊天补充的 Word 均提供真实正文，图片与文档在后续轮次一起参与讨论', async () => {
    const h = createHarness();
    const created = await h.call('POST', '/api/topic-drafts', { idea: '按资料学植物生理', documents: [PDF_DOCUMENT], images: [TOPIC_IMAGE] });
    expect(created.status).toBe(201);
    const { id } = created.body;
    await h.call('POST', `/api/topic-drafts/${id}/reply`, { revision: 0 });
    const sent = await h.call('POST', `/api/topic-drafts/${id}/messages`, { documents: [WORD_DOCUMENT], revision: 1 });
    expect(sent.status).toBe(201);
    expect(sent.body.messages.at(-1).documents[0].text).toContain('水和二氧化碳');
    expect((await h.call('POST', `/api/topic-drafts/${id}/reply`, { revision: 2 })).status).toBe(200);
    const request = h.requests.at(-1)!;
    for (const text of ['按资料学植物生理', PDF_DOCUMENT.name, WORD_DOCUMENT.name, 'Photosynthesis uses light energy.', '水和二氧化碳']) expect(request.prompt).toContain(text);
    for (const document of [PDF_DOCUMENT, WORD_DOCUMENT]) expect(request.prompt).not.toContain(document.dataUrl.split(',')[1]);
    expect(request.images?.[0]?.dataUrl).toBe(TOPIC_IMAGE.dataUrl);
    expect(request.system).toContain('附件正文');
  });

  it('回复失败保留文档，重试不会重复追加用户消息', async () => {
    const h = createHarness({ networkFailures: { topic_clarification: 1 } });
    const { id } = (await h.call('POST', '/api/topic-drafts', { documents: [TOPIC_DOCUMENT] })).body;
    expect((await h.call('POST', `/api/topic-drafts/${id}/reply`, { revision: 0 })).status).toBe(502);
    const saved = (await h.call('GET', `/api/topic-drafts/${id}`)).body;
    expect(saved.messages).toHaveLength(1);
    expect(saved.messages[0].documents[0]).toEqual({ ...TOPIC_DOCUMENT, text: DOCUMENT_TEXT });
    const retried = await h.call('POST', `/api/topic-drafts/${id}/reply`, { revision: 0 });
    expect(retried.status).toBe(200);
    expect(retried.body.messages).toHaveLength(2);
    expect(h.requests.at(-1)!.prompt).toContain('叶绿体与光能转换');
  });

  it('损坏、无文字、过量的附件不能留下半条消息，也不能撤销已有摘要', async () => {
    const h = createHarness();
    const { id } = (await h.call('POST', '/api/topic-drafts', { idea: '想学 Python' })).body;
    await h.call('POST', `/api/topic-drafts/${id}/reply`, { revision: 0 });
    await h.call('POST', `/api/topic-drafts/${id}/messages`, { message: '希望用 Python 独立整理销售报表，会 Excel，没有编程基础', revision: 1 });
    const before = (await h.call('POST', `/api/topic-drafts/${id}/reply`, { revision: 2 })).body;
    expect(before.brief).not.toBeNull();
    for (const input of [
      { documents: [TOPIC_DOCUMENT, documentFixture('no-text.pdf', 'application/pdf')] },
      { documents: [{ ...TOPIC_DOCUMENT, dataUrl: 'https://example.com/file.txt' }] },
      { documents: Array(4).fill(TOPIC_DOCUMENT), images: [TOPIC_IMAGE] },
    ]) {
      expect((await h.call('POST', '/api/topic-drafts', input)).status).toBe(400);
      expect((await h.call('POST', `/api/topic-drafts/${id}/messages`, { ...input, revision: 3 })).status).toBe(400);
    }
    expect((await h.call('GET', `/api/topic-drafts/${id}`)).body).toEqual(before);
    expect((await h.call('GET', '/api/topic-drafts')).body.drafts).toHaveLength(1);
  });

  it('同一版本同时发送文档时只保存一条消息', async () => {
    const h = createHarness();
    const { id } = (await h.call('POST', '/api/topic-drafts', { idea: '学植物生理' })).body;
    await h.call('POST', `/api/topic-drafts/${id}/reply`, { revision: 0 });
    const results = await Promise.all([
      h.call('POST', `/api/topic-drafts/${id}/messages`, { documents: [WORD_DOCUMENT], revision: 1 }),
      h.call('POST', `/api/topic-drafts/${id}/messages`, { documents: [TOPIC_DOCUMENT], revision: 1 }),
    ]);
    expect(results.map(result => result.status).sort()).toEqual([201, 409]);
    expect((await h.call('GET', `/api/topic-drafts/${id}`)).body.messages).toHaveLength(3);
  });
});
