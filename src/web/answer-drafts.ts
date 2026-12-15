import type { SessionItem } from './api';
import type { Draft } from './components/Questions';

export type AnswerResult = NonNullable<SessionItem['attempt']>;

interface AnswerDraft {
  draft: Draft;
  prediction: number | null;
  pending?: Promise<AnswerResult>;
}

export type LessonDrafts = Map<string, AnswerDraft>;

/** 当前窗口仅保留未结束课堂的作答。换课时分开存放，旧请求返回也不会改动新课堂。 */
export function createAnswerDrafts() {
  let current: { id: string; drafts: LessonDrafts } | null = null;
  return {
    resume(sessionId: string): LessonDrafts {
      if (current?.id !== sessionId) current = { id: sessionId, drafts: new Map() };
      return current.drafts;
    },
    clear() {
      current = null;
    },
  };
}
