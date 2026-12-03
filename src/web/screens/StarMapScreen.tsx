import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Autocomplete } from '@base-ui/react/autocomplete';
import { Menu } from '@base-ui/react/menu';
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
  const due = data?.topics.reduce((n, t) => n + t.due, 0) ?? 0;
  const edge = data?.topics.reduce((n, t) => n + t.edge, 0) ?? 0;

  return (
    <div className="starmap-page">
      <header className="starmap-top" data-tour="starmap">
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
        <span className="muted small starmap-summary" title={data ? summaryLine(data, learned, total) : undefined}>
          {data ? `已学 ${learned}/${total} · 待复习 ${due} · 可学 ${edge}` : '正在读取…'}
        </span>
      </header>
      {map.error && <p className="error-text">没能读取认知星图：{map.error}</p>}
      {data && data.topics.length === 0 && <div className="empty">还没有学习主题。回到"今天"添加一个想学的主题。</div>}
      {data && data.topics.length > 0 && <StarMapBody map={data} pointId={pointId} knownId={knownId} domainId={domainId} onChanged={map.reload} />}
    </div>
  );
}

/**
 * 上方是单排双行主题卡片和搜索，更多主题通过浮层选择，下方是星图。
 * 主题卡片只做筛选：选中后该主题的知识点保持原样，其他淡化，视角缩放到该主题。
 */
function StarMapBody(props: { map: CognitiveMap; pointId?: string; knownId?: string; domainId?: string; onChanged: () => void }) {
  const { map, pointId, knownId, domainId, onChanged } = props;
  const [topic, setTopic] = useState<string | null>(null);
  const [focus, setFocus] = useState<FocusRequest | null>(null);
  const [query, setQuery] = useState('');
  const topics = [...map.topics].sort((a, b) => (b.lastStudiedAt ?? '').localeCompare(a.lastStudiedAt ?? '') || a.createdAt.localeCompare(b.createdAt));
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
        <StarMapTopics topics={topics} selected={topic} onSelect={setTopic} />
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

/** 根据可用宽度保留单排主题入口，更多主题浮层不会挤压星图。 */
function StarMapTopics({ topics, selected, onSelect }: {
  topics: CognitiveMap['topics'];
  selected: string | null;
  onSelect: (id: string | null) => void;
}) {
  const rowRef = useRef<HTMLDivElement>(null);
  const [visibleCount, setVisibleCount] = useState(5);

  useEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    const update = () => {
      // 卡片至少预留 140px，间隔为 6px；需要更多入口时另留 88px。
      const cardWidth = 140;
      const gap = 6;
      const menuWidth = 88;
      const capacity = Math.min(5, Math.floor((row.clientWidth + gap) / (cardWidth + gap)));
      if (capacity >= topics.length) setVisibleCount(topics.length);
      else setVisibleCount(Math.max(0, Math.min(5, Math.floor((row.clientWidth - menuWidth) / (cardWidth + gap)))));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(row);
    return () => observer.disconnect();
  }, [topics.length]);

  const shown = topics.slice(0, visibleCount);
  const selectedTopic = topics.find((topic) => topic.id === selected);
  if (selectedTopic && shown.length > 0 && !shown.some((topic) => topic.id === selected)) {
    shown[shown.length - 1] = selectedTopic;
  }
  const hiddenCount = topics.length - shown.length;
  let moreTitle = '更多主题';
  let moreDescription = `另有 ${hiddenCount} 个`;
  if (shown.length === 0) {
    moreTitle = selectedTopic?.title ?? '全部主题';
    moreDescription = selectedTopic ? '切换主题' : `${topics.length} 个主题`;
  }

  return (
    <div ref={rowRef} className="spatial-topics" role="group" aria-label="按主题筛选">
      {shown.map((topic) => (
        <button
          key={topic.id}
          type="button"
          className={`spatial-topic ${topic.status === 'paused' ? 'paused' : ''}`}
          aria-pressed={selected === topic.id}
          onClick={() => onSelect(selected === topic.id ? null : topic.id)}
        >
          <StarMapTopicLabel topic={topic} />
        </button>
      ))}
      {hiddenCount > 0 && (
        <Menu.Root modal={false}>
          <Menu.Trigger className="spatial-topic more" aria-label="更多主题" title={shown.length === 0 ? selectedTopic?.title : undefined}>
            <b>{moreTitle}</b>
            <span>{moreDescription}</span>
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Positioner className="dropdown-positioner" align="start" sideOffset={6} collisionPadding={8}>
              <Menu.Popup className="dropdown-popup starmap-topics-popup" aria-label="选择筛选主题">
                <div className="dropdown-list">
                  <Menu.Item className="dropdown-option" onClick={() => onSelect(null)}>
                    <span className="dropdown-check">{selected === null && <Icon name="check" />}</span>
                    全部主题
                  </Menu.Item>
                  {topics.map((topic) => (
                    <Menu.CheckboxItem key={topic.id} className="dropdown-option" label={topic.title} checked={selected === topic.id} onCheckedChange={(checked) => onSelect(checked ? topic.id : null)} closeOnClick>
                      <span className="dropdown-check"><Menu.CheckboxItemIndicator><Icon name="check" /></Menu.CheckboxItemIndicator></span>
                      <span className="starmap-topic-option"><StarMapTopicLabel topic={topic} /></span>
                    </Menu.CheckboxItem>
                  ))}
                </div>
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
      )}
    </div>
  );
}

/** 主题名称和学习进度分两行展示，卡片与更多主题列表保持相同信息。 */
function StarMapTopicLabel({ topic }: { topic: CognitiveMap['topics'][number] }) {
  const progress = `已学 ${topic.learned}/${topic.total - topic.excluded}${topic.due > 0 ? ` · ${topic.due} 个到期` : ''}${topic.status === 'paused' ? ' · 已暂停' : ''}`;
  return (
    <>
      <b title={topic.title}>{topic.title}</b>
      <span title={progress}>
        已学 {topic.learned}/{topic.total - topic.excluded}
        {topic.due > 0 && <em> · {topic.due} 个到期</em>}
        {topic.status === 'paused' && ' · 已暂停'}
      </span>
    </>
  );
}
