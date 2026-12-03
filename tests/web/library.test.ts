import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Cheatsheet, TopicPackagePreview } from '../../src/web/api';
import { useResource } from '../../src/web/hooks';
import { CheatsheetContent, CheatsheetPanel } from '../../src/web/screens/CheatsheetPanel';
import { LibraryScreen } from '../../src/web/screens/LibraryScreen';
import { PackageSummary, TopicPackagePanel } from '../../src/web/screens/TopicPackagePanel';

vi.mock('../../src/web/hooks', () => ({ useResource: vi.fn(), usePolling: vi.fn() }));

const sheet: Cheatsheet = {
  topicId: 'topic-a', title: 'TypeScript', status: 'ready', pointCount: 3, learnedCount: 1, entryCount: 1, updatedAt: null, error: null,
  outline: [
    { id: 'group', title: '类型系统', summary: '尚未学过的概述', parentId: null, learned: false },
    { id: 'union', title: '联合类型', summary: '几种可能', parentId: 'group', learned: true },
    { id: 'mapped', title: '映射类型', summary: '未学内容不应显示', parentId: 'group', learned: false },
  ],
  entries: [{ pointId: 'union', markdown: '- 使用 `|` 表示几种可能。' }],
  markdown: '# TypeScript 速查表\n\n- 使用 `|` 表示几种可能。',
};
const resource = (data: unknown, error = '') => ({ data, error, loading: data === null, reload: vi.fn() });

