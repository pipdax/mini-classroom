import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cheatsheetHtml } from '../../src/web/cheatsheet-html';
import { renderMermaid } from '../../src/web/diagram';

vi.mock('../../src/web/diagram', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/web/diagram')>(),
  renderMermaid: vi.fn(),
}));

describe('速查表离线 HTML', () => {
  beforeEach(() => { vi.mocked(renderMermaid).mockReset(); });

  it('正文、代码、目录和公式随文件保存，页面无需脚本、外部样式或字体', async () => {
    const html = await cheatsheetHtml('概率基础', '# 概率基础\n\n## 知识目录\n\n- 条件概率\n\n### 条件概率\n\nP(A|B) = P(A∩B) / P(B)，P(B) > 0。\n\n```python\np = joint / marginal\n```');
    expect(html).toContain('<!doctype html>');
    expect(html).toContain('lang="zh-CN"');
    expect(html).toContain('<title>概率基础 · 速查表</title>');
    expect(html).toContain('<h2>知识目录</h2>');
    expect(html).toContain('P(A∩B)');
    expect(html).toContain('p = joint / marginal');
    expect(html).toContain('<style>');
    expect(html).not.toMatch(/<(script|link)\b/i);
    expect(html).not.toContain('/api/');
  });

  it('不会执行标题或 Markdown 中的 HTML，也不会自动请求外部图片', async () => {
    const html = await cheatsheetHtml('</title><script>alert(1)</script>', '<script>alert(2)</script>\n\n![图示](https://tracker.invalid/private)\n\n[危险链接](javascript:alert(3))');
    expect(html).not.toMatch(/<script\b/i);
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('tracker.invalid');
    expect(html).toContain('图示');
    expect(html).toContain('Content-Security-Policy');
    expect(html).toContain('default-src');
  });

  it('SVG 与 Mermaid 变成内嵌图片，下载后不再请求模型或服务器', async () => {
    vi.mocked(renderMermaid).mockResolvedValue('<svg viewBox="0 0 100 30"><text x="0" y="20">A → B</text></svg>');
    const html = await cheatsheetHtml('流程', '```mermaid\ngraph LR\nA-->B\n```\n\n```svg\n<svg viewBox="0 0 10 10"><circle r="4"/></svg>\n```');
    expect(renderMermaid).toHaveBeenCalledOnce();
    expect(html.match(/<img /g)).toHaveLength(2);
    expect(html.match(/src="data:image\/svg\+xml/g)).toHaveLength(2);
    expect(html).not.toContain('图解加载中');
    expect(html).not.toMatch(/<(script|link)\b/i);
  });

  it('图解无法渲染时明确说明并保留完整原始内容', async () => {
    vi.mocked(renderMermaid).mockRejectedValue(new Error('invalid syntax'));
    const html = await cheatsheetHtml('流程', '```mermaid\nnot a diagram\n```');
    expect(html).toContain('这张图解没能渲染');
    expect(html).toContain('not a diagram');
    expect(html).not.toContain('<img ');
  });
});
