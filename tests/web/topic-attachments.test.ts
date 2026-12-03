import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../src/web/api';
import { TopicAttachmentPicker, TopicAttachmentPreview, TopicDocuments, readTopicAttachments, useTopicAttachments } from '../../src/web/components/TopicAttachments';
import { TOPIC_DOCUMENT } from '../fixtures/topic-document';
import { TOPIC_IMAGE } from '../fixtures/topic-image';

afterEach(() => vi.unstubAllGlobals());

/** Node 环境模拟浏览器文件读取，返回文件的真实字节。 */
function enableFileReader() {
  vi.stubGlobal('FileReader', class {
    result = '';
    onload?: () => void;
    readAsDataURL(file: File) {
      void file.arrayBuffer().then(data => {
        this.result = `data:${file.type || 'application/octet-stream'};base64,${Buffer.from(data).toString('base64')}`;
        this.onload?.();
      });
    }
  });
}

describe('主题附件入口与预览', () => {
  it('共用的加号入口可用键盘操作、选择多文件并提示支持类型', () => {
    function Composer() {
      const attachments = useTopicAttachments();
      return createElement('div', null, createElement(TopicAttachmentPicker, { attachments }), createElement(TopicAttachmentPreview, { attachments }));
    }
    const html = renderToStaticMarkup(createElement(Composer));
    expect(html).toContain('aria-label="添加附件"');
    expect(html).toContain('type="button"');
    expect(html).toContain('type="file"');
    expect(html).toContain('.pdf,.docx,.txt,.md,.markdown,.csv');
    expect(html).toContain('multiple=""');
    expect(html).toContain('可直接粘贴图片');
    expect(html).not.toContain('disabled=""');
  });

  it('已选文件展示名称、移除按钮，发送后保留原文件下载入口', () => {
    const editable = renderToStaticMarkup(createElement(TopicDocuments, { documents: [TOPIC_DOCUMENT], onRemove: () => {} }));
    expect(editable).toContain('移除附件 学习材料.txt');
    expect(editable).toContain('读取文字内容');
    const saved = renderToStaticMarkup(createElement(TopicDocuments, { documents: [TOPIC_DOCUMENT] }));
    expect(saved).toContain('download="学习材料.txt"');
    expect(saved).toContain(`href="${TOPIC_DOCUMENT.dataUrl}"`);
    expect(saved).not.toContain('<button');
  });

  it('真实读取混合图片、文本和缺少 MIME 的 Markdown，规范化文件类型', async () => {
    enableFileReader();
    const image = new File([Buffer.from(TOPIC_IMAGE.dataUrl.split(',')[1]!, 'base64')], TOPIC_IMAGE.name, { type: 'image/png' });
    const text = new File([Buffer.from(TOPIC_DOCUMENT.dataUrl.split(',')[1]!, 'base64')], TOPIC_DOCUMENT.name, { type: 'text/plain' });
    const markdown = new File(['# 植物生理'], '学习.MD');
    const result = await readTopicAttachments([image, text, markdown], 1);
    expect(result.images).toEqual([TOPIC_IMAGE]);
    expect(result.documents).toEqual([TOPIC_DOCUMENT, { name: '学习.MD', dataUrl: `data:text/markdown;base64,${Buffer.from('# 植物生理').toString('base64')}` }]);
  });

  it('数量、大小、空文件及不支持的格式会拒绝整批添加', async () => {
    const file = new File(['学习资料'], '资料.txt', { type: 'text/plain' });
    await expect(readTopicAttachments([file], 4)).rejects.toThrow('最多添加 4 个附件');
    await expect(readTopicAttachments([new File([new Uint8Array(5 * 1024 * 1024 + 1)], '大文件.txt')], 0)).rejects.toThrow('超过 5 MB');
    await expect(readTopicAttachments([file, new File([], '空文件.txt')], 0)).rejects.toThrow('空文件');
    await expect(readTopicAttachments([file, new File(['未知'], '资料.doc')], 0)).rejects.toThrow('另存为 .docx');
    enableFileReader();
    await expect(readTopicAttachments([file, new File(['伪造 PDF'], '资料.pdf')], 0)).rejects.toThrow('内容与文件类型不符');
  });

  it('浏览器文件读取失败时明确报错，不能返回半批附件', async () => {
    vi.stubGlobal('FileReader', class {
      onerror?: () => void;
      readAsDataURL() { this.onerror?.(); }
    });
    await expect(readTopicAttachments([new File(['内容'], '资料.txt')], 0)).rejects.toThrow('未能读取“资料.txt”');
  });

  it('首页与聊天接口都传递文档，不丢失图片和用户文字', async () => {
    const fetch = vi.fn(async () => new Response('{}', { headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetch);
    const input = { content: '学习这些资料', images: [TOPIC_IMAGE], documents: [TOPIC_DOCUMENT] };
    await api.createTopicDraft(input);
    await api.addTopicMessage('draft', input, 1);
    const calls = fetch.mock.calls as unknown as [string, RequestInit][];
    expect(calls[0]![0]).toBe('/api/topic-drafts');
    expect(JSON.parse(calls[0]![1].body as string)).toEqual({ idea: input.content, images: input.images, documents: input.documents });
    expect(calls[1]![0]).toBe('/api/topic-drafts/draft/messages');
    expect(JSON.parse(calls[1]![1].body as string)).toEqual({ message: input.content, images: input.images, documents: input.documents, revision: 1 });
  });
});