describe('速查表与学习包界面', () => {
  beforeEach(() => { vi.mocked(useResource).mockReset(); });

  it('查阅、主题分享与个人备份各有独立入口，速查表下载不混入作答记录选项', () => {
    vi.mocked(useResource)
      .mockReturnValueOnce(resource([]))
      .mockReturnValueOnce(resource([sheet]))
      .mockReturnValueOnce(resource(sheet));
    const html = renderToStaticMarkup(createElement(LibraryScreen, { cheatsheetId: 'topic-a' }));
    expect(html.match(/role="tab"/g)).toHaveLength(3);
    expect(html).toMatch(/id="library-panel-packages"[^>]*hidden/);
    expect(html).toContain('主题学习包');
    expect(html).toContain('备份与恢复');
    expect(html).toMatch(/id="library-panel-backup"[^>]*hidden/);
    expect(html).toContain('下载当前速查表');
    expect(html).toContain('Markdown');
    expect(html).toContain('HTML');
    expect(html).not.toContain('附上作答记录');
    expect(html).not.toContain('收录哪些阶段');
  });

  it('未学知识只在目录中标记，作为分组时只给标题，不生成正文', () => {
    const html = renderToStaticMarkup(createElement(CheatsheetContent, { sheet, query: '', onQueryChange: vi.fn() }));
    expect(html).toContain('类型系统');
    expect(html).toContain('映射类型');
    expect(html).toContain('未学');
    expect(html).toContain('使用 <code>|</code> 表示几种可能');
    expect(html).not.toContain('尚未学过的概述');
    expect(html).not.toContain('未学内容不应显示');
    expect(html).toContain('aria-label="当前主题的知识目录"');
  });

  it('更新失败时仍保留已经整理的内容与下载按钮，并提供重试', () => {
    vi.mocked(useResource).mockReturnValue(resource({ ...sheet, status: 'failed', error: '模型暂时无法连接。' }));
    const html = renderToStaticMarkup(createElement(CheatsheetPanel, { topicId: 'topic-a', onChanged: vi.fn() }));
    expect(html).toContain('已有内容已保留');
    expect(html).toContain('重试整理');
    expect(html).toContain('模型暂时无法连接');
    expect(html).toContain('使用 <code>|</code>');
    expect(html).not.toContain('disabled=""');
    expect(html).not.toContain('generation-status');
  });

  it('速查表补充要点时展示生成反馈，同时保留已有正文和下载入口', () => {
    vi.mocked(useResource).mockReturnValue(resource({ ...sheet, status: 'pending' }));
    const html = renderToStaticMarkup(createElement(CheatsheetPanel, { topicId: 'topic-a', onChanged: vi.fn() }));
    expect(html).toContain('generation-status');
    expect(html).toContain('正在补充新学要点');
    expect(html).toContain('使用 <code>|</code>');
    expect(html).toContain('下载当前速查表');
    expect(html).not.toContain('disabled=""');
  });

  it('补充进度读取失败时保留正文并提供重试，暂停展示生成动画', () => {
    vi.mocked(useResource).mockReturnValue(resource({ ...sheet, status: 'pending' }, '暂时无法更新进度'));
    const html = renderToStaticMarkup(createElement(CheatsheetPanel, { topicId: 'topic-a', onChanged: vi.fn() }));
    expect(html).toContain('暂时无法更新进度');
    expect(html).toContain('重新读取');
    expect(html).toContain('使用 <code>|</code>');
    expect(html).not.toContain('generation-status');
  });

  it('查找没有命中时解释结果，目录仍保留完整位置', () => {
    const html = renderToStaticMarkup(createElement(CheatsheetContent, { sheet, query: '函数重载', onQueryChange: vi.fn() }));
    expect(html).toContain('找到 0 个知识点');
    expect(html).toContain('没有匹配的已学要点');
    expect(html).toContain('联合类型');
    expect(html).not.toContain('使用 <code>|</code>');
  });

  it('读取失败有明确错误和重试，不显示为没有知识', () => {
    vi.mocked(useResource).mockReturnValue(resource(null, '暂时无法连接服务。'));
    const html = renderToStaticMarkup(createElement(CheatsheetPanel, { topicId: 'topic-a', onChanged: vi.fn() }));
    expect(html).toContain('role="alert"');
    expect(html).toContain('重新读取');
    expect(html).not.toContain('还没有学过');
  });

  it('没有自己的主题时仍可选择收到的学习包并导入', () => {
    const html = renderToStaticMarkup(createElement(TopicPackagePanel, { topics: [], loading: false, error: '', onReload: vi.fn(), onImported: vi.fn() }));
    expect(html).toContain('还没有可分享的主题');
    expect(html).toContain('导入收到的学习包');
    expect(html).toContain('type="file"');
    expect(html).toContain('同名主题会分别保留');
    expect(html).not.toContain('需要先添加主题');
  });

  it('学习包预览如实区分已有首讲与尚无讲解，零张图片不虚增', () => {
    const preview: TopicPackagePreview = { topics: [{ id: 't1', title: '概率基础', pointCount: 4, lessonCount: 1 }], pointCount: 4, lessonCount: 1, missingLessonCount: 3, domainCount: 2, imageCount: 0, missingImageCount: 0 };
    const html = renderToStaticMarkup(createElement(PackageSummary, { preview }));
    expect(html).toContain('概率基础');
    expect(html).toContain('4 个知识点');
    expect(html).toContain('1 份首讲');
    expect(html).toContain('0 张图片');
    expect(html).toContain('3 个知识点尚无讲解');
    expect(html).toContain('接收者学到时再生成');
    expect(html).not.toContain('张图片暂缺');
  });

  it('预览区分已携带图片与缺图占位，说明课程保留和导入后的补图入口', () => {
    const preview: TopicPackagePreview = { topics: [{ id: 't1', title: 'Claude Skill', pointCount: 1, lessonCount: 1 }], pointCount: 1, lessonCount: 1, missingLessonCount: 0, domainCount: 0, imageCount: 1, missingImageCount: 2 };
    const html = renderToStaticMarkup(createElement(PackageSummary, { preview }));
    expect(html).toContain('1 张图片');
    expect(html).toContain('2 张图片暂缺');
    expect(html).toContain('课程文字和题目仍保留');
    expect(html).toContain('重新生成图片');
    expect(html).toContain('画图模型');
    expect(html).not.toContain('尚无讲解');
  });
});
