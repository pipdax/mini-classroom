import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { type Ask, type AskSuggestions, type AskThread, type DomainAdvice, api } from '../api';
import { useResource } from '../hooks';
import { formatTime } from '../labels';
import { Icon } from './Icon';
import { RichMarkdown } from '../RichMarkdown';
import { routeHash } from '../router';
import { useDraftRequest, useWindowDraft } from '../window-drafts';

interface AskDrafts {
  /** 未选择时默认打开最近会话，null 表示用户正在发起新会话。 */
  selected?: string | null;
  inputs: Record<string, { question: string; quote: string | null }>;
}

export interface AskPanelHandle {
  /** 把焦点移到提问框（"有疑问？问一下"按钮用） */
  focus(): void;
  /** 把选中的一段内容作为引用放进提问框 */
  quote(text: string): void;
}

interface AskPanelProps {
  /** 在哪里提问：学习页的某一节，或正在看的知识点 */
  scope: { sessionId?: string; pointId?: string };
  /** 学习页正在学的那一项 */
  itemId?: string | null;
  /** 正在学或正在看的知识点名称，用在提示语里 */
  contextTitle: string;
  /**
   * 商量这个知识点的领域归属：从新会话开始，提问框预置 question，回答时带上领域树；
   * 会话下方由“请 AI 给出归属”代替“加入认知地图”，点“采用”后归属生效并锁定。
   */
  domainTalk?: { pointId: string; question: string; onAdopted: () => void };
}

/**
 * 随时提问：按会话组织，可新建会话（之后不再带上之前的上下文），也可切回以前的会话。
 * 结合正在学的内容和选中的引用回答；可把会话里暴露的不了解的知识整理出来，逐个点选加入认知地图。
 */
