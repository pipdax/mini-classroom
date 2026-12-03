import { describe, expect, it, vi } from 'vitest';
import { MAX_TOPIC_PACKAGE_BYTES } from '../../src/shared/topic-package';
import type { Cheatsheet } from '../../src/web/api';
import { cheatsheetFilename, filterCheatsheetSections, readTopicPackage } from '../../src/web/library-content';

const sheet: Cheatsheet = {
  topicId: 't1', title: 'TypeScript', status: 'ready', pointCount: 5, learnedCount: 2, entryCount: 2, updatedAt: null, error: null,
  outline: [
    { id: 'root', title: '类型系统', summary: '类型系统尚未学过', parentId: null, learned: false },
    { id: 'branch', title: '组合类型', summary: '分组尚未学过', parentId: 'root', learned: false },
    { id: 'union', title: '联合类型', summary: '描述几种可能', parentId: 'branch', learned: true },
    { id: 'unknown', title: 'unknown', summary: '先检查再使用', parentId: 'root', learned: true },
    { id: 'mapped', title: '映射类型', summary: '未学的详细说明', parentId: 'root', learned: false },
  ],
  entries: [
    { pointId: 'union', markdown: '- 使用 `|` 表示几种可能。' },
    { pointId: 'unknown', markdown: '- 读取值前先做 narrowing。' },
  ],
  markdown: '# TypeScript 速查表',
};

describe('速查表查找', () => {
  it('查找要点文字不区分英文字母大小写，结果保留完整祖先标题', () => {
    const result = filterCheatsheetSections(sheet, ' NARROWING ');
    expect(result.map(section => section.point.id)).toEqual(['root', 'unknown']);
    expect(result[0]?.markdown).toBeNull();
    expect(result[1]?.markdown).toContain('narrowing');
  });

  it('按照分组名称查找可以找到其下已学内容，未学知识不进入正文', () => {
    const result = filterCheatsheetSections(sheet, '组合类型');
    expect(result.map(section => section.point.id)).toEqual(['root', 'branch', 'union']);
    expect(result.filter(section => section.markdown)).toHaveLength(1);
    expect(filterCheatsheetSections(sheet, '映射类型')).toEqual([]);
  });

  it('没有关键词时完整呈现已整理要点及必要分组，未学详细说明不呈现', () => {
    const result = filterCheatsheetSections(sheet);
    expect(result.map(section => section.point.id)).toEqual(['root', 'branch', 'union', 'unknown']);
    expect(result.filter(section => section.markdown).map(section => section.point.id)).toEqual(['union', 'unknown']);
  });

  it('没有匹配项返回空结果', () => {
    expect(filterCheatsheetSections(sheet, '不存在的概念')).toEqual([]);
  });

  it('下载名称保留主题含义并去掉路径字符', () => {
    expect(cheatsheetFilename('路径 / 模式: A\\B', 'html')).toBe('路径 - 模式- A-B-速查表.html');
    expect(cheatsheetFilename('  ', 'md')).toBe('知识要点-速查表.md');
  });
});

describe('学习包文件读取', () => {
  it('先检查文件大小，超限文件不会被读入内存', async () => {
    const text = vi.fn();
    await expect(readTopicPackage({ size: MAX_TOPIC_PACKAGE_BYTES + 1, text })).rejects.toThrow('64 MB');
    expect(text).not.toHaveBeenCalled();
  });

  it('空文件、读取失败和损坏格式都有可操作的错误提示', async () => {
    await expect(readTopicPackage({ size: 0, text: vi.fn() })).rejects.toThrow('空的');
    await expect(readTopicPackage({ size: 20, text: vi.fn().mockRejectedValue(new Error('access denied')) })).rejects.toThrow('重新选择');
    await expect(readTopicPackage({ size: 20, text: async () => '{broken' })).rejects.toThrow('微课堂导出的学习包');
  });

  it('只解析文件，不信任文件声明；结构与引用交给服务端预览校验', async () => {
    const content = { format: 'unexpected', topics: [] };
    expect(await readTopicPackage({ size: 40, text: async () => `\uFEFF${JSON.stringify(content)}` })).toEqual(content);
  });
});
