import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AskPanel } from '../../src/web/components/AskPanel';
import { createWindowDrafts, WindowDrafts } from '../../src/web/window-drafts';

function render(store: ReturnType<typeof createWindowDrafts>, child: ReactElement) {
  return renderToStaticMarkup(createElement(WindowDrafts.Provider, { value: store }, child));
}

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
