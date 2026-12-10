import { eq } from 'drizzle-orm';
import { AiOutputError, type StructuredModel } from '../ai/gateway';
import { generateReview } from '../ai/generators';
import { isQuestionFormEnabled } from '../domain/forms';
import { UNLEARNED } from '../domain/memory';
import { planPool } from '../domain/plan-pool';
import type { Settings } from '../settings';
import { describeLogError } from '../logging';
import type { LogWriter } from '../shared/logging';
import type { ReviewIntensity } from '../domain/review';
import type { LessonContent } from '../shared/content';
import { sameContentGuidance } from '../shared/content-guidance';
import type { Db } from '../store/db';
import { insertItem, loadExistingKnowledge, loadPoints, loadPool, loadStates, replaceFirstLesson } from '../store/repo';
import { illustrations as illustrationTable, items, memoryStates, topics } from '../store/schema';
import { settleWithLimit } from './concurrency';
import { contextOf, generateItem, saveGeneratedItem } from './generate-item';

/** 提前为 48 小时内到期的复习备好内容 */
export const POOL_HORIZON_MS = 48 * 3600 * 1000;
/** 候选池常备约两节的量 */
const SESSIONS_AHEAD = 2;

export interface FillPoolDeps {
  log?: LogWriter;
  db: Db;
  model: StructuredModel;
  settings: () => Settings;
  clock: () => Date;
  /** 配置了图像模型时，讲解可以配插画 */
  illustrations: boolean;
}

/**
 * 按规划把候选池补满：后台任务和"构建新一节"共用。
 * 单项内容结构始终不合法时丢弃这一项；其他错误（如网络）返回给调用方决定是否重试，
 * 已生成的内容已入池，重试时只补缺少的部分。
 */
export async function fillPool({ db, model, settings, clock, illustrations, log }: FillPoolDeps, now: Date): Promise<{ generated: number; retryable: unknown }> {
  const generationSettings = settings();
  const settingsCurrent = (topicIntensity: ReviewIntensity | null | undefined, questionForm: string) => {
    const current = settings();
    return (topicIntensity ?? generationSettings.reviewIntensity) === (topicIntensity ?? current.reviewIntensity)
      && sameContentGuidance(generationSettings.contentGuidance, current.contentGuidance)
      && isQuestionFormEnabled(questionForm, current.formPrefs);
  };
  const points = loadPoints(db);
  const states = loadStates(db);
  const pool = loadPool(db);
  const needs = planPool({
    points,
    states,
    pool,
    now,
    horizonMs: POOL_HORIZON_MS,
    newCount: SESSIONS_AHEAD * generationSettings.maxNewPerSession,
    prefs: generationSettings.formPrefs,
    reviewIntensity: generationSettings.reviewIntensity,
  });
  const byId = new Map(points.map((p) => [p.id, p]));
  const known = loadExistingKnowledge(db).map((k) => k.text);
  const results = await settleWithLimit(
    needs.map((need) => async () => {
      const point = byId.get(need.knowledgePointId)!;
      const canLearn = () => {
        const state = db.select().from(memoryStates).where(eq(memoryStates.knowledgePointId, need.knowledgePointId)).get();
        const topic = db.select({ reviewIntensity: topics.reviewIntensity }).from(topics).where(eq(topics.id, point.topicId)).get();
        return state !== undefined && !state.excluded && topic !== undefined && topic.reviewIntensity === point.reviewIntensity;
      };
      if (!canLearn() || !settingsCurrent(point.reviewIntensity, need.questionForm)) return;
      const ctx = contextOf(byId.get(need.knowledgePointId)!, byId, { state: states.get(need.knowledgePointId) ?? UNLEARNED, existingKnowledge: known });

      // 导入首讲的题型被关闭时，只换配套小题，保留讲解、插画和原始内容记录。
      const imported = need.kind === 'lesson' && states.get(point.id)?.stage === 'unlearned'
        ? pool.find(item => item.knowledgePointId === point.id && item.kind === 'lesson' && item.imported
          && !isQuestionFormEnabled(item.questionForm, generationSettings.formPrefs))
        : undefined;
      if (imported) {
        const original = db.select().from(items).where(eq(items.id, imported.id)).get();
        if (!original || original.status !== 'pooled') return;
        const lesson = original.content as LessonContent;
        const result = await generateReview(model, {
          ...ctx, guidance: `请围绕这份已有讲解编写配套小题，检验是否理解，换一个示例或场景：\n${lesson.explanation}`,
        }, need.questionForm, { contentGuidance: generationSettings.contentGuidance });
        if (!canLearn() || !settingsCurrent(point.reviewIntensity, need.questionForm)) return;
        return db.transaction(tx => {
          const currentItem = tx.select().from(items).where(eq(items.id, original.id)).get();
          const currentState = tx.select().from(memoryStates).where(eq(memoryStates.knowledgePointId, point.id)).get();
          if (currentItem?.status !== 'pooled' || currentState?.stage !== 'unlearned') return;
          const id = insertItem(tx, {
            knowledgePointId: point.id, kind: 'lesson', form: original.form,
            questionForm: need.questionForm, content: { ...lesson, check: result.question },
            estSeconds: original.estSeconds, imported: true,
          }, clock());
          tx.update(illustrationTable).set({ itemId: id }).where(eq(illustrationTable.itemId, original.id)).run();
          replaceFirstLesson(tx, original.id, id);
          tx.update(items).set({ status: 'void' }).where(eq(items.id, original.id)).run();
          return true;
        });
      }

      const generated = await generateItem(model, ctx, need, { illustrations, contentGuidance: generationSettings.contentGuidance });
      if (!canLearn() || !settingsCurrent(point.reviewIntensity, need.questionForm)) return;
      saveGeneratedItem(db, generated, clock());
      return true;
    }),
    generationSettings.generationConcurrency,
  );
  let retryable: unknown;
  results.forEach((result, i) => {
    if (result.status === 'fulfilled') return;
    if (result.reason instanceof AiOutputError) {
      log?.({ level: 'warn', source: 'jobs', message: `一项${needs[i]!.kind === 'lesson' ? '讲解' : '复习'}内容生成失败，已跳过 · ${describeLogError(result.reason)}` }, clock());
    } else {
      retryable ??= result.reason;
    }
  });
  return { generated: results.filter((r) => r.status === 'fulfilled' && r.value).length, retryable };
}
