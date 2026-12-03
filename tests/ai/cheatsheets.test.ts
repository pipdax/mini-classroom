import { describe, expect, it } from 'vitest';
import { generateCheatsheet } from '../../src/ai/generators';
import type { StructuredModel } from '../../src/ai/gateway';

const input = {
  topicTitle: '工具类型',
  points: [{ pointId: 'a', title: 'Pick', summary: '保留指定属性' }, { pointId: 'b', title: 'Omit', summary: '排除指定属性' }],
  relations: [{ from: 'Pick', to: 'Omit', type: 'confusable' as const }],
};
const note = (pointId: string, markdown = '- 简短的知识要点。') => ({ pointId, markdown });
function modelOutput(value: unknown): StructuredModel {
  return { async generate<T>() { return value as T; } };
}

describe('速查要点的生成边界', () => {
  it.each([
    { name: '遗漏知识点', entries: [note('a')] },
    { name: '同一知识点重复', entries: [note('a'), note('a')] },
    { name: '加入未请求的知识点', entries: [note('a'), note('outside')] },
    { name: '返回空要点', entries: [note('a'), note('b', '   ')] },
    { name: '正文引用在线图片', entries: [note('a'), note('b', '![图](https://example.com/diagram.png)')] },
    { name: '正文包含 HTML', entries: [note('a'), note('b', '<svg onload="alert(1)"></svg>')] },
  ])('$name 时拒绝结果，不能提交不完整或不可独立阅读的资料', async ({ entries }) => {
    await expect(generateCheatsheet(modelOutput({ entries }), input)).rejects.toThrow();
  });

  it('代码示例里的 HTML 和图片语法属于可阅读的文字，正常保留', async () => {
    const entries = [note('a', '- 标签示例：`<button>`。'), note('b', '```html\n<img src="photo.png" alt="照片">\n```')];
    expect(await generateCheatsheet(modelOutput({ entries }), input)).toEqual(entries);
  });
});
