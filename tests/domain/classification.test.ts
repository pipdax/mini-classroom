import { describe, expect, it } from 'vitest';
import { MAX_DOMAIN_DEPTH, type Proposal, domainDepth, planClassification } from '../../src/domain/classification';

/** 已有领域树：Web 与网络 → HTTP 协议 */
const EXISTING = [
  { id: 'web', parentId: null, name: 'Web 与网络' },
  { id: 'http', parentId: 'web', name: 'HTTP 协议' },
];
const REFS = new Map([
  ['d1', 'web'],
  ['d2', 'http'],
]);

function plan(proposal: Proposal, existing = EXISTING, refs = REFS) {
  let n = 0;
  return planClassification(existing, refs, proposal, () => `new-${++n}`);
}

describe('领域深度', () => {
  it('顶层为 1，逐级加 1；父领域丢失的当作顶层', () => {
    expect(domainDepth(EXISTING, 'web')).toBe(1);
    expect(domainDepth(EXISTING, 'http')).toBe(2);
    expect(domainDepth([{ id: 'x', parentId: 'gone', name: 'x' }], 'x')).toBe(1);
  });
});

describe('整理归类方案', () => {
  it('归入已有领域时不新建任何领域', () => {
    const result = plan({ newDomains: [], assignments: [{ item: 'i1', domain: 'd2' }] });
    expect(result.created).toEqual([]);
    expect(result.assignments).toEqual(new Map([['i1', 'http']]));
  });

  it('新领域可以挂在已有领域下、挂在本次新领域下或作为顶层；父领域先于子领域创建，默认名取第一个候选', () => {
    const result = plan({
      newDomains: [
        // 子领域写在父领域前面，也要先建父领域
        { ref: 'n2', parent: 'n1', names: ['提示工程', '提示词', 'Prompt'] },
        { ref: 'n1', parent: null, names: ['AI 智能体', '智能体', 'Agent'] },
        { ref: 'n3', parent: 'd1', names: ['浏览器', '前端运行环境', '客户端'] },
      ],
      assignments: [
        { item: 'i1', domain: 'n2' },
        { item: 'i2', domain: 'n3' },
      ],
    });
    expect(result.created).toEqual([
      { id: 'new-1', parentId: null, name: 'AI 智能体', candidates: ['AI 智能体', '智能体', 'Agent'] },
      { id: 'new-2', parentId: 'new-1', name: '提示工程', candidates: ['提示工程', '提示词', 'Prompt'] },
      { id: 'new-3', parentId: 'web', name: '浏览器', candidates: ['浏览器', '前端运行环境', '客户端'] },
    ]);
    expect(result.assignments).toEqual(new Map([['i1', 'new-2'], ['i2', 'new-3']]));
  });

  it('同一位置已有同名领域时复用，不重复建', () => {
    const result = plan({
      newDomains: [
        { ref: 'n1', parent: 'd1', names: [' http 协议 ', 'HTTP', '超文本'] },
        { ref: 'n2', parent: null, names: ['数据库', 'DB', '存储'] },
        { ref: 'n3', parent: null, names: ['数据库', '数据存储', '持久化'] },
      ],
      assignments: [
        { item: 'i1', domain: 'n1' },
        { item: 'i2', domain: 'n2' },
        { item: 'i3', domain: 'n3' },
      ],
    });
    expect(result.created.map((d) => d.name)).toEqual(['数据库']);
    expect(result.assignments.get('i1')).toBe('http');
    expect(result.assignments.get('i3')).toBe(result.assignments.get('i2'));
  });

  it('没有内容的新领域不建；但有内容的子领域会带上它的上级', () => {
    const result = plan({
      newDomains: [
        { ref: 'n1', parent: null, names: ['空的'] },
        { ref: 'n2', parent: null, names: ['上级'] },
        { ref: 'n3', parent: 'n2', names: ['下级'] },
      ],
      assignments: [{ item: 'i1', domain: 'n3' }],
    });
    expect(result.created.map((d) => d.name)).toEqual(['上级', '下级']);
  });

  it(`超过 ${MAX_DOMAIN_DEPTH} 层的新领域不建，内容归到最深的有效上级`, () => {
    const chain = Array.from({ length: MAX_DOMAIN_DEPTH + 1 }, (_, i) => ({ ref: `n${i + 1}`, parent: i === 0 ? null : `n${i}`, names: [`第 ${i + 1} 层`] }));
    const result = plan({ newDomains: chain, assignments: [{ item: 'i1', domain: `n${MAX_DOMAIN_DEPTH + 1}` }] });
    expect(result.created).toHaveLength(MAX_DOMAIN_DEPTH);
    expect(result.assignments.get('i1')).toBe(result.created.at(-1)!.id);
  });

  it('引用不存在的领域、互为上级的环、没有名字的新领域：不建，内容留在未归类或退回上级', () => {
    const result = plan({
      newDomains: [
        { ref: 'a', parent: 'b', names: ['甲'] },
        { ref: 'b', parent: 'a', names: ['乙'] },
        { ref: 'blank', parent: 'd2', names: ['  '] },
      ],
      assignments: [
        { item: 'i1', domain: 'nowhere' },
        { item: 'i2', domain: 'a' },
        { item: 'i3', domain: 'blank' },
      ],
    });
    expect(result.created).toEqual([]);
    expect(result.assignments.has('i1')).toBe(false);
    expect(result.assignments.has('i2')).toBe(false);
    expect(result.assignments.get('i3')).toBe('http');
  });

  it('同一项内容给了多个归属时取第一个；候选名去重后最多 3 个', () => {
    const result = plan({
      newDomains: [{ ref: 'n1', parent: null, names: ['甲', '甲', '乙', '丙', '丁'] }],
      assignments: [
        { item: 'i1', domain: 'd1' },
        { item: 'i1', domain: 'n1' },
        { item: 'i2', domain: 'n1' },
      ],
    });
    expect(result.assignments.get('i1')).toBe('web');
    expect(result.created[0]!.candidates).toEqual(['甲', '乙', '丙']);
  });
});
