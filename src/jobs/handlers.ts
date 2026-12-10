import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { AiOutputError, type Illustrator, type StructuredModel } from '../ai/gateway';
import { decomposePoint, generateGraph, preparePlacement } from '../ai/generators';
import { ILLUSTRATION_SIZE } from '../ai/illustration-style';
import { UNLEARNED } from '../domain/memory';
import { chooseProbePoints } from '../domain/placement';
import type { Settings } from '../settings';
import { describeLogError } from '../logging';
import type { LogWriter } from '../shared/logging';
import type { Db } from '../store/db';
import {
  addPoints,
  getTopic,
  isCurrentFirstLesson,
  loadExistingKnowledge,
  loadPoints,
  loadStates,
  markDecomposed,
  markGraphFailed,
  saveGraph,
  wasDecomposed,
} from '../store/repo';
import { existingKnowledge, illustrations, items, placements, topics } from '../store/schema';
import { classifyPending, requestClassification } from './classify-domains';
import { fillPool } from './fill-pool';
import { contextOf } from './generate-item';
import { enqueue } from './queue';
import type { JobHandlers } from './worker';
import { createCheatsheetHandler } from '../server/cheatsheets';

export interface HandlerDeps {
  log?: LogWriter;
  db: Db;
  model: StructuredModel;
  clock: () => Date;
  /** 每次读取最新设置 */
  settings: () => Settings;
  /** 按当前配置取画插画的模型；没有配置（或不传）时讲解只用代码画的图 */
  illustrator?: () => Illustrator | undefined;
}

export interface GenerateGraphPayload {
  topicId: string;
}

export interface FillPoolPayload {
  /** 触发补池的业务时间；未提供时使用任务执行时间。 */
  now?: string;
}

export interface TopicPayload {
  topicId: string;
}

export interface DecomposePayload {
  knowledgePointId: string;
}

export interface IllustrationPayload {
  illustrationId: string;
}

