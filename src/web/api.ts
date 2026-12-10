import type { AiSettingsPatch } from '../ai-settings';
import type { Stage } from '../domain/memory';
import type { DomainAdvice, DomainAssignment } from '../server/domains';
import type { Services } from '../server/services';
import type { Answer } from '../server/views';
import type { TopicInput } from '../shared/topic-planning';
import type { TopicCheatsheet, TopicCheatsheetSummary } from '../shared/cheatsheets';
import type { TopicPackage, TopicPackagePreview } from '../shared/topic-package';
import type { LogLevel, LogPreview, LoggingSettings } from '../shared/logging';

/** 经 JSON 传输后的形状：Date 变成 ISO 字符串，其余结构不变 */
export type Jsonify<T> = T extends Date ? string : T extends object ? { [K in keyof T]: Jsonify<T[K]> } : T;

// 接口返回类型直接取自服务端实现，前后端只维护一份
type Learning = Services['learning'];
type Knowledge = Services['knowledge'];
type Domains = Services['domains'];
type PlacementService = Services['placement'];
type Preferences = Services['preferences'];
type Asking = Services['asking'];
type TopicPlanning = Services['topicPlanning'];

export type Topic = Jsonify<ReturnType<Learning['listTopics']>[number]>;
export type TopicDraft = Jsonify<ReturnType<TopicPlanning['get']>>;
export type TopicDraftSummary = Jsonify<ReturnType<TopicPlanning['list']>[number]>;
export type Preview = Jsonify<ReturnType<Learning['previewNext']>>;
export type NextSession = Jsonify<Awaited<ReturnType<Learning['nextSession']>>>;
export type Session = NonNullable<NextSession['session']>;
export type SessionItem = Session['items'][number];
export type ItemPurpose = SessionItem['purpose'];
export type AttemptResult = Jsonify<Awaited<ReturnType<Learning['submitAttempt']>>>;
export type AppealResult = Jsonify<Awaited<ReturnType<Learning['appealAttempt']>>>;
export type FinishResult = Jsonify<ReturnType<Learning['finishSession']>>;
export type CognitiveMap = Jsonify<ReturnType<Knowledge['cognitiveMap']>>;
export type MapTopic = CognitiveMap['topics'][number];
export type MapPoint = CognitiveMap['points'][number];
export type MapDomain = CognitiveMap['domains'][number];
export type { DomainAdvice };
export type PointDetail = Jsonify<ReturnType<Knowledge['pointDetail']>>;
export type LearningRecord = PointDetail['records'][number];
export type ReviewDay = Jsonify<ReturnType<Knowledge['reviewDays']>[number]>;
export type DayReview = Jsonify<ReturnType<Knowledge['dayReview']>>;
export type HistorySession = DayReview['sessions'][number];
export type HistoryItem = HistorySession['items'][number];
export type CheatsheetSummary = TopicCheatsheetSummary;
export type Cheatsheet = TopicCheatsheet;
export type { TopicPackage, TopicPackagePreview };
export type PlacementState = Jsonify<ReturnType<PlacementService['status']>>;
export type SettingsView = Jsonify<ReturnType<Preferences['getSettings']>>;
export type UserSettings = SettingsView['settings'];
export interface SettingsSaveOptions {
  applyToCurrentSession?: boolean;
}
export type Today = Jsonify<ReturnType<Preferences['today']>>;
export type AiSettingsView = Jsonify<ReturnType<Preferences['getAiSettings']>>;
export type AiTestResult = Awaited<ReturnType<Preferences['testAi']>>;
export type AiModelList = Awaited<ReturnType<Preferences['listAiModels']>>;
export type { AiSettingsPatch };
export type AskThread = Jsonify<ReturnType<Asking['listThreads']>[number]>;
export type Ask = AskThread['asks'][number];
export type AskSuggestions = Jsonify<Awaited<ReturnType<Asking['suggest']>>>;
export type KnowledgeSuggestion = AskSuggestions['suggestions'][number];
export type { Answer, Stage };

/** 浏览器所在时区："今天""哪一天"都按它划分 */
export const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

/** 当前设备：窄屏或触屏视为手机，只出适合手机的形式 */
export function currentDevice(): 'desktop' | 'mobile' {
  try {
    return window.matchMedia('(max-width: 640px), (pointer: coarse)').matches ? 'mobile' : 'desktop';
  } catch {
    return 'desktop';
  }
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

async function request<T>(method: Method, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? `请求失败（${res.status}）`);
  return data as T;
}

const query = (params: Record<string, string | undefined>) =>
  new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => e[1] !== undefined)).toString();

