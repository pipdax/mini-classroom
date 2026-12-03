import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { TopicDraft } from '../../src/web/api';
import { NewTopicForm } from '../../src/web/screens/HomeScreen';
import { TopicPlanConfirmation } from '../../src/web/screens/TopicPlanningScreen';
import { TopicImages, readTopicImages } from '../../src/web/components/TopicImages';
import { MAX_TOPIC_IMAGE_BYTES } from '../../src/shared/topic-images';
import { TOPIC_IMAGE } from '../fixtures/topic-image';

const draft: TopicDraft = {
  id: 'draft', idea: '想学 Python', revision: 3, topicId: null,
  createdAt: '2026-10-23T00:00:00Z', updatedAt: '2026-10-23T00:00:00Z',
  messages: [{ role: 'user', content: '我想整理销售报表' }, { role: 'assistant', content: '请核对目标' }],
  brief: { goal: '独立整理销售报表', background: '会 Excel', scope: ['读取数据', '汇总销售额'] },
};

function render(current = draft, options: { busy?: boolean; confirming?: boolean; hasUnsentMessage?: boolean } = {}) {
  return renderToStaticMarkup(createElement(TopicPlanConfirmation, {
    draft: current, busy: false, confirming: false, hasUnsentMessage: false,
    onConfirm: () => {}, onCorrect: () => {}, ...options,
  }));
}

/** 确认前可核对实际目的和范围；不能在等待回复或输入了纠正时确认过时摘要。 */
describe('主题目标确认界面', () => {
  it('展示目的、范围、基础及确认后生成名称的说明，同时保留继续纠正入口', () => {
    const html = render();
    for (const text of ['独立整理销售报表', '读取数据', '汇总销售额', '会 Excel', '确认后会生成主题名称', '确认并加入学习计划', '我想再调整']) expect(html).toContain(text);
    expect(html).not.toContain('disabled');
  });

  it('没有摘要、正在等待回复或已经加入计划时不展示确认入口', () => {
    expect(render({ ...draft, brief: null })).toBe('');
    expect(render({ ...draft, messages: [...draft.messages, { role: 'user', content: '换个目标' }] })).toBe('');
    expect(render({ ...draft, topicId: 'topic' })).toBe('');
  });

  it('用户还有未发送的纠正时禁用确认，提醒先发送', () => {
    const html = render(draft, { hasUnsentMessage: true });
    expect(html).toContain('你还有未发送的补充');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>确认并加入学习计划/);
  });

  it('正在确认时显示生成名称，阻止重复操作', () => {
    const html = render(draft, { busy: true, confirming: true });
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>正在生成主题名称/);
    expect(html).toContain('role="status"');
    expect(html).toContain('正在加入学习计划');
    expect(html).not.toContain('待你确认');
    expect(render()).not.toContain('generation-status');
  });

  it('未知基础如实显示，首页初始想法允许超过最终主题名称长度', () => {
    expect(render({ ...draft, brief: { ...draft.brief!, background: '' } })).toContain('尚未说明');
    const html = renderToStaticMarkup(createElement(NewTopicForm));
    expect(html).toContain('maxLength="2000"');
    expect(html).toContain('想解决的问题');
    expect(html).toContain('aria-label="添加附件"');
    expect(html).toContain('.pdf,.docx,.txt,.md,.markdown,.csv');
    expect(html).toContain('可直接粘贴图片');
    expect(html).toContain('multiple=""');
  });
});

describe('主题输入框的图片', () => {
  it('发送前展示缩略图及移除按钮，历史消息保留图片但没有移除入口', () => {
    const editable = renderToStaticMarkup(createElement(TopicImages, { images: [TOPIC_IMAGE], onRemove: () => {} }));
    expect(editable).toContain(`src="${TOPIC_IMAGE.dataUrl}"`);
    expect(editable).toContain('alt="学习材料.png"');
    expect(editable).toContain('移除图片 学习材料.png');
    const sent = renderToStaticMarkup(createElement(TopicImages, { images: [TOPIC_IMAGE] }));
    expect(sent).toContain(`src="${TOPIC_IMAGE.dataUrl}"`);
    expect(sent).not.toContain('<button');
  });

  it('读取文件前拒绝超出数量、过大、空文件和非图片', async () => {
    const image = new File([Buffer.from(TOPIC_IMAGE.dataUrl.split(',')[1]!, 'base64')], TOPIC_IMAGE.name, { type: 'image/png' });
    await expect(readTopicImages([image], 4)).rejects.toThrow('最多添加 4 张');
    await expect(readTopicImages([new File([new Uint8Array(MAX_TOPIC_IMAGE_BYTES + 1)], '大图.png', { type: 'image/png' })], 0)).rejects.toThrow('超过 5 MB');
    await expect(readTopicImages([new File([], '空图.png', { type: 'image/png' })], 0)).rejects.toThrow('空文件');
    await expect(readTopicImages([new File(['文本'], '说明.txt', { type: 'text/plain' })], 0)).rejects.toThrow('请选择 PNG');
  });
});
