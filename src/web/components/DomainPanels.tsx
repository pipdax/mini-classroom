import { type ReactNode, useEffect, useState } from 'react';
import { SelectField } from './SelectField';
import { type CognitiveMap, type MapDomain, type MapPoint, api } from '../api';
import { MAX_DOMAIN_DEPTH, domainPathNames } from '../../domain/classification';
import { hasLearned } from '../../domain/memory';
import { UNASSIGNED_ID } from '../../domain/spatial';
import { type Route, routeHash } from '../router';
import { Icon } from './Icon';
import { useDraftRequest, useWindowDraft } from '../window-drafts';

/** 从顶层到这个领域的名字；未归类时为空 */
export function domainPath(domains: MapDomain[], id: string | null): string[] {
  return id ? domainPathNames(domains, id) : [];
}

/** 和 AI 商量归属时预置的问题 */
export function discussQuestion(domains: MapDomain[], point: { title: string; domainId: string | null }): string {
  const path = domainPath(domains, point.domainId);
  return path.length > 0 ? `「${point.title}」现在归在「${path.join(' / ')}」，放在这里合适吗？` : `「${point.title}」应该归到哪个领域？`;
}

/** 下拉框用的领域列表：按领域树顺序，名字带上完整路径 */
function domainOptions(domains: MapDomain[]) {
  const ids = new Set(domains.map((d) => d.id));
  const walk = (parentId: string | null): { id: string; label: string; depth: number }[] =>
    domains
      .filter((d) => (parentId === null ? d.parentId === null || !ids.has(d.parentId) : d.parentId === parentId))
      .flatMap((d) => {
        const path = domainPath(domains, d.id);
        return [{ id: d.id, label: path.join(' / '), depth: path.length }, ...walk(d.id)];
      });
  return walk(null);
}

/**
 * 领域详情：路径、内容统计、候选名（点一下改选）、改名、子领域、直接放在这里的内容，空领域可删除。
 * AI 归类、还没确认的内容可以一键确认。
 */
