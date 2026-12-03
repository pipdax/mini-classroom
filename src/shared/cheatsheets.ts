/** 一个已学知识点对应一条稳定的速查要点。 */
export interface CheatsheetEntry {
  pointId: string;
  markdown: string;
}

/** 目录保留完整知识结构，尚未学习的知识点没有正文要点。 */
export interface CheatsheetOutlinePoint {
  id: string;
  title: string;
  summary: string;
  parentId: string | null;
  learned: boolean;
}

export interface TopicCheatsheetSummary {
  topicId: string;
  title: string;
  status: 'empty' | 'pending' | 'ready' | 'failed';
  pointCount: number;
  learnedCount: number;
  entryCount: number;
  updatedAt: string | null;
  error: string | null;
}

export interface TopicCheatsheet extends TopicCheatsheetSummary {
  outline: CheatsheetOutlinePoint[];
  entries: CheatsheetEntry[];
  markdown: string;
}

/** 按组成关系展开目录；遇到异常环时仍只展示每个知识点一次。 */
export function orderedCheatsheetOutline(outline: CheatsheetOutlinePoint[]): (CheatsheetOutlinePoint & { depth: number })[] {
  const ids = new Set(outline.map((point) => point.id));
  const children = new Map<string | null, CheatsheetOutlinePoint[]>();
  for (const point of outline) {
    const parent = point.parentId && ids.has(point.parentId) ? point.parentId : null;
    const group = children.get(parent) ?? [];
    group.push(point);
    children.set(parent, group);
  }
  const result: (CheatsheetOutlinePoint & { depth: number })[] = [];
  const visited = new Set<string>();
  function visit(point: CheatsheetOutlinePoint, depth: number): void {
    if (visited.has(point.id)) return;
    visited.add(point.id);
    result.push({ ...point, depth });
    for (const child of children.get(point.id) ?? []) visit(child, depth + 1);
  }
  for (const root of children.get(null) ?? []) visit(root, 0);
  for (const point of outline) visit(point, 0);
  return result;
}

/** 正文按知识结构分组；未学的祖先只作分组标题，没有要点正文。 */
export function cheatsheetSections(sheet: Pick<TopicCheatsheet, 'outline' | 'entries'>): {
  point: CheatsheetOutlinePoint;
  depth: number;
  markdown: string | null;
}[] {
  const points = new Map(sheet.outline.map((point) => [point.id, point]));
  const entries = new Map(sheet.entries.map((entry) => [entry.pointId, entry.markdown]));
  const included = new Set<string>();
  for (const point of sheet.outline) {
    if (!point.learned || !entries.has(point.id)) continue;
    let current: CheatsheetOutlinePoint | undefined = point;
    while (current && !included.has(current.id)) {
      included.add(current.id);
      current = current.parentId ? points.get(current.parentId) : undefined;
    }
  }
  return orderedCheatsheetOutline(sheet.outline).filter((point) => included.has(point.id)).map(({ depth, ...point }) => ({
    point,
    depth,
    markdown: point.learned ? entries.get(point.id) ?? null : null,
  }));
}

/** 让知识点名称作为普通文本进入 Markdown，避免标题被误当成链接或图片。 */
function markdownText(text: string): string {
  return text.replace(/[\r\n]+/g, ' ').replace(/[\\`*_{}\[\]<>#!|]/g, '\\$&');
}

/** 应用内资料和 Markdown 下载共用同一组要点及目录。 */
export function cheatsheetMarkdown(sheet: Pick<TopicCheatsheet, 'title' | 'outline' | 'entries'>): string {
  const outline = orderedCheatsheetOutline(sheet.outline);
  const lines = [`# ${markdownText(sheet.title)} 速查表`, '', '## 知识目录', ''];
  for (const point of outline) {
    lines.push(`${'  '.repeat(Math.min(point.depth, 8))}- ${markdownText(point.title)}${point.learned ? '' : '（未学）'}`);
  }
  lines.push('', '## 知识要点', '');
  for (const section of cheatsheetSections(sheet)) {
    lines.push(`${'#'.repeat(Math.min(3 + section.depth, 6))} ${markdownText(section.point.title)}`, '');
    if (section.markdown) lines.push(section.markdown, '');
  }
  return `${lines.join('\n').trim()}\n`;
}