export const AskPanel = forwardRef<AskPanelHandle, AskPanelProps>(function AskPanel({ scope, itemId, contextTitle, domainTalk }, ref) {
  const scopeKey = scope.sessionId ? `lesson:${scope.sessionId}:${itemId}` : `${domainTalk ? 'domain' : 'point'}:${scope.pointId}`;
  const history = useResource(() => api.askThreads(scope), [scopeKey]);
  const threads = history.data?.threads ?? [];
  const [drafts, save] = useWindowDraft<AskDrafts>(`ask:${scopeKey}`, { inputs: {} });
  const [error, setError] = useState('');
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const latest = domainTalk ? null : (threads[0]?.id ?? null);
  const currentId = drafts.selected === undefined ? latest : drafts.selected;
  const current = threads.find((t) => t.id === currentId) ?? null;
  const input = drafts.inputs[currentId ?? 'new'] ?? { question: currentId ? '' : domainTalk?.question ?? '', quote: null };
  const { question, quote } = input;

  function edit(next: typeof input) {
    save({ selected: currentId, inputs: { ...drafts.inputs, [currentId ?? 'new']: next } });
  }

  function selectThread(id: string | null) {
    save({ ...drafts, selected: id });
    setError('');
  }

  const request = useDraftRequest<Ask>(`ask:${scopeKey}`, row => {
    const inputs = { ...drafts.inputs };
    delete inputs[row.threadId];
    save({ selected: row.threadId, inputs });
    void history.reload();
  }, e => {
    setError(e.message);
    if (!current) void history.reload();
  });
  const busy = request.busy;

  const focusInput = () => {
    inputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    inputRef.current?.focus({ preventScroll: true });
  };
  useImperativeHandle(ref, () => ({
    focus: focusInput,
    quote(text: string) {
      if (busy) return;
      edit({ ...input, quote: text });
      focusInput();
    },
  }));

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [current?.asks.length, busy, currentId]);

  function send() {
    const text = question.trim();
    if (!text || busy) return;
    setError('');
    request.start(sendQuestion(text));
  }

  async function sendQuestion(text: string) {
    let threadId = currentId;
    if (!threadId) {
      // 会话已建好，即使 AI 随后失败，重试仍使用同一个会话。
      threadId = (await api.createAskThread(scope)).id;
      const inputs = { ...drafts.inputs, [threadId]: input };
      delete inputs.new;
      save({ selected: threadId, inputs });
    }
    return api.ask({
      threadId,
      question: text,
      itemId: itemId ?? undefined,
      pointId: scope.pointId,
      quote: quote ?? undefined,
      aboutDomain: domainTalk ? true : undefined,
    });
  }

  function newThread() {
    selectThread(null);
    focusInput();
  }

  const asks = current?.asks ?? [];
  return (
    <section className="panel ask-panel" aria-labelledby="ask-title">
      <header>
        <h2 id="ask-title">
          {domainTalk ? '商量归属' : '随时提问'}
          {current && <span className="meta">会话 {threads.length - threads.indexOf(current)}</span>}
        </h2>
        <div className="ask-tools">
          <HistoryButton threads={threads} currentId={currentId} disabled={busy} onPick={selectThread} />
          <button type="button" className="icon-btn" onClick={newThread} disabled={busy || currentId === null} title="新建会话" aria-label="新建会话">
            <Icon name="plus" />
          </button>
        </div>
      </header>
      {asks.length === 0 && !busy && (
        <p className="muted small" style={{ marginBottom: 10 }}>
          {currentId === null ? '新会话。' : ''}
          {domainTalk
            ? `说说你觉得「${contextTitle}」该放在哪，或问问 AI 为什么这样归。AI 会对照整棵领域树来答。`
            : `读不懂、想追问，直接问；也可以在内容里选中一段文字来问。会结合「${contextTitle}」来答。`}
        </p>
      )}
      {(asks.length > 0 || busy) && (
        <div className="ask-list" ref={listRef} aria-live="polite">
          {asks.map((a) => (
            <div key={a.id} className="ask-turn">
              {a.quote && <blockquote className="ask-quote">{a.quote}</blockquote>}
              <p className="ask-q">{a.question}</p>
              <div className="ask-a reading">
                <RichMarkdown>{a.answer}</RichMarkdown>
              </div>
            </div>
          ))}
          {busy && (
            <div className="ask-turn">
              {quote && <blockquote className="ask-quote">{quote}</blockquote>}
              <p className="ask-q">{question}</p>
              <p className="muted small">正在想…</p>
            </div>
          )}
        </div>
      )}
      {quote && !busy && (
        <div className="quote-chip">
          <span className="muted small">引用</span>
          <span className="quote-text">{quote}</span>
          <button type="button" className="btn small ghost" onClick={() => edit({ ...input, quote: null })} aria-label="去掉引用">
            去掉
          </button>
        </div>
      )}
      <textarea
        ref={inputRef}
        className="textarea"
        rows={2}
        maxLength={1000}
        value={question}
        disabled={busy}
        placeholder={quote ? '这段哪里不明白？' : domainTalk ? '比如：它和哪个领域更像一类？' : '比如：这里为什么要先收窄类型？'}
        aria-label="提问"
        onChange={(e) => edit({ ...input, question: e.target.value })}
        onKeyDown={(e) => {
          // Enter 发送，Shift + Enter 换行；输入法选词时的 Enter 不发送
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void send();
          }
        }}
      />
      <div className="actions-row" style={{ marginTop: 8 }}>
        <button type="button" className="btn small" onClick={send} disabled={!question.trim() || busy}>
          {busy ? '回答中…' : '发送'}
        </button>
        <span className="muted small">Enter 发送 · Shift + Enter 换行</span>
      </div>
      {error && <p className="error-text small" style={{ marginTop: 6 }}>{error}</p>}
      {history.error && <p className="error-text small">无法读取会话。<button type="button" className="card-link" onClick={history.reload}>重新加载</button></p>}
      {current && asks.length > 0 && !domainTalk && <AddToMap key={current.id} threadId={current.id} />}
      {/* 会话继续后建议可能变了：以问答条数为 key，重新请 AI 给出 */}
      {current && asks.length > 0 && domainTalk && (
        <DomainAdviceBox key={`${current.id}-${asks.length}`} threadId={current.id} pointId={domainTalk.pointId} onAdopted={domainTalk.onAdopted} />
      )}
    </section>
  );
});