export function createHandlers(deps: HandlerDeps): JobHandlers {
  const { db, model, clock, illustrator, log } = deps;

  return {
    generate_graph: {
      async run(payload) {
        const { topicId } = payload as GenerateGraphPayload;
        const topic = getTopic(db, topicId);
        if (!topic) return;
        if (topic.graphStatus === 'ready') return;
        try {
          const graph = await generateGraph(model, topic.title, topic.learningBrief);
          if (!getTopic(db, topicId)) return;
          saveGraph(db, topicId, graph, clock());
          requestClassification(db, clock());
        } catch (error) {
          // 结构始终不合法时重试也没意义，直接判定失败；网络等错误交给队列重试
          if (error instanceof AiOutputError) {
            log?.({ level: 'error', source: 'jobs', message: `知识图谱生成失败 · ${describeLogError(error)}` }, clock());
            markGraphFailed(db, topicId);
            return;
          }
          throw error;
        }
        enqueue(db, 'fill_pool', {} satisfies FillPoolPayload, clock(), { dedupe: true });
      },
      onGiveUp(payload) {
        markGraphFailed(db, (payload as GenerateGraphPayload).topicId);
      },
    },

    fill_pool: {
      async run(payload) {
        const now = (payload as FillPoolPayload).now ? new Date((payload as FillPoolPayload).now!) : clock();
        const { retryable } = await fillPool({ db, model, settings: deps.settings, clock, illustrations: illustrator?.() !== undefined, log }, now);
        if (retryable !== undefined) throw retryable;
      },
    },

    prepare_placement: {
      async run(payload) {
        const { topicId } = payload as TopicPayload;
        const topic = getTopic(db, topicId);
        const placement = db.select().from(placements).where(eq(placements.topicId, topicId)).get();
        if (!topic || !placement || topic.placementStatus !== 'preparing') return;
        const points = loadPoints(db).filter((p) => p.topicId === topicId && !p.excluded);
        const probeIds = chooseProbePoints(points);
        try {
          const plan = await preparePlacement(model, {
            topicTitle: topic.title,
            background: placement.background,
            points: points.map((p) => ({ id: p.id, title: p.title, summary: p.summary })),
            probeIds,
          });
          if (getTopic(db, topicId)?.placementStatus !== 'preparing') return;
          const now = clock();
          const currentIds = new Set(loadPoints(db).filter((point) => point.topicId === topicId && !point.excluded).map((point) => point.id));
          db.transaction((tx) => {
            for (const text of plan.existingKnowledge) {
              tx.insert(existingKnowledge).values({ id: randomUUID(), topicId, text, createdAt: now }).run();
            }
            tx.update(placements)
              .set({ startIds: plan.likelyKnownIds.filter((id) => currentIds.has(id)), probes: plan.probes.filter((probe) => currentIds.has(probe.pointId)) })
              .where(eq(placements.topicId, topicId))
              .run();
            tx.update(topics).set({ placementStatus: 'testing' }).where(eq(topics.id, topicId)).run();
            if (plan.existingKnowledge.length > 0) requestClassification(tx, now);
          });
        } catch (error) {
          if (error instanceof AiOutputError) {
            log?.({ level: 'error', source: 'jobs', message: `摸底题目生成失败 · ${describeLogError(error)}` }, clock());
            failPlacement(topicId);
            return;
          }
          throw error;
        }
      },
      onGiveUp(payload) {
        failPlacement((payload as TopicPayload).topicId);
      },
    },

    decompose: {
      async run(payload) {
        const { knowledgePointId } = payload as DecomposePayload;
        if (wasDecomposed(db, knowledgePointId)) return;
        const points = loadPoints(db);
        const point = points.find((p) => p.id === knowledgePointId);
        if (!point || point.excluded) return;
        const byId = new Map(points.map((p) => [p.id, p]));
        const state = loadStates(db).get(knowledgePointId) ?? UNLEARNED;
        try {
          const result = await decomposePoint(model, {
            ...contextOf(point, byId, { state }),
            existingTitles: points.filter((p) => p.topicId === point.topicId).map((p) => p.title),
          });
          const currentPoint = loadPoints(db).find((p) => p.id === knowledgePointId);
          if (!currentPoint || currentPoint.excluded) return;
          addPoints(db, currentPoint, result.knowledgePoints.map((k) => ({ ...k, prerequisite: true })), 'decomposed', clock());
          requestClassification(db, clock());
        } catch (error) {
          // 结构始终不合法：放弃拆解，知识点照常按原方式教
          if (!(error instanceof AiOutputError)) throw error;
          log?.({ level: 'warn', source: 'jobs', message: `知识点拆解失败，将沿用原内容 · ${describeLogError(error)}` }, clock());
        }
        markDecomposed(db, knowledgePointId, clock());
        enqueue(db, 'fill_pool', {} satisfies FillPoolPayload, clock(), { dedupe: true });
      },
    },

    generate_cheatsheet: createCheatsheetHandler({ db, model, clock }),

    classify_domains: {
      async run() {
        await classifyPending({ db, model, clock, log });
      },
    },

    generate_illustration: {
      async run(payload) {
        const { illustrationId } = payload as IllustrationPayload;
        const row = db.select({ prompt: illustrations.prompt, status: illustrations.status, itemStatus: items.status, itemId: items.id })
          .from(illustrations).innerJoin(items, eq(items.id, illustrations.itemId)).where(eq(illustrations.id, illustrationId)).get();
        if (!row || row.status !== 'pending') return;
        if (row.itemStatus === 'void' && !isCurrentFirstLesson(db, row.itemId)) return;
        // 排队后画图模型的配置被去掉了：画不了，讲解里显示图的说明文字
        const drawer = illustrator?.();
        if (!drawer) {
          failIllustration(illustrationId);
          return;
        }
        const image = await drawer.draw({ prompt: row.prompt, size: ILLUSTRATION_SIZE });
        db.update(illustrations)
          .set({ status: 'ready', image: Buffer.from(image.data), mediaType: image.mediaType })
          .where(eq(illustrations.id, illustrationId))
          .run();
      },
      onGiveUp(payload) {
        failIllustration((payload as IllustrationPayload).illustrationId);
      },
    },
  };

  function failIllustration(illustrationId: string) {
    db.update(illustrations).set({ status: 'failed' }).where(eq(illustrations.id, illustrationId)).run();
  }

  /** 摸底准备失败：退回"待开始"，用户可以重试或跳过 */
  function failPlacement(topicId: string) {
    db.update(topics).set({ placementStatus: 'pending' }).where(eq(topics.id, topicId)).run();
  }

}
