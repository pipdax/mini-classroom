import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CognitiveMap, PlacementState } from '../../src/web/api';
import { usePolling, useResource } from '../../src/web/hooks';
import { TopicScreen } from '../../src/web/screens/TopicScreen';
import { createHarness } from '../fixtures/harness';

vi.mock('../../src/web/hooks', () => ({ useResource: vi.fn(), usePolling: vi.fn() }));

const resource = (data: unknown, error = '') => ({ data, error, loading: false, reload: vi.fn() });

function render(map: CognitiveMap, placement: PlacementState, placementError = '') {
  vi.mocked(useResource)
    .mockReturnValueOnce(resource(map))
    .mockReturnValueOnce(resource(placement, placementError))
    .mockReturnValueOnce(resource([]));
  return renderToStaticMarkup(createElement(TopicScreen, { topicId: placement.topicId, onTopicsChanged: vi.fn() }));
}

/** 等待提示必须随真实状态出现和消失，失败不能继续显示为正在生成。 */
describe('新主题的生成反馈', () => {
  beforeEach(() => { vi.mocked(useResource).mockReset(); vi.mocked(usePolling).mockReset(); });

  it('首次生成显示可播报的等待区域，知识点就绪后恢复摸底入口', async () => {
    const h = createHarness();
    const { topicId } = (await h.call('POST', '/api/topics', { title: 'TypeScript 常用技能' })).body;
    const map = (await h.call<CognitiveMap>('GET', '/api/map')).body;
    const placement = (await h.call<PlacementState>('GET', `/api/topics/${topicId}/placement`)).body;
    const waiting = render(map, placement);
    expect(waiting).toContain('正在生成知识点');
    expect(waiting).toContain('role="status"');
    expect(waiting).toContain('aria-live="polite"');
    expect(waiting).not.toContain('aria-valuenow');
    expect(waiting).not.toContain('开始摸底</button>');
    expect(usePolling).toHaveBeenLastCalledWith(true, expect.any(Function));

    await h.worker.runUntilIdle();
    const ready = render((await h.call<CognitiveMap>('GET', '/api/map')).body, placement);
    expect(ready).toContain('开始摸底');
    expect(ready).not.toContain('generation-status');
    expect(usePolling).toHaveBeenLastCalledWith(false, expect.any(Function));
  });

  it('后台备题持续反馈，题目就绪后收起动画并显示可作答内容', async () => {
    const h = createHarness();
    const topicId = await h.startTopic('TypeScript 常用技能', { skipPlacement: false });
    const preparing = (await h.call<PlacementState>('POST', `/api/topics/${topicId}/placement`, { background: '写过 JavaScript' })).body;
    const map = (await h.call<CognitiveMap>('GET', '/api/map')).body;
    const waiting = render(map, preparing);
    expect(waiting).toContain('正在准备摸底题');
    expect(waiting).toContain('role="status"');
    expect(waiting).not.toContain('<textarea');
    expect(usePolling).toHaveBeenLastCalledWith(true, expect.any(Function));

    await h.worker.runUntilIdle();
    const testing = (await h.call<PlacementState>('GET', `/api/topics/${topicId}/placement`)).body;
    expect(testing.status).toBe('testing');
    const ready = render(map, testing);
    expect(ready).toContain('不知道');
    expect(ready).toContain(testing.question!.title);
    expect(ready).not.toContain('generation-status');
    expect(usePolling).toHaveBeenLastCalledWith(false, expect.any(Function));
  });

  it('生成失败时不再显示等待动画，摸底失败保留背景和重试入口', async () => {
    const h = createHarness();
    const topicId = await h.startTopic('TypeScript 常用技能', { skipPlacement: false });
    const map = (await h.call<CognitiveMap>('GET', '/api/map')).body;
    const placement = (await h.call<PlacementState>('GET', `/api/topics/${topicId}/placement`)).body;
    const graphFailed = render({ ...map, topics: map.topics.map(topic => ({ ...topic, graphStatus: 'failed' })) }, placement);
    expect(graphFailed).toContain('知识图谱生成失败');
    expect(graphFailed).not.toContain('generation-status');

    const placementFailed = render(map, { ...placement, preparationFailed: true, background: '写过 JavaScript' });
    expect(placementFailed).toContain('上次准备摸底题没有成功');
    expect(placementFailed).toContain('开始摸底');
    expect(placementFailed).toContain('写过 JavaScript');
    expect(placementFailed).not.toContain('generation-status');
  });

  it('摸底进度读取失败时说明连接问题并提供重试，不把旧状态当作仍在正常生成', async () => {
    const h = createHarness();
    const topicId = await h.startTopic('TypeScript 常用技能', { skipPlacement: false });
    const preparing = (await h.call<PlacementState>('POST', `/api/topics/${topicId}/placement`, { background: '' })).body;
    const map = (await h.call<CognitiveMap>('GET', '/api/map')).body;
    const html = render(map, preparing, '连接暂时中断');
    expect(html).toContain('连接暂时中断');
    expect(html).toContain('重新读取');
    expect(html).toContain('role="alert"');
    expect(html).not.toContain('generation-status');
  });
});