export const api = {
  listTopics: () => request<{ topics: Topic[] }>('GET', '/api/topics'),
  topicDrafts: () => request<{ drafts: TopicDraftSummary[] }>('GET', '/api/topic-drafts'),
  createTopicDraft: (input: TopicInput) => request<TopicDraft>('POST', '/api/topic-drafts', { idea: input.content, images: input.images, documents: input.documents }),
  topicDraft: (id: string) => request<TopicDraft>('GET', `/api/topic-drafts/${id}`),
  addTopicMessage: (id: string, input: TopicInput, revision: number) =>
    request<TopicDraft>('POST', `/api/topic-drafts/${id}/messages`, { message: input.content, images: input.images, documents: input.documents, revision }),
  replyTopicDraft: (id: string, revision: number) => request<TopicDraft>('POST', `/api/topic-drafts/${id}/reply`, { revision }),
  confirmTopicDraft: (id: string, revision: number) => request<{ topicId: string }>('POST', `/api/topic-drafts/${id}/confirm`, { revision }),
  updateTopic: (topicId: string, patch: Parameters<Learning['updateTopic']>[1]) =>
    request<Topic>('PATCH', `/api/topics/${topicId}`, patch),
  deleteTopic: (topicId: string) => request<{ ok: boolean }>('DELETE', `/api/topics/${topicId}`),

  placement: (topicId: string) => request<PlacementState>('GET', `/api/topics/${topicId}/placement`),
  beginPlacement: (topicId: string, background: string) =>
    request<PlacementState>('POST', `/api/topics/${topicId}/placement`, { background }),
  answerPlacement: (topicId: string, pointId: string, choice: number) =>
    request<PlacementState>('POST', `/api/topics/${topicId}/placement/answer`, { pointId, choice }),
  skipPlacement: (topicId: string) => request<PlacementState>('POST', `/api/topics/${topicId}/placement/skip`),

  preview: () => request<Preview>('GET', `/api/sessions/preview?${query({ device: currentDevice(), timeZone })}`),
  /** 开始下一节；fresh 为构建新一节（提前结束未完成的一节，没备好内容时当场生成） */
  nextSession: (options: { guidance?: string; fresh?: boolean } = {}) =>
    request<NextSession>('POST', '/api/sessions/next', { ...options, device: currentDevice(), timeZone }),
  regenerateItem: (sessionId: string, itemId: string) =>
    request<{ item: SessionItem }>('POST', `/api/sessions/${sessionId}/items/${itemId}/regenerate`),
  submitAttempt: (body: { sessionId: string; itemId: string; answer: Answer; durationMs: number }) =>
    request<AttemptResult>('POST', '/api/attempts', body),
  rate: (attemptId: string, selfRating: 'hard' | 'good' | 'easy') =>
    request<{ ok: boolean }>('POST', `/api/attempts/${attemptId}/rating`, { selfRating }),
  appeal: (attemptId: string, reason: string) => request<AppealResult>('POST', `/api/attempts/${attemptId}/appeal`, { reason }),
  finish: (sessionId: string) => request<FinishResult>('POST', `/api/sessions/${sessionId}/finish`),
  answerRevisit: (resumeTopicIds: string[]) => request<{ ok: boolean }>('POST', '/api/revisit', { resumeTopicIds }),

  askThreads: (scope: { sessionId?: string; pointId?: string }) =>
    request<{ threads: AskThread[] }>('GET', `/api/ask-threads?${query(scope)}`),
  createAskThread: (scope: { sessionId?: string; pointId?: string }) => request<AskThread>('POST', '/api/ask-threads', scope),
  ask: (input: { threadId: string; question: string; itemId?: string; pointId?: string; quote?: string; aboutDomain?: boolean }) => request<Ask>('POST', '/api/asks', input),
  suggestKnowledge: (threadId: string, hint?: string) => request<AskSuggestions>('POST', `/api/ask-threads/${threadId}/suggest`, { hint }),
  acceptKnowledge: (anchorPointId: string, points: KnowledgeSuggestion[]) =>
    request<{ added: number; skipped: number; topicId: string }>('POST', '/api/asks/accept', { anchorPointId, points }),

  map: () => request<CognitiveMap>('GET', '/api/map'),
  point: (pointId: string) => request<PointDetail>('GET', `/api/points/${pointId}`),
  deletePoint: (pointId: string) => request<{ ok: boolean }>('DELETE', `/api/points/${pointId}`),
  setLearningExcluded: (pointId: string, excluded: boolean) =>
    request<{ id: string; excluded: boolean }>('PATCH', `/api/points/${pointId}/learning`, { excluded }),
  reviewDays: (topicId?: string) => request<{ days: ReviewDay[] }>('GET', `/api/review-days?${query({ timeZone, topicId })}`),
  dayReview: (day: string, topicId?: string) =>
    request<DayReview>('GET', `/api/review-days/${day}?${query({ timeZone, topicId })}`),
  deleteHistoryItem: (sessionId: string, itemId: string, deleteKnowledgePoint: boolean) =>
    request<{ ok: boolean }>('DELETE', `/api/history/sessions/${encodeURIComponent(sessionId)}/items/${encodeURIComponent(itemId)}`, { deleteKnowledgePoint }),
  relearn: (knowledgePointIds: string[]) => request<{ relearned: string[] }>('POST', '/api/relearn', { knowledgePointIds }),
  addExistingKnowledge: (text: string) => request<{ id: string; text: string }>('POST', '/api/existing-knowledge', { text }),
  removeExistingKnowledge: (id: string) => request<{ ok: boolean }>('DELETE', `/api/existing-knowledge/${id}`),
  createDomain: (name: string, parentId: string | null) => request<Jsonify<ReturnType<Domains['create']>>>('POST', '/api/domains', { name, parentId }),
  renameDomain: (id: string, name: string) => request<MapDomain>('PATCH', `/api/domains/${id}`, { name }),
  deleteDomain: (id: string) => request<{ ok: boolean }>('DELETE', `/api/domains/${id}`),
  assignDomains: (assignments: DomainAssignment[]) => request<{ assigned: number }>('POST', '/api/domain-assignments', { assignments }),
  retryClassification: () => request<{ pending: number }>('POST', '/api/domains/classify'),
  domainReview: (sessionId: string) => request<{ pointIds: string[] }>('GET', `/api/sessions/${sessionId}/domain-review`),
  domainAdvice: (pointId: string, threadId: string) => request<DomainAdvice>('POST', '/api/domain-advice', { pointId, threadId }),
  adoptDomainAdvice: (pointId: string, advice: Pick<DomainAdvice, 'domainId' | 'create'>) =>
    request<{ domainId: string }>('POST', '/api/domain-advice/adopt', { pointId, domainId: advice.domainId, create: advice.create }),

  illustration: (id: string) => request<{ status: 'pending' | 'ready' | 'failed' }>('GET', `/api/illustrations/${encodeURIComponent(id)}`),
  retryIllustration: (id: string) => request<Jsonify<ReturnType<Services['illustrations']['retry']>>>(
    'POST', `/api/illustrations/${encodeURIComponent(id)}/retry`,
  ),
  illustrationImageUrl: (id: string) => `/api/illustrations/${encodeURIComponent(id)}/image`,

  cheatsheets: () => request<{ cheatsheets: CheatsheetSummary[] }>('GET', '/api/cheatsheets'),
  cheatsheet: (topicId: string) => request<Cheatsheet>('GET', `/api/cheatsheets/${encodeURIComponent(topicId)}`),
  refreshCheatsheet: (topicId: string) =>
    request<Cheatsheet>('POST', `/api/cheatsheets/${encodeURIComponent(topicId)}/refresh`),
  previewTopicExport: (topicIds: string[]) =>
    request<TopicPackagePreview>('POST', '/api/topic-packages/export/preview', { topicIds }),
  exportTopicPackage: (topicIds: string[]) =>
    request<{ filename: string; package: TopicPackage }>('POST', '/api/topic-packages/export', { topicIds }),
  previewTopicImport: (packageContent: unknown) =>
    request<TopicPackagePreview>('POST', '/api/topic-packages/import/preview', { package: packageContent }),
  importTopicPackage: (packageContent: unknown, topicNames: Record<string, string>) =>
    request<{ topics: { id: string; title: string }[] }>('POST', '/api/topic-packages/import', { package: packageContent, topicNames }),

  onboarding: () => request<ReturnType<Preferences['getOnboarding']>>('GET', '/api/onboarding'),
  dismissOnboarding: () => request<ReturnType<Preferences['dismissOnboarding']>>('POST', '/api/onboarding/dismiss'),
  settings: () => request<SettingsView>('GET', '/api/settings'),
  loggingSettings: () => request<LoggingSettings>('GET', '/api/settings/logging'),
  saveLoggingSettings: (patch: Partial<LoggingSettings>) => request<LoggingSettings>('PUT', '/api/settings/logging', patch),
  logs: (level?: LogLevel) => request<LogPreview>('GET', `/api/logs?${query({ level })}`),
  clearLogs: () => request<{ deleted: number }>('DELETE', '/api/logs'),
  saveSettings: (patch: Partial<UserSettings>, options: SettingsSaveOptions = {}) => request<UserSettings>('PUT', '/api/settings', { ...patch, ...options }),
  aiSettings: () => request<AiSettingsView>('GET', '/api/settings/ai'),
  saveAiSettings: (patch: AiSettingsPatch) => request<AiSettingsView>('PUT', '/api/settings/ai', patch),
  aiModels: (target: 'text' | 'image', patch: AiSettingsPatch, signal?: AbortSignal) => request<AiModelList>('POST', '/api/settings/ai/models', { target, patch }, signal),
  testAi: (target: 'text' | 'image', patch: AiSettingsPatch) => request<AiTestResult>('POST', '/api/settings/ai/test', { target, patch }),
  today: () => request<Today>('GET', `/api/today?${query({ timeZone })}`),
};

/** 把文字内容存成本地文件（导出、速查表下载） */
export function downloadText(filename: string, text: string, mediaType = 'text/markdown;charset=utf-8'): void {
  downloadBlob(filename, new Blob([text], { type: mediaType }));
}

/** 下载文本或压缩备份；让浏览器接手后再释放文件地址。 */
export function downloadBlob(filename: string, data: Blob): void {
  const url = URL.createObjectURL(data);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  // 让浏览器先接手下载，再释放文件地址。
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
