import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { CognitiveMap } from '../../src/web/api';
import { AskPanel } from '../../src/web/components/AskPanel';
import { DomainPanel, PointDomain } from '../../src/web/components/DomainPanels';
import { NewTopicForm } from '../../src/web/screens/HomeScreen';
import { ExistingKnowledge } from '../../src/web/screens/MapScreen';
import { createWindowDrafts, WindowDrafts } from '../../src/web/window-drafts';
import { createHarness } from '../fixtures/harness';
import { TOPIC_DOCUMENT } from '../fixtures/topic-document';
import { TOPIC_IMAGE } from '../fixtures/topic-image';

function render(store: ReturnType<typeof createWindowDrafts>, child: ReactElement) {
  return renderToStaticMarkup(createElement(WindowDrafts.Provider, { value: store }, child));
}

describe('继续填写学习主题', () => {
  it('首页恢复待发送的文字、图片和文档，其他讨论中的附件不带入新主题', () => {
    const store = createWindowDrafts();
    store.set('new-topic', '从课堂笔记开始');
    store.set('topic-images:new', [TOPIC_IMAGE]);
    store.set('topic-documents:new', [TOPIC_DOCUMENT]);
    store.set('topic-documents:另一段讨论', [{ ...TOPIC_DOCUMENT, name: '别的主题.txt' }]);
    const html = render(store, createElement(NewTopicForm));
    expect(html).toContain('从课堂笔记开始');
    expect(html).toContain('移除图片 学习材料.png');
    expect(html).toContain('移除附件 学习材料.txt');
    expect(html).not.toContain('别的主题.txt');
    store.clear();
    const fresh = render(store, createElement(NewTopicForm));
    expect(fresh).not.toContain('从课堂笔记开始');
    expect(fresh).not.toContain('学习材料.png');
    expect(fresh).not.toContain('学习材料.txt');
  });

  it('进入新主题的请求还在等待时，不能重复发送或替换附件', () => {
    const store = createWindowDrafts();
    store.set('new-topic', '已填写的主题');
    store.set('request:new-topic', new Promise(() => {}));
    const html = render(store, createElement(NewTopicForm));
    expect(html).toContain('已填写的主题');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>正在进入…<\/button>/);
    expect(html).toMatch(/<input[^>]*type="file"[^>]*disabled=""/);
  });
});

describe('继续编辑认知地图', () => {
  it('已有知识、新建领域和改名分别恢复，另一个知识点不会打开同一份草稿', async () => {
    const { call, startTopic } = createHarness();
    await startTopic();
    const map = (await call<CognitiveMap>('GET', '/api/map')).body;
    const [point, other] = map.points;
    const domain = map.domains[0]!;
    const store = createWindowDrafts();
    store.set('existing-knowledge', '用过表格');
    store.set(`domain-name:${domain.id}`, '新的名称');
    store.set(`domain-assignment:point:${point!.id}`, { mode: 'create', name: '待创建的子领域', parentId: domain.id });
    const props = { map, onChanged: () => {} };
    const form = (id: string) => createElement(PointDomain, {
      ...props, item: { kind: 'point', id, domainId: null, domainLocked: false },
    });
    expect(render(store, createElement(ExistingKnowledge, props))).toContain('用过表格');
    expect(render(store, createElement(DomainPanel, { ...props, domainId: domain.id, closeTo: { name: 'starmap' } }))).toContain('新的名称');
    expect(render(store, form(point!.id))).toContain('待创建的子领域');
    expect(render(store, form(other!.id))).not.toContain('待创建的子领域');
  });
});

describe('切换页面后继续提问', () => {
  it('返回选中的会话时只恢复原题的问题和引用，新会话、其他题目和其他窗口互不影响', () => {
    const store = createWindowDrafts();
    const inputs = {
      new: { question: '另一个会话', quote: null },
      first: { question: '第一行\n第二行', quote: '讲解中的原话' },
    };
    store.set('ask:lesson:session:item', { selected: 'first', inputs });
    const panel = (itemId: string) => createElement(AskPanel, { scope: { sessionId: 'session' }, itemId, contextTitle: '类型' });
    const html = render(store, panel('item'));
    expect(html).toContain('第一行\n第二行');
    expect(html).toContain('讲解中的原话');
    expect(html).not.toContain('另一个会话');
    expect(render(store, panel('next'))).not.toContain('讲解中的原话');
    expect(render(createWindowDrafts(), panel('item'))).not.toContain('第一行');
    store.set('ask:lesson:session:item', { selected: null, inputs });
    expect(render(store, panel('item'))).toContain('另一个会话');
    expect(render(store, panel('item'))).not.toContain('讲解中的原话');
    store.clear();
    expect(render(store, panel('item'))).not.toContain('另一个会话');
  });

  it('同一个知识点的提问与商量归属分开保存，等待回复期间禁止再次发送', () => {
    const store = createWindowDrafts();
    const props = { scope: { pointId: 'p1' }, contextTitle: '类型' };
    store.set('ask:point:p1', { selected: null, inputs: { new: { question: '普通问题', quote: null } } });
    store.set('request:ask:point:p1', new Promise(() => {}));
    const html = render(store, createElement(AskPanel, props));
    expect(html).toContain('普通问题');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>回答中…<\/button>/);
    const domain = render(store, createElement(AskPanel, {
      ...props, domainTalk: { pointId: 'p1', question: '放在哪个领域？', onAdopted() {} },
    }));
    expect(domain).toContain('放在哪个领域？');
    expect(domain).not.toContain('普通问题');
    expect(domain).not.toContain('回答中…');
  });
});
