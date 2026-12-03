import type { Cheatsheet } from './api';
import { cheatsheetSections } from '../shared/cheatsheets';
import { MAX_TOPIC_PACKAGE_BYTES } from '../shared/topic-package';

export type OutlinePoint = Cheatsheet['outline'][number];
/** 搜索已生成的要点，保留命中的完整祖先标题，使结果仍有知识上下文。 */
export function filterCheatsheetSections(sheet: Cheatsheet, query = ''): ReturnType<typeof cheatsheetSections> {
  const sections = cheatsheetSections(sheet);
  const keyword = query.trim().toLocaleLowerCase();
  if (!keyword) return sections;
  const points = new Map(sheet.outline.map(point => [point.id, point]));
  const included = new Set<string>();
  for (const section of sections) {
    if (!section.markdown) continue;
    const ancestors: OutlinePoint[] = [];
    const visited = new Set<string>();
    let point: OutlinePoint | undefined = section.point;
    while (point && !visited.has(point.id)) {
      visited.add(point.id);
      ancestors.push(point);
      point = point.parentId ? points.get(point.parentId) : undefined;
    }
    const searchable = `${ancestors.map(ancestor => ancestor.title).join('\n')}\n${section.point.summary}\n${section.markdown}`.toLocaleLowerCase();
    if (!searchable.includes(keyword)) continue;
    for (const ancestor of ancestors) included.add(ancestor.id);
  }
  return sections.filter(section => included.has(section.point.id));
}

/** 只读取大小允许的文件；内容与引用完整性由导入预览接口统一校验。 */
export async function readTopicPackage(file: Pick<File, 'size' | 'text'>): Promise<unknown> {
  if (file.size > MAX_TOPIC_PACKAGE_BYTES) throw new Error('学习包超过 64 MB，请让分享者分成较小的主题包。');
  if (file.size === 0) throw new Error('这个文件是空的，请重新选择学习包。');
  let source: string;
  try {
    source = await file.text();
  } catch {
    throw new Error('无法读取这个文件，请重新选择学习包。');
  }
  try {
    return JSON.parse(source.replace(/^\uFEFF/, '')) as unknown;
  } catch {
    throw new Error('无法识别这个文件，请选择微课堂导出的学习包。');
  }
}

/** 下载文件名只使用主题名称，避免把路径字符带入文件名。 */
export function cheatsheetFilename(title: string, extension: 'md' | 'html'): string {
  const safeTitle = title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').trim().slice(0, 100) || '知识要点';
  return `${safeTitle}-速查表.${extension}`;
}
