import { type ReactNode, useState } from 'react';
import { Autocomplete } from '@base-ui/react/autocomplete';
import { type CognitiveMap, api } from '../api';
import { Icon, Mark } from '../components/Icon';
import { DomainPanel, ExistingPanel, UnassignedPanel } from '../components/DomainPanels';
import { type FocusRequest, SpatialMap } from '../components/SpatialMap';
import { UNASSIGNED_ID } from '../../domain/spatial';
import { useResource } from '../hooks';
import { navigate, routeHash } from '../router';
import { PointPanel, summaryLine } from './MapScreen';

/**
 * 认知星图：认知地图的空间视图，独占整个窗口，不显示侧栏。
 * 左上角保留品牌标识、返回首页和下拉菜单，其余空间都给星图；点开知识点或领域时详情在右侧。
 */
export function StarMapScreen({ pointId, knownId, domainId, menu }: { pointId?: string; knownId?: string; domainId?: string; menu: ReactNode }) {
  const map = useResource(() => api.map(), []);
  const data = map.data;
  const learned = data?.topics.reduce((n, t) => n + t.learned, 0) ?? 0;
  const total = data?.topics.reduce((n, t) => n + t.total, 0) ?? 0;

  return (
    <div className="starmap-page">
      <header className="starmap-top">
        <div className="starmap-nav">
          <a className="brand" href={routeHash({ name: 'home' })} aria-label="微课堂首页" title="返回首页">
            <Mark />
            <span>微课堂</span>
          </a>
          <a className="icon-btn" href={routeHash({ name: 'home' })} aria-label="返回首页" title="返回首页">
            <Icon name="home" />
          </a>
          {menu}
        </div>
        <h1>认知星图</h1>
        <span className="muted small starmap-summary">{data ? summaryLine(data, learned, total) : '正在读取…'}</span>
      </header>
      {map.error && <p className="error-text">没能读取认知星图：{map.error}</p>}
      {data && data.topics.length === 0 && <div className="empty">还没有学习主题。回到"今天"添加一个想学的主题。</div>}
      {data && data.topics.length > 0 && <StarMapBody map={data} pointId={pointId} knownId={knownId} domainId={domainId} onChanged={map.reload} />}
    </div>
  );
}

/**
 * 上方是主题卡片（一行，超出折叠）和搜索，下方是星图。
 * 主题卡片只做筛选：选中后该主题的知识点保持原样，其他淡化，视角缩放到该主题。
 */
function StarMapBody(props: { map: CognitiveMap; pointId?: string; knownId?: string; domainId?: string; onChanged: () => void }) {
  const { map, pointId, knownId, domainId, onChanged } = props;
  const [topic, setTopic] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [focus, setFocus] = useState<FocusRequest | null>(null);
  const [query, setQuery] = useState('');
  const topics = [...map.topics].sort((a, b) => (b.lastStudiedAt ?? '').localeCompare(a.lastStudiedAt ?? '') || a.createdAt.localeCompare(b.createdAt));
  const VISIBLE = 5;
  const shown = expanded ? topics : topics.slice(0, VISIBLE);
  const targets = [
    ...map.domains.map((d) => ({ id: d.id, name: d.name })),
    ...map.points.filter((p) => !p.excluded).map((p) => ({ id: p.id, name: p.title })),
    ...map.existingKnowledge.map((k) => ({ id: k.id, name: k.text })),
  ];

  function search() {
    const q = query.trim();
    if (!q) return;
    const target = targets.find((t) => t.name === q) ?? targets.find((t) => t.name.includes(q));
    if (target) setFocus({ id: target.id, nonce: Date.now() });
  }

  return (
    <>
      <div className="spatial-bar">
        <div className={`spatial-topics ${expanded ? 'expanded' : ''}`} role="group" aria-label="按主题筛选">
          {shown.map((t) => (
            <button
              key={t.id}
              type="button"
              className={`spatial-topic ${t.status === 'paused' ? 'paused' : ''}`}
              aria-pressed={topic === t.id}
              onClick={() => setTopic(topic === t.id ? null : t.id)}
            >
              <b title={t.title}>{t.title}</b>
              <span>
                已学 {t.learned}/{t.total - t.excluded}
                {t.due > 0 && <em> · {t.due} 个到期</em>}
                {t.status === 'paused' && ' · 已暂停'}
              </span>
            </button>
          ))}
          {topics.length > VISIBLE && (
            <button type="button" className="spatial-topic more" onClick={() => setExpanded(!expanded)}>
              {expanded ? '收起' : `+${topics.length - VISIBLE}`}
            </button>
          )}
        </div>
        <form
          className="spatial-search"
          onSubmit={(e) => {
            e.preventDefault();
            search();
          }}
        >
          <Autocomplete.Root items={[...new Set(targets.map((target) => target.name))]} value={query} onValueChange={setQuery}>
            <Autocomplete.Input placeholder="搜索知识点、已有知识或领域" aria-label="搜索知识点、已有知识或领域" />
            <Autocomplete.Portal>
              <Autocomplete.Positioner className="dropdown-positioner" sideOffset={6} align="start" collisionPadding={8}>
                <Autocomplete.Popup className="dropdown-popup">
                  <Autocomplete.Empty><div className="dropdown-empty">没有匹配的内容</div></Autocomplete.Empty>
                  <Autocomplete.List className="dropdown-list">
                    {(name: string) => <Autocomplete.Item key={name} value={name} className="dropdown-option search-option">{name}</Autocomplete.Item>}
                  </Autocomplete.List>
                </Autocomplete.Popup>
              </Autocomplete.Positioner>
            </Autocomplete.Portal>
          </Autocomplete.Root>
          <button type="submit" className="spatial-search-submit" aria-label="定位搜索结果" title="定位搜索结果"><Icon name="search" /></button>
        </form>
      </div>
      <div className="starmap-main">
        <SpatialMap
          map={map}
          selectedLeafId={pointId ?? knownId}
          selectedDomainId={domainId}
          topicFilter={topic}
          focus={focus}
          onSelectLeaf={(leaf) => {
            if (!leaf) navigate({ name: 'starmap' });
            else if (leaf.kind === 'point') navigate({ name: 'starmap', pointId: leaf.id });
            else navigate({ name: 'starmap', knownId: leaf.id });
          }}
          onSelectDomain={(id) => navigate({ name: 'starmap', domainId: id })}
        />
        {(pointId || knownId || domainId) && (
          <aside className="starmap-panel">
            {pointId && <PointPanel key={pointId} pointId={pointId} map={map} onChanged={onChanged} closeTo={{ name: 'starmap' }} />}
            {knownId && <ExistingPanel key={knownId} map={map} knownId={knownId} closeTo={{ name: 'starmap' }} onChanged={onChanged} />}
            {domainId === UNASSIGNED_ID && <UnassignedPanel map={map} closeTo={{ name: 'starmap' }} onChanged={onChanged} />}
            {domainId && domainId !== UNASSIGNED_ID && <DomainPanel key={domainId} map={map} domainId={domainId} closeTo={{ name: 'starmap' }} onChanged={onChanged} />}
          </aside>
        )}
      </div>
    </>
  );
}
