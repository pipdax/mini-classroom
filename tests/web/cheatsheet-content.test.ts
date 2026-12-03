import { describe, expect, it } from 'vitest';
import { cheatsheetMarkdown, cheatsheetSections, orderedCheatsheetOutline } from '../../src/shared/cheatsheets';

describe('速查表共用目录与正文', () => {
  const sheet = {
    title: 'TypeScript',
    outline: [
      { id: 'child', title: 'Pick', summary: '保留指定属性', parentId: 'group', learned: true },
      { id: 'group', title: '工具类型', summary: '未学的完整概述', parentId: null, learned: false },
      { id: 'future', title: 'Record', summary: '未学的映射细节', parentId: 'group', learned: false },
    ],
    entries: [{ pointId: 'child', markdown: '- 只保留指定属性。' }],
  };

  it('未学父知识只作为分组标题，目录完整，正文仅含已学要点', () => {
    expect(orderedCheatsheetOutline(sheet.outline).map((point) => point.id)).toEqual(['group', 'child', 'future']);
    expect(cheatsheetSections(sheet).map((section) => [section.point.title, section.markdown])).toEqual([
      ['工具类型', null], ['Pick', '- 只保留指定属性。'],
    ]);
    const markdown = cheatsheetMarkdown(sheet);
    expect(markdown).toContain('工具类型（未学）');
    expect(markdown).toContain('Record（未学）');
    expect(markdown).toContain('### 工具类型\n\n#### Pick\n\n- 只保留指定属性。');
    expect(markdown).not.toMatch(/未学的完整概述|未学的映射细节/);
  });

  it('知识关系异常形成环时，每个知识点仍只出现一次', () => {
    const outline = sheet.outline.map((point) => point.id === 'group' ? { ...point, parentId: 'child' } : point);
    const ordered = orderedCheatsheetOutline(outline);
    expect(ordered).toHaveLength(3);
    expect(new Set(ordered.map((point) => point.id)).size).toBe(3);
    expect(cheatsheetSections({ ...sheet, outline })).toHaveLength(2);
  });
});