/** 右上角的历史会话：点开列出这里的全部会话（最新的在前），点一条切换过去 */
function HistoryButton(props: { threads: AskThread[]; currentId: string | null; disabled: boolean; onPick: (id: string) => void }) {
  const { threads, currentId, disabled, onPick } = props;
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);

  // 点到列表外面或按 Esc 时收起
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!boxRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="history" ref={boxRef}>
      <button
        type="button"
        className="icon-btn"
        onClick={() => setOpen(!open)}
        disabled={disabled || threads.length === 0}
        aria-expanded={open}
        aria-haspopup="true"
        title={threads.length === 0 ? '还没有历史会话' : '历史会话'}
        aria-label="历史会话"
      >
        <Icon name="history" />
      </button>
      {open && (
        <div className="history-pop" role="menu" aria-label="历史会话">
          {threads.map((t, i) => (
            <button
              key={t.id}
              type="button"
              role="menuitem"
              className={`history-item ${t.id === currentId ? 'current' : ''}`}
              onClick={() => {
                onPick(t.id);
                setOpen(false);
              }}
            >
              <span className="history-title">{t.asks[0]?.question ?? '（还没有提问）'}</span>
              <span className="muted small num">
                会话 {threads.length - i} · {t.asks.length} 问 · {formatTime(t.createdAt)}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** 按商量的结果请 AI 给出归属路径，用户点“采用”后生效 */
function DomainAdviceBox({ threadId, pointId, onAdopted }: { threadId: string; pointId: string; onAdopted: () => void }) {
  const [advice, setAdvice] = useState<DomainAdvice | null>(null);
  const [state, setState] = useState<'idle' | 'advising' | 'adopting'>('idle');
  const [error, setError] = useState('');

  async function advise() {
    setState('advising');
    setError('');
    try {
      setAdvice(await api.domainAdvice(pointId, threadId));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setState('idle');
    }
  }

  async function adopt() {
    if (!advice) return;
    setState('adopting');
    setError('');
    try {
      await api.adoptDomainAdvice(pointId, advice);
      onAdopted();
    } catch (e) {
      setError((e as Error).message);
      setState('idle');
    }
  }

  return (
    <div className="add-to-map">
      {!advice && (
        <button type="button" className="btn small" onClick={advise} disabled={state !== 'idle'}>
          {state === 'advising' ? 'AI 正在给出归属…' : '按商量的结果给出归属'}
        </button>
      )}
      {advice && (
        <div className="domain-advice">
          <span className="muted small">AI 建议放在</span>
          <p className="domain-advice-path">{advice.path.join(' / ')}</p>
          {advice.create.length > 0 && (
            <p className="muted small">会新建领域：{advice.create.map((d) => d.name).join(' / ')}。之后可以在认知星图的领域详情里改选候选名。</p>
          )}
          <div className="actions-row" style={{ marginTop: 8 }}>
            <button type="button" className="btn small primary" onClick={adopt} disabled={state !== 'idle'}>
              {state === 'adopting' ? '采用中…' : '采用'}
            </button>
            <button type="button" className="btn small ghost" onClick={advise} disabled={state !== 'idle'}>
              {state === 'advising' ? '重新给出中…' : '重新给出'}
            </button>
          </div>
        </div>
      )}
      {error && <p className="error-text small">{error}</p>}
    </div>
  );
}

/** 把会话里暴露的不了解的知识整理成一张列表，逐个点选加入认知地图 */
function AddToMap({ threadId }: { threadId: string }) {
  const [data, setData] = useState<AskSuggestions | null>(null);
  const [added, setAdded] = useState<Set<number>>(new Set());
  const [saving, setSaving] = useState<Set<number>>(new Set());
  const [hint, setHint] = useWindowDraft(`ask-hint:${threadId}`, '');
  const [hintOpen, setHintOpen] = useState(!!hint);
  const [error, setError] = useState('');

  const request = useDraftRequest<AskSuggestions>(`suggest:${threadId}`, result => {
    setData(result);
    setAdded(new Set());
  }, e => setError(e.message));

  function suggest() {
    if (request.busy) return;
    setError('');
    request.start(api.suggestKnowledge(threadId, hint.trim() || undefined));
  }

  async function add(indexes: number[]) {
    if (!data) return;
    const todo = indexes.filter((i) => !added.has(i) && !saving.has(i));
    if (todo.length === 0) return;
    setSaving((prev) => new Set([...prev, ...todo]));
    setError('');
    try {
      await api.acceptKnowledge(data.anchor.id, todo.map((i) => data.suggestions[i]!));
      setAdded((prev) => new Set([...prev, ...todo]));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving((prev) => new Set([...prev].filter((i) => !todo.includes(i))));
    }
  }

  const remaining = data ? data.suggestions.map((_, i) => i).filter((i) => !added.has(i)) : [];
  // 整理按钮 + 附加说明：第一次在上方，整理出结果后移到列表下方，用来换个说明重新整理
  const bar = (
    <>
      <div className="suggest-bar">
        <button type="button" className="btn small" onClick={suggest} disabled={request.busy}>
          {request.busy ? '整理中…' : data ? '重新整理' : '把不懂的整理出来，加入认知地图'}
        </button>
        <button
          type="button"
          className={`icon-btn ${hint.trim() ? 'has-hint' : ''}`}
          onClick={() => setHintOpen(!hintOpen)}
          aria-pressed={hintOpen}
          title="附加说明：引导整理的侧重"
          aria-label="附加说明，引导整理的侧重"
          disabled={request.busy}
        >
          <Icon name="attach" />
        </button>
      </div>
      {hintOpen && (
        <input
          className="input hint-input"
          value={hint}
          maxLength={100}
          autoFocus
          disabled={request.busy}
          placeholder="想侧重整理哪方面？例如：只要和错误处理相关的"
          aria-label="附加说明"
          onChange={(e) => setHint(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void suggest();
            }
          }}
        />
      )}
    </>
  );

  return (
    <div className="add-to-map">
      {!data && bar}
      {request.busy && <p className="muted small" style={{ marginTop: 8 }}>正在从这个会话的提问里整理不了解的知识{hint.trim() ? `，侧重：${hint.trim()}` : ''}…</p>}
      {data && !request.busy && (
        <>
          {data.suggestions.length === 0 ? (
            <p className="muted small">从这些提问里没有看出需要单独再学的知识。可以附加一句说明，换个侧重重新整理。</p>
          ) : (
            <>
              <div className="suggest-head">
                <span className="small" style={{ fontWeight: 500 }}>
                  点选要加入「{data.anchor.topicTitle}」的知识点
                </span>
                {remaining.length > 1 && (
                  <button type="button" className="btn small ghost" onClick={() => add(remaining)}>
                    全部加入
                  </button>
                )}
              </div>
              <ul className="suggest-list">
                {data.suggestions.map((s, i) => (
                  <li key={i}>
                    <button type="button" className={`suggest-item ${added.has(i) ? 'added' : ''}`} onClick={() => add([i])} disabled={added.has(i) || saving.has(i)} aria-pressed={added.has(i)}>
                      <span className="suggest-main">
                        <span className="suggest-title">
                          {s.title} <span className="pill">{s.kind === 'prerequisite' ? `「${data.anchor.title}」的前置` : '延伸'}</span>
                        </span>
                        <span className="muted small">{s.summary}</span>
                        <span className="faint small">{s.reason}</span>
                      </span>
                      <span className="suggest-action">{added.has(i) ? '已加入' : saving.has(i) ? '加入中…' : '加入'}</span>
                    </button>
                  </li>
                ))}
              </ul>
              {added.size > 0 && (
                <p className="small" style={{ marginTop: 8 }}>
                  已加入 {added.size} 个，之后的微课堂会按顺序安排学习。{' '}
                  <a className="card-link" href={routeHash({ name: 'map' })}>
                    看认知地图
                  </a>
                </p>
              )}
            </>
          )}
        </>
      )}
      {data && <div style={{ marginTop: 12 }}>{bar}</div>}
      {error && <p className="error-text small">{error}</p>}
    </div>
  );
}