export function DomainPanel({ map, domainId, closeTo, onChanged }: { map: CognitiveMap; domainId: string; closeTo: Route; onChanged: () => void }) {
  const domain = map.domains.find((d) => d.id === domainId);
  const [name, setName, clearName] = useWindowDraft(`domain-name:${domainId}`, domain?.name ?? '');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [working, setBusy] = useState(false);
  const renameRequest = useDraftRequest<string>(`domain-name:${domainId}`, done => {
    clearName();
    setMessage(done);
    onChanged();
  }, e => setError(e.message));
  const busy = working || renameRequest.busy;

  if (!domain) {
    return (
      <section className="panel white domain-panel">
        <a className="back-link" href={routeHash(closeTo)}><Icon name="back" />收起</a>
        <p className="muted">这个领域已经不存在了。</p>
      </section>
    );
  }

  const path = domainPath(map.domains, domain.id);
  const children = map.domains.filter((d) => d.parentId === domain.id);
  const points = map.points.filter((p) => p.domainId === domain.id && !p.excluded);
  const known = map.existingKnowledge.filter((k) => k.domainId === domain.id);
  const unconfirmed = [
    ...points.filter((p) => !p.domainLocked).map((p) => ({ kind: 'point' as const, id: p.id })),
    ...known.filter((k) => !k.domainLocked).map((k) => ({ kind: 'existing' as const, id: k.id })),
  ];
  const hidden = map.points.filter((p) => p.domainId === domain.id && p.excluded).length;
  // 统计含全部子领域
  const subtree = new Set([domain.id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const d of map.domains) {
      if (d.parentId && subtree.has(d.parentId) && !subtree.has(d.id)) {
        subtree.add(d.id);
        grew = true;
      }
    }
  }
  const allPoints = map.points.filter((p) => p.domainId !== null && subtree.has(p.domainId) && !p.excluded);
  const allKnown = map.existingKnowledge.filter((k) => k.domainId !== null && subtree.has(k.domainId));
  const empty = children.length === 0 && points.length === 0 && known.length === 0 && hidden === 0;

  async function act(run: () => Promise<unknown>, done: string) {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await run();
      await onChanged();
      setMessage(done);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function rename(next: string, done: string) {
    if (busy || !next || next === domain!.name) return;
    setError('');
    setMessage('');
    renameRequest.start(api.renameDomain(domainId, next).then(() => done));
  }

  async function remove() {
    if (!window.confirm(`删除空领域“${domain!.name}”？`)) return;
    setBusy(true);
    try {
      await api.deleteDomain(domain!.id);
      clearName();
      window.location.hash = routeHash(closeTo);
      onChanged();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <section className="panel white domain-panel" aria-labelledby="domain-title">
      <a className="back-link" href={routeHash(closeTo)}><Icon name="back" />收起</a>
      {path.length > 1 && <p className="muted small">{path.slice(0, -1).join(' / ')}</p>}
      <h2 id="domain-title" className="domain-title">{domain.name}</h2>
      <p className="muted small" style={{ marginTop: 4 }}>
        {[
          `知识点 ${allPoints.length} 个，已学 ${allPoints.filter((p) => hasLearned(p.stage)).length} 个`,
          allKnown.length > 0 ? `已有知识 ${allKnown.length} 条` : '',
          children.length > 0 ? `子领域 ${children.length} 个` : '',
        ].filter(Boolean).join(' · ')}
      </p>

      {domain.candidates.length > 1 && (
        <div className="domain-block">
          <h3 className="small muted">候选名称</h3>
          <div className="domain-candidates" role="group" aria-label="候选名称">
            {domain.candidates.map((candidate) => (
              <button
                key={candidate}
                type="button"
                aria-pressed={candidate === domain.name}
                disabled={busy || candidate === domain.name}
                onClick={() => rename(candidate, `已改用“${candidate}”。`)}
              >
                {candidate}
              </button>
            ))}
          </div>
        </div>
      )}

      <form className="domain-block domain-rename" onSubmit={event => { event.preventDefault(); rename(name.trim(), '已改名。'); }}>
        <h3 className="small muted">改名</h3>
        <div className="domain-inline">
          <input className="input" value={name} maxLength={30} disabled={busy} onChange={(e) => setName(e.target.value)} aria-label="领域名称" />
          <button type="submit" className="btn small" disabled={busy || !name.trim() || name.trim() === domain.name}>保存</button>
        </div>
      </form>

      {message && <p className="notice ok" style={{ marginTop: 12 }}>{message}</p>}
      {error && <p className="error-text" style={{ marginTop: 12 }}>{error}</p>}

      {children.length > 0 && (
        <div className="domain-block">
          <h3 className="small muted">子领域</h3>
          <div className="domain-links">
            {children.map((child) => (
              <a key={child.id} href={routeHash({ name: 'starmap', domainId: child.id })}>{child.name}</a>
            ))}
          </div>
        </div>
      )}

      {(points.length > 0 || known.length > 0) && (
        <div className="domain-block">
          <div className="domain-block-head">
            <h3 className="small muted">直接放在这里的内容</h3>
            {unconfirmed.length > 0 && (
              <button type="button" className="btn small ghost" disabled={busy} onClick={() => act(() => api.assignDomains(unconfirmed.map((u) => ({ ...u, domainId: domain.id }))), `已确认 ${unconfirmed.length} 项。`)}>
                全部确认（{unconfirmed.length}）
              </button>
            )}
          </div>
          <ul className="domain-items">
            {points.map((p) => (
              <li key={p.id}>
                <a href={routeHash({ name: 'starmap', pointId: p.id })}>{p.title}</a>
                {!p.domainLocked && <span className="muted small">AI 归类</span>}
              </li>
            ))}
            {known.map((k) => (
              <li key={k.id}>
                <a href={routeHash({ name: 'starmap', knownId: k.id })}>{k.text}<span className="muted small">（已有知识）</span></a>
                {!k.domainLocked && <span className="muted small">AI 归类</span>}
              </li>
            ))}
          </ul>
        </div>
      )}

      {empty && (
        <div className="domain-block">
          <button type="button" className="btn small danger" disabled={busy} onClick={remove}>删除这个空领域</button>
        </div>
      )}
    </section>
  );
}

/** 未归类区域：还没有领域的内容，可以手动重试 AI 归类；重试后每隔几秒刷新，直到归完或一分钟后 */
export function UnassignedPanel({ map, closeTo, onChanged }: { map: CognitiveMap; closeTo: Route; onChanged: () => void }) {
  const points = map.points.filter((p) => p.domainId === null && !p.excluded);
  const known = map.existingKnowledge.filter((k) => k.domainId === null);
  const total = points.length + known.length;
  const [waitingSince, setWaitingSince] = useState<number | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (waitingSince === null) return;
    if (total === 0 || Date.now() - waitingSince > 60_000) {
      setWaitingSince(null);
      return;
    }
    const timer = setTimeout(onChanged, 4000);
    return () => clearTimeout(timer);
  }, [waitingSince, map]);

  async function retry() {
    setError('');
    try {
      await api.retryClassification();
      setWaitingSince(Date.now());
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <section className="panel white domain-panel" aria-labelledby="unassigned-title">
      <a className="back-link" href={routeHash(closeTo)}><Icon name="back" />收起</a>
      <h2 id="unassigned-title" className="domain-title">未归类</h2>
      <p className="muted small" style={{ marginTop: 4 }}>
        {total > 0 ? `${total} 项还没有领域。AI 归类在后台进行，失败时会自动重试。` : '全部内容都已归入领域。'}
      </p>
      {total > 0 && (
        <div className="actions-row">
          <button type="button" className="btn small" disabled={waitingSince !== null} onClick={retry}>
            {waitingSince !== null ? '正在归类…' : '现在重新归类'}
          </button>
        </div>
      )}
      {error && <p className="error-text" style={{ marginTop: 12 }}>{error}</p>}
      {total > 0 && (
        <ul className="domain-items" style={{ marginTop: 16 }}>
          {points.map((p) => (
            <li key={p.id}><a href={routeHash({ name: 'starmap', pointId: p.id })}>{p.title}</a></li>
          ))}
          {known.map((k) => (
            <li key={k.id}><a href={routeHash({ name: 'starmap', knownId: k.id })}>{k.text}<span className="muted small">（已有知识）</span></a></li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * 已有知识的详情：内容、来源（哪个主题的摸底自述，或手动添加），以及领域归属。
 * 已有知识没有掌握阶段和作答记录，所以只有这些。
 */
export function ExistingPanel({ map, knownId, closeTo, onChanged }: { map: CognitiveMap; knownId: string; closeTo: Route; onChanged: () => void }) {
  const known = map.existingKnowledge.find((k) => k.id === knownId);
  const topic = known?.topicId ? map.topics.find((t) => t.id === known.topicId) : undefined;
  return (
    <section className="panel white" aria-labelledby="known-title">
      <a className="back-link" href={routeHash(closeTo)}>
        <Icon name="back" />
        收起
      </a>
      {!known && <p className="muted">这条已有知识不存在，可能已经删除。</p>}
      {known && (
        <>
          <h2 id="known-title" style={{ fontSize: 18, lineHeight: '26px' }}>{known.text}</h2>
          <div className="actions-row" style={{ marginTop: 12 }}>
            <span className="pill">已有知识</span>
            <span className="muted small">{topic ? `来自「${topic.title}」的摸底自述` : '手动添加'}</span>
          </div>
          <PointDomain
            key={`${known.domainId}-${known.domainLocked}`}
            map={map}
            item={{ kind: 'existing', id: known.id, domainId: known.domainId, domainLocked: known.domainLocked }}
            onChanged={onChanged}
          />
        </>
      )}
    </section>
  );
}

/** 有领域归属的内容：知识点或已有知识 */
export interface DomainItem {
  kind: 'point' | 'existing';
  id: string;
  domainId: string | null;
  domainLocked: boolean;
}

type DomainDraft =
  | { mode: 'pick'; target: string }
  | { mode: 'create'; name: string; parentId: string };

/**
 * 知识点或已有知识的领域归属：同意 AI 的归类、换到已有领域、新建领域放进去，操作后锁定；给了 onDiscuss 时还可以和 AI 商量。
 * heading 默认是“领域”，一节结束时的确认清单里换成知识点名称。
 */
export function PointDomain(props: { map: CognitiveMap; item: DomainItem; onChanged: () => void; heading?: ReactNode; onDiscuss?: () => void }) {
  const { map, item: point, onChanged, heading = '领域', onDiscuss } = props;
  const key = `domain-assignment:${point.kind}:${point.id}`;
  const [draft, edit, discard] = useWindowDraft<DomainDraft | null>(key, null);
  const options = domainOptions(map.domains);
  const [error, setError] = useState('');
  const path = domainPath(map.domains, point.domainId);
  const request = useDraftRequest<void>(key, () => {
    discard();
    onChanged();
  }, e => {
    setError(e.message);
    if (draft?.mode === 'pick') onChanged();
  });
  const busy = request.busy;

  async function assign(domainId: string) {
    await api.assignDomains([{ kind: point.kind, id: point.id, domainId }]);
  }

  function run(action: () => Promise<void>) {
    if (busy) return;
    setError('');
    request.start(action());
  }

  function cancel() {
    discard();
    setError('');
  }

  return (
    <div className="point-domain">
      <h3 className="small muted">{heading}</h3>
      <p>
        {path.length > 0 ? path.join(' / ') : '未归类'}
        {path.length > 0 && <span className={`pill ${point.domainLocked ? 'accent' : ''}`} style={{ marginLeft: 8 }}>{point.domainLocked ? '已确认' : 'AI 归类'}</span>}
      </p>
      {!draft && (
        <div className="actions-row">
          {point.domainId && !point.domainLocked && (
            <button type="button" className="btn small" disabled={busy} onClick={() => run(() => assign(point.domainId!))}>同意</button>
          )}
          {options.length > 0 && <button type="button" className="btn small ghost" disabled={busy} onClick={() => edit({ mode: 'pick', target: point.domainId ?? options[0]!.id })}>换一个</button>}
          <button type="button" className="btn small ghost" disabled={busy} onClick={() => edit({ mode: 'create', name: '', parentId: point.domainId ?? '' })}>新建领域</button>
          {onDiscuss && <button type="button" className="btn small ghost" disabled={busy} onClick={onDiscuss}>和 AI 商量</button>}
        </div>
      )}
      {draft?.mode === 'pick' && (
        <form className="domain-inline" onSubmit={(e) => { e.preventDefault(); run(() => assign(draft.target)); }}>
          <SelectField label="换到哪个领域" value={draft.target} onChange={target => edit({ ...draft, target })} disabled={busy}
            options={options.map((option) => ({ value: option.id, label: option.label }))} />
          <button type="submit" className="btn small" disabled={busy || !draft.target}>确定</button>
          <button type="button" className="btn small ghost" onClick={cancel} disabled={busy}>取消</button>
        </form>
      )}
      {draft?.mode === 'create' && (
        <form
          className="domain-create"
          onSubmit={(e) => {
            e.preventDefault();
            run(async () => {
              const created = await api.createDomain(draft.name.trim(), draft.parentId || null);
              // 领域已创建，归入失败时只需重新确认归属，避免再建同名领域。
              edit({ mode: 'pick', target: created.id });
              await assign(created.id);
            });
          }}
        >
          <input className="input" value={draft.name} maxLength={30} disabled={busy} onChange={e => edit({ ...draft, name: e.target.value })} placeholder="新领域的名字" aria-label="新领域的名字" />
          <SelectField label="放在哪个领域下面" value={draft.parentId} onChange={parentId => edit({ ...draft, parentId })} disabled={busy}
            options={[{ value: '', label: '作为顶层领域' }, ...options.filter((option) => option.depth < MAX_DOMAIN_DEPTH).map((option) => ({ value: option.id, label: `放在 ${option.label} 下` }))]} />
          <div className="actions-row" style={{ marginTop: 0 }}>
            <button type="submit" className="btn small" disabled={busy || !draft.name.trim()}>新建并归入</button>
            <button type="button" className="btn small ghost" onClick={cancel} disabled={busy}>取消</button>
          </div>
        </form>
      )}
      {error && <p className="error-text" style={{ marginTop: 8 }}>{error}</p>}
    </div>
  );
}
