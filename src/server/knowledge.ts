import { randomUUID } from 'node:crypto';
import { type SQL, and, asc, desc, eq, gte, inArray, isNull, lt, max, notExists, or } from 'drizzle-orm';
import { chunksOf } from '../domain/chunks';
import { masteryOf } from '../domain/mastery';
import { cognitiveEdge } from '../domain/edge';
import { type Stage, UNLEARNED, hasLearned, isDue, needsDecomposition, relearn, retrievability, reviewCompleted, reviewDueAt } from '../domain/memory';
import type { Settings } from '../settings';
import type { CheatsheetScope } from '../jobs/handlers';
import { requestClassification } from '../jobs/classify-domains';
import { enqueue } from '../jobs/queue';
import type { Db, Executor } from '../store/db';
import { getTopic, loadExistingKnowledge, loadPoints, loadStates, saveState, wasDecomposed } from '../store/repo';
import { asks, askThreads, attempts, cheatsheets, domains, existingKnowledge, illustrations, items, jobs, knowledgePoints, memoryStates, placements, relations, sessionItems, sessions, topicDrafts, topics } from '../store/schema';
import { LearningError, dayFormatter, dayRange, formLabel, itemBody, toRecord } from './views';

export interface KnowledgeDeps {
  db: Db;
  settings: () => Settings;
}

const STAGE_LABEL: Record<Stage, string> = {
  unlearned: '未学',
  inferred: '推断掌握',
  understand: '理解',
  recall: '回忆',
  apply: '应用',
  retain: '保持',
};

/** 认知地图、作答留档、按天回看、重新学习、已有知识、速查表与导出 */
export function createKnowledge({ db, settings }: KnowledgeDeps) {
  /**
   * 认知地图：一张图覆盖所有学习主题。每个知识点带掌握阶段；认知边缘高亮（下一步可学）；
   * 未学且不在边缘的被迷雾覆盖；同一整体的部分全部进入保持阶段后合并为组块；联结带用户原话。
   */
  function cognitiveMap(now: Date) {
    const intensity = settings().reviewIntensity;
    const points = loadPoints(db);
    const states = loadStates(db);
    const stageOf = (id: string) => (states.get(id) ?? UNLEARNED).stage;
    const edgeIds = new Set(cognitiveEdge(points, states).map((p) => p.id));
    const excludedIds = new Set(points.filter((p) => p.excluded).map((p) => p.id));
    const compositions = db.select().from(relations).where(eq(relations.type, 'composition')).all();
    const known = loadExistingKnowledge(db);
    const allTopics = db.select().from(topics).orderBy(asc(topics.createdAt)).all();
    // 每个主题最近一次作答的时间：空间视图的主题卡片按它排序
    const lastStudied = new Map(
      db
        .select({ topicId: knowledgePoints.topicId, at: max(attempts.createdAt) })
        .from(attempts)
        .innerJoin(items, eq(attempts.itemId, items.id))
        .innerJoin(knowledgePoints, eq(items.knowledgePointId, knowledgePoints.id))
        .groupBy(knowledgePoints.topicId)
        .all()
        .map((r) => [r.topicId, r.at]),
    );

    return {
      generatedAt: now,
      topics: allTopics.map((t) => {
        const own = points.filter((p) => p.topicId === t.id);
        return {
          ...t,
          total: own.length,
          excluded: own.filter((p) => p.excluded).length,
          learned: own.filter((p) => hasLearned(stageOf(p.id))).length,
          edge: own.filter((p) => edgeIds.has(p.id)).length,
          due: own.filter((p) => !p.excluded && isDue(states.get(p.id) ?? UNLEARNED, now, t.reviewIntensity ?? intensity)).length,
          lastStudiedAt: lastStudied.get(t.id) ?? null,
        };
      }),
      points: points
        .sort((a, b) => a.position - b.position)
        .map((p) => {
          const state = states.get(p.id) ?? UNLEARNED;
          const effectiveIntensity = p.reviewIntensity ?? intensity;
          return {
            id: p.id,
            topicId: p.topicId,
            title: p.title,
            summary: p.summary,
            excluded: p.excluded,
            stage: state.stage,
            stageLabel: STAGE_LABEL[state.stage],
            onEdge: edgeIds.has(p.id),
            // 迷雾：能新学的主题里，前置还没学会的未学知识点。主题暂停或摸底未完成时，未学的只显示为未学
            fog: !p.excluded && state.stage === 'unlearned' && !edgeIds.has(p.id) && p.learnable !== false,
            mastery: masteryOf(state),
            decomposed: p.decomposed ?? false,
            origin: p.origin,
            nextReviewAt: p.excluded ? null : reviewDueAt(state, effectiveIntensity),
            reviewCompleted: !p.excluded && reviewCompleted(state, effectiveIntensity),
            // 空间视图用：此刻是否到期、此刻还记得的概率（没有复习卡片时为空）
            due: !p.excluded && isDue(state, now, effectiveIntensity),
            retrievability: state.card ? retrievability(state.card, now) : null,
            domainId: p.domainId,
            domainLocked: p.domainLocked,
            prerequisiteIds: p.prerequisiteIds,
            confusableIds: p.confusableIds,
            partOfIds: p.partOfIds,
          };
        }),
      chunks: chunksOf(new Map(points.map((p) => [p.id, stageOf(p.id)])), compositions)
        .filter((chunk) => !excludedIds.has(chunk.wholeId) && chunk.partIds.every((id) => !excludedIds.has(id))),
      existingKnowledge: known,
      // 领域树：按形成先后排列，空间视图据此稳定布局
      domains: db.select().from(domains).orderBy(asc(domains.createdAt), asc(domains.id)).all(),
    };
  }

  /** 一个知识点的详情：掌握阶段、全部作答留档（含申诉结果） */
  function pointDetail(pointId: string) {
    const point = loadPoints(db).find((p) => p.id === pointId);
    if (!point) throw new LearningError('知识点不存在', 404);
    const intensity = point.reviewIntensity ?? settings().reviewIntensity;
    const state = loadStates(db).get(pointId) ?? UNLEARNED;
    const records = loadRecords(eq(items.knowledgePointId, pointId)).map(toRecord);
    return {
      id: point.id,
      topicId: point.topicId,
      topicTitle: point.topicTitle,
      title: point.title,
      summary: point.summary,
      excluded: point.excluded,
      stage: state.stage,
      stageLabel: STAGE_LABEL[state.stage],
      reviewIntensity: intensity,
      nextReviewAt: point.excluded ? null : reviewDueAt(state, intensity),
      reviewCompleted: !point.excluded && reviewCompleted(state, intensity),
      canRelearn: !point.excluded && hasLearned(state.stage),
      records,
    };
  }

  /** 设置是否学习，只改变学习选择；恢复后沿用原来的阶段、复习参数和作答记录。 */
  function setLearningExcluded(pointId: string, excluded: boolean, now: Date) {
    const state = db.select().from(memoryStates).where(eq(memoryStates.knowledgePointId, pointId)).get();
    if (!state) throw new LearningError('知识点不存在', 404);
    if (state.excluded !== excluded) {
      db.transaction((tx) => {
        tx.update(memoryStates).set({ excluded }).where(eq(memoryStates.knowledgePointId, pointId)).run();
        if (!excluded && needsDecomposition(loadStates(tx).get(pointId)!) && !wasDecomposed(tx, pointId)) {
          enqueue(tx, 'decompose', { knowledgePointId: pointId }, now);
        }
        // 不学可能放行后续知识点，恢复也可能需要补课，两种变化都重新检查候选池
        enqueue(tx, 'fill_pool', { now: now.toISOString() }, now, { dedupe: true });
      });
    }
    return { id: pointId, excluded };
  }

  /** 删除知识点及其内容和记录，保留其他知识点及课程。 */
  function deletePoint(pointId: string, now: Date) {
    const point = db.select().from(knowledgePoints).where(eq(knowledgePoints.id, pointId)).get();
    if (!point) throw new LearningError('知识点不存在或已删除', 404);
    db.transaction((tx) => {
      deletePointContents(tx, [pointId]);

      const placement = tx.select().from(placements).where(eq(placements.topicId, point.topicId)).get();
      if (placement) {
        tx.update(placements).set({
          startIds: (placement.startIds as string[]).filter((id) => id !== pointId),
          probes: (placement.probes as { pointId: string }[]).filter((probe) => probe.pointId !== pointId),
          answers: (placement.answers as { pointId: string }[]).filter((answer) => answer.pointId !== pointId),
        }).where(eq(placements.topicId, point.topicId)).run();
      }
      // 删除前置知识点后，后续知识点可能已经可以开始学习。
      enqueue(tx, 'fill_pool', { now: now.toISOString() }, now, { dedupe: true });
    });
    return { ok: true };
  }

  /** 删除整个主题；混合课程只移除该主题的内容，共用的领域分类继续保留。 */
  function deleteTopic(topicId: string, now: Date) {
    if (!getTopic(db, topicId)) throw new LearningError('学习主题不存在或已删除', 404);
    db.transaction((tx) => {
      const pointIds = tx.select({ id: knowledgePoints.id }).from(knowledgePoints)
        .where(eq(knowledgePoints.topicId, topicId)).all().map(point => point.id);
      const pointIdSet = new Set(pointIds);
      const pointItems = tx.select({ id: items.id }).from(items).where(inArray(items.knowledgePointId, pointIds));
      const affectedSessionIds = tx.select({ id: sessions.id }).from(sessions).where(or(
        eq(sessions.newTopicId, topicId),
        inArray(sessions.id, tx.select({ id: sessionItems.sessionId }).from(sessionItems).where(inArray(sessionItems.itemId, pointItems))),
      )).all().map(session => session.id);
      const illustrationIds = new Set(tx.select({ id: illustrations.id }).from(illustrations)
        .where(inArray(illustrations.itemId, pointItems)).all().map(image => image.id));
      // 速查表是整篇生成的，无法可靠拆分其中某个主题的段落。
      const sheetIds = tx.select({ id: cheatsheets.id, scope: cheatsheets.scope }).from(cheatsheets).all()
        .filter(sheet => (sheet.scope as CheatsheetScope).topicIds.includes(topicId)).map(sheet => sheet.id);
      const sheetIdSet = new Set(sheetIds);
      const jobIds = tx.select().from(jobs).all().filter(job => {
        const payload = job.payload as { topicId?: string; knowledgePointId?: string; illustrationId?: string; cheatsheetId?: string };
        switch (job.type) {
          case 'generate_graph':
          case 'prepare_placement': return payload.topicId === topicId;
          case 'decompose': return pointIdSet.has(payload.knowledgePointId ?? '');
          case 'generate_illustration': return illustrationIds.has(payload.illustrationId ?? '');
          case 'generate_cheatsheet': return sheetIdSet.has(payload.cheatsheetId ?? '');
          default: return false;
        }
      }).map(job => job.id);
      tx.delete(jobs).where(inArray(jobs.id, jobIds)).run();
      deletePointContents(tx, pointIds);

      const emptySessionIds = tx.select({ id: sessions.id }).from(sessions).where(and(
        inArray(sessions.id, affectedSessionIds),
        notExists(tx.select().from(sessionItems).where(eq(sessionItems.sessionId, sessions.id))),
      )).all().map(session => session.id);
      const emptyThreads = tx.select({ id: askThreads.id }).from(askThreads).where(inArray(askThreads.sessionId, emptySessionIds));
      tx.delete(asks).where(or(inArray(asks.sessionId, emptySessionIds), inArray(asks.threadId, emptyThreads))).run();
      tx.delete(askThreads).where(inArray(askThreads.sessionId, emptySessionIds)).run();
      tx.delete(attempts).where(inArray(attempts.sessionId, emptySessionIds)).run();
      tx.delete(sessions).where(inArray(sessions.id, emptySessionIds)).run();
      tx.update(sessions).set({ newTopicId: null }).where(eq(sessions.newTopicId, topicId)).run();
      tx.delete(placements).where(eq(placements.topicId, topicId)).run();
      tx.delete(existingKnowledge).where(eq(existingKnowledge.topicId, topicId)).run();
      tx.delete(topicDrafts).where(eq(topicDrafts.topicId, topicId)).run();
      tx.delete(cheatsheets).where(inArray(cheatsheets.id, sheetIds)).run();
      tx.delete(topics).where(eq(topics.id, topicId)).run();
      enqueue(tx, 'fill_pool', { now: now.toISOString() }, now, { dedupe: true });
    });
    return { ok: true };
  }

  /**
   * 课程开始或发生作答的日期都能回看，按用户时区划分，最近的在前。
   * 每节课程按当天完整内容统计，包含尚未作答的部分。
   */
  function reviewDays(input: { timeZone: string; topicId?: string }) {
    if (input.topicId && !getTopic(db, input.topicId)) throw new LearningError('学习主题不存在', 404);
    const dayOf = dayFormatter(input.timeZone);
    const courses = new Map<string, { days: Set<string>; pointIds: Set<string> }>();
    for (const row of sessionDates(input.topicId)) {
      let course = courses.get(row.sessionId);
      if (!course) {
        course = { days: new Set([dayOf(row.startedAt)]), pointIds: new Set() };
        courses.set(row.sessionId, course);
      }
      if (row.answeredAt) course.days.add(dayOf(row.answeredAt));
      if (row.knowledgePointId) course.pointIds.add(row.knowledgePointId);
    }
    const byDay = new Map<string, { sessionCount: number; pointIds: Set<string> }>();
    for (const course of courses.values()) {
      for (const day of course.days) {
        let summary = byDay.get(day);
        if (!summary) {
          summary = { sessionCount: 0, pointIds: new Set() };
          byDay.set(day, summary);
        }
        summary.sessionCount++;
        for (const pointId of course.pointIds) summary.pointIds.add(pointId);
      }
    }
    return [...byDay]
      .map(([day, summary]) => ({ day, sessionCount: summary.sessionCount, pointCount: summary.pointIds.size }))
      .sort((a, b) => b.day.localeCompare(a.day));
  }

  /** 当天的作答留档与完整课程分别返回；未作答内容保留题目，但不提前公开答案。 */
  function dayReview(input: { day: string; timeZone: string; topicId?: string }) {
    const topic = input.topicId ? getTopic(db, input.topicId) : null;
    if (input.topicId && !topic) throw new LearningError('学习主题不存在', 404);
    const dayOf = dayFormatter(input.timeZone);
    // 先按 UTC 前后各放宽 14 小时（覆盖所有时区）粗筛，再按用户时区精确判断是不是这一天
    const { from, to } = dayRange(input.day);
    const range = and(gte(attempts.createdAt, from), lt(attempts.createdAt, to));
    const visible = notExists(db.select({ itemId: sessionItems.itemId }).from(sessionItems).where(and(
      eq(sessionItems.sessionId, attempts.sessionId), eq(sessionItems.itemId, attempts.itemId), eq(sessionItems.hiddenFromHistory, true),
    )));
    const rows = loadRecords(and(range, visible, input.topicId ? eq(knowledgePoints.topicId, input.topicId) : undefined)).filter(
      (row) => dayOf(row.attempt.createdAt) === input.day,
    );
    const states = loadStates(db);
    const sessionIds = [...new Set(sessionDates(input.topicId, { from, to })
      .filter(row => dayOf(row.startedAt) === input.day || (row.answeredAt && dayOf(row.answeredAt) === input.day))
      .map(row => row.sessionId))];
    const courseRows = sessionIds.length === 0 ? [] : db.select().from(sessions)
      .where(inArray(sessions.id, sessionIds)).orderBy(asc(sessions.startedAt), asc(sessions.id)).all();
    const contentRows = sessionIds.length === 0 ? [] : db
      .select({ sessionId: sessionItems.sessionId, purpose: sessionItems.purpose, item: items, point: knowledgePoints, topicTitle: topics.title, attempt: attempts })
      .from(sessionItems)
      .innerJoin(items, eq(sessionItems.itemId, items.id))
      .innerJoin(knowledgePoints, eq(items.knowledgePointId, knowledgePoints.id))
      .innerJoin(topics, eq(knowledgePoints.topicId, topics.id))
      .leftJoin(attempts, and(eq(attempts.sessionId, sessionItems.sessionId), eq(attempts.itemId, sessionItems.itemId)))
      .where(and(inArray(sessionItems.sessionId, sessionIds), eq(sessionItems.hiddenFromHistory, false), input.topicId ? eq(knowledgePoints.topicId, input.topicId) : undefined))
      .orderBy(asc(sessionItems.position)).all();
    const contents = new Map<string, typeof contentRows>();
    for (const row of contentRows) {
      const list = contents.get(row.sessionId) ?? [];
      list.push(row);
      contents.set(row.sessionId, list);
    }
    return {
      day: input.day,
      topic: topic ?? null,
      sessions: courseRows.map(session => ({
        id: session.id,
        startedAt: session.startedAt,
        finishedAt: session.finishedAt,
        items: (contents.get(session.id) ?? []).map(row => ({
          id: row.item.id,
          purpose: row.purpose,
          formLabel: formLabel(row.item.form),
          topicTitle: row.topicTitle,
          point: { id: row.point.id, title: row.point.title, stage: (states.get(row.point.id) ?? UNLEARNED).stage },
          ...itemBody(row.item),
          record: row.attempt ? toRecord({ item: row.item, attempt: row.attempt }) : null,
        })),
      })),
      entries: rows.map((row) => ({
        topicTitle: row.topicTitle,
        point: { id: row.point.id, title: row.point.title, stage: (states.get(row.point.id) ?? UNLEARNED).stage },
        record: toRecord(row),
      })),
    };
  }

  /** 默认只移除历史展示；明确勾选后才删除这项内容所属的知识点。 */
  function deleteHistoryItem(input: { sessionId: string; itemId: string; deleteKnowledgePoint: boolean }, now: Date) {
    const match = and(eq(sessionItems.sessionId, input.sessionId), eq(sessionItems.itemId, input.itemId));
    const content = db.select({ pointId: items.knowledgePointId }).from(sessionItems)
      .innerJoin(items, eq(sessionItems.itemId, items.id)).where(match).get();
    if (!content) throw new LearningError('这条历史课程内容不存在或已移除', 404);
    if (input.deleteKnowledgePoint) return deletePoint(content.pointId, now);
    db.update(sessionItems).set({ hiddenFromHistory: true }).where(match).run();
    return { ok: true };
  }

  /**
   * 重新学习一批知识点：已学过的退回理解阶段，由下一节微课堂换一种讲法重讲。
   * 还没学会的（未学、理解阶段）本来就会被讲解，跳过。
   * 知识点还在未完成的一节里等作答或自评时拒绝，避免那一项作答后无法按原阶段更新。
   */
  function relearnPoints(knowledgePointIds: string[], now: Date) {
    const states = loadStates(db);
    const missing = knowledgePointIds.filter((id) => !states.has(id));
    if (missing.length > 0) throw new LearningError('知识点不存在', 404);
    const targets = knowledgePointIds.filter((id) => hasLearned(states.get(id)!.stage));

    const busy = pendingInOpenSession(targets);
    if (busy.length > 0) throw new LearningError('有知识点还在未完成的一节微课堂里，先完成那一节再重新学习', 409);

    db.transaction((tx) => {
      for (const id of targets) {
        saveState(tx, id, relearn(states.get(id)!), now);
        tx.update(memoryStates).set({ excluded: false }).where(eq(memoryStates.knowledgePointId, id)).run();
      }
    });
    // 理解阶段需要一项新的讲解，后台补进候选池
    if (targets.length > 0) enqueue(db, 'fill_pool', { now: now.toISOString() }, now, { dedupe: true });
    return { relearned: targets };
  }

  // ---------- 已有知识 ----------

  function addExistingKnowledge(text: string, now: Date) {
    const id = randomUUID();
    db.insert(existingKnowledge).values({ id, topicId: null, text, createdAt: now }).run();
    requestClassification(db, now);
    return { id, text };
  }

  function removeExistingKnowledge(id: string) {
    db.delete(existingKnowledge).where(eq(existingKnowledge.id, id)).run();
    return { ok: true };
  }

  // ---------- 速查表 ----------

  /** 速查表默认只收录已进入应用或保持阶段的知识点 */
  const DEFAULT_CHEATSHEET_STAGES: Stage[] = ['apply', 'retain'];

  /** 按选定的认知地图范围生成速查表；后台生成，完成后可查看和导出 */
  function createCheatsheet(input: { topicIds: string[]; stages?: Stage[] }, now: Date) {
    const stages = input.stages && input.stages.length > 0 ? input.stages : DEFAULT_CHEATSHEET_STAGES;
    const chosen = db.select().from(topics).where(inArray(topics.id, input.topicIds)).all();
    if (chosen.length === 0) throw new LearningError('请选择至少一个学习主题', 400);
    const states = loadStates(db);
    const count = loadPoints(db).filter((p) => input.topicIds.includes(p.topicId) && stages.includes((states.get(p.id) ?? UNLEARNED).stage)).length;
    if (count === 0) {
      throw new LearningError(`选定范围里还没有处于${stages.map((s) => `"${STAGE_LABEL[s]}"`).join('或')}阶段的知识点`, 400);
    }
    const id = randomUUID();
    const title = `${chosen.map((t) => t.title).join('、')} 速查表`;
    const scope: CheatsheetScope = { topicIds: input.topicIds, stages };
    db.insert(cheatsheets).values({ id, title, scope, createdAt: now }).run();
    enqueue(db, 'generate_cheatsheet', { cheatsheetId: id }, now);
    return { id, title, pointCount: count };
  }

  function listCheatsheets() {
    return db
      .select({ id: cheatsheets.id, title: cheatsheets.title, status: cheatsheets.status, createdAt: cheatsheets.createdAt })
      .from(cheatsheets)
      .orderBy(desc(cheatsheets.createdAt))
      .all();
  }

  function getCheatsheet(id: string) {
    const sheet = db.select().from(cheatsheets).where(eq(cheatsheets.id, id)).get();
    if (!sheet) throw new LearningError('速查表不存在', 404);
    return sheet;
  }

  // ---------- 导出 ----------

  /**
   * 导出为 Markdown，只供用户本人使用：选定主题的知识点（含阶段），可选附上作答记录和速查表。
   */
  function exportMarkdown(input: { topicIds: string[]; records: boolean; cheatsheetId?: string }, now: Date) {
    const intensity = settings().reviewIntensity;
    const chosen = db.select().from(topics).where(inArray(topics.id, input.topicIds)).orderBy(asc(topics.createdAt)).all();
    if (chosen.length === 0) throw new LearningError('请选择至少一个学习主题', 400);
    const points = loadPoints(db);
    const states = loadStates(db);
    const lines: string[] = [`# 微课堂导出`, '', `导出时间：${now.toISOString().slice(0, 16).replace('T', ' ')}（UTC）`, ''];

    for (const topic of chosen) {
      const own = points.filter((p) => p.topicId === topic.id).sort((a, b) => a.position - b.position);
      lines.push(`## ${topic.title}`, '');
      for (const p of own) {
        const state = states.get(p.id) ?? UNLEARNED;
        const effectiveIntensity = topic.reviewIntensity ?? intensity;
        lines.push(`### ${p.title}`, '', `- 掌握阶段：${STAGE_LABEL[state.stage]}`, `- 要掌握的内容：${p.summary}`);
        if (p.excluded) lines.push('- 学习选择：不学（可重新加入学习）');
        const due = reviewDueAt(state, effectiveIntensity);
        if (!p.excluded && effectiveIntensity === 'none') lines.push('- 复习安排：不复习（保留实际掌握阶段）');
        if (!p.excluded && reviewCompleted(state, effectiveIntensity)) lines.push('- 复习安排：已完成轻量巩固');
        if (!p.excluded && due) lines.push(`- 下次复习：${due.toISOString().slice(0, 10)}`);
        lines.push('');
        if (input.records) lines.push(...recordLines(p.id));
      }
    }

    if (input.cheatsheetId) {
      const sheet = getCheatsheet(input.cheatsheetId);
      if (sheet.markdown) lines.push('---', '', sheet.markdown, '');
    }
    return { filename: `微课堂-${now.toISOString().slice(0, 10)}.md`, markdown: lines.join('\n') };
  }

  /** 一个知识点的作答记录，写成 Markdown */
  function recordLines(pointId: string): string[] {
    const records = loadRecords(eq(items.knowledgePointId, pointId)).map(toRecord);
    if (records.length === 0) return [];
    const lines = ['#### 作答记录', ''];
    for (const r of records) {
      const verdict = r.voided ? '作废' : r.correct ? '答对' : '答错';
      lines.push(`- ${r.at.toISOString().slice(0, 16).replace('T', ' ')} · ${r.formLabel} · ${verdict}`);
      const answer = 'text' in r.answer ? r.answer.text : `第 ${r.answer.choice + 1} 项`;
      lines.push(`  - 我的作答：${answer.replace(/\n/g, ' ')}`);
      if (r.feedback) lines.push(`  - 批改：${r.feedback.replace(/\n/g, ' ')}`);
      if (r.appeal) lines.push(`  - 申诉：${r.appeal.reason}（${r.appeal.feedback}）`);
    }
    lines.push('');
    return lines;
  }

  // ---------- 内部 ----------

  /** 只读取课程日期索引，按天查询时先缩小范围，避免加载全部历史课程正文。 */
  function sessionDates(topicId?: string, range?: { from: Date; to: Date }) {
    return db.select({ sessionId: sessions.id, startedAt: sessions.startedAt, answeredAt: attempts.createdAt, knowledgePointId: items.knowledgePointId })
      .from(sessions)
      .innerJoin(sessionItems, eq(sessionItems.sessionId, sessions.id))
      .leftJoin(items, eq(sessionItems.itemId, items.id))
      .leftJoin(knowledgePoints, eq(items.knowledgePointId, knowledgePoints.id))
      .leftJoin(attempts, and(eq(attempts.sessionId, sessions.id), eq(attempts.itemId, items.id)))
      .where(and(
        eq(sessionItems.hiddenFromHistory, false),
        topicId ? eq(knowledgePoints.topicId, topicId) : undefined,
        range ? or(
          and(gte(sessions.startedAt, range.from), lt(sessions.startedAt, range.to)),
          and(gte(attempts.createdAt, range.from), lt(attempts.createdAt, range.to)),
        ) : undefined,
      )).all();
  }

  /** 作答留档连同所属的内容、知识点和主题，按作答时间排序 */
  function loadRecords(filter: SQL | undefined) {
    return db
      .select({ attempt: attempts, item: items, point: knowledgePoints, topicTitle: topics.title })
      .from(attempts)
      .innerJoin(items, eq(attempts.itemId, items.id))
      .innerJoin(knowledgePoints, eq(items.knowledgePointId, knowledgePoints.id))
      .innerJoin(topics, eq(knowledgePoints.topicId, topics.id))
      .where(filter)
      .orderBy(asc(attempts.createdAt))
      .all();
  }

  /** 在未结束的一节里、还没按作答更新记忆状态的知识点 */
  function pendingInOpenSession(knowledgePointIds: string[]): string[] {
    if (knowledgePointIds.length === 0) return [];
    const rows = db
      .select({ knowledgePointId: items.knowledgePointId, applied: attempts.applied, kind: items.kind })
      .from(sessionItems)
      .innerJoin(sessions, eq(sessionItems.sessionId, sessions.id))
      .innerJoin(items, eq(sessionItems.itemId, items.id))
      .leftJoin(attempts, and(eq(attempts.sessionId, sessionItems.sessionId), eq(attempts.itemId, sessionItems.itemId)))
      .where(and(isNull(sessions.finishedAt), inArray(items.knowledgePointId, knowledgePointIds), or(eq(items.kind, 'lesson'), eq(items.kind, 'review'))))
      .all();
    return rows.filter((r) => !r.applied).map((r) => r.knowledgePointId);
  }

  return {
    cognitiveMap,
    pointDetail,
    setLearningExcluded,
    deletePoint,
    deleteTopic,
    reviewDays,
    dayReview,
    deleteHistoryItem,
    relearnPoints,
    addExistingKnowledge,
    removeExistingKnowledge,
    createCheatsheet,
    listCheatsheets,
    getCheatsheet,
    exportMarkdown,
  };
}

export type Knowledge = ReturnType<typeof createKnowledge>;

/** 在调用方的事务内，按引用顺序清理一组知识点的内容和记录。 */
function deletePointContents(tx: Executor, pointIds: string[]): void {
  if (pointIds.length === 0) return;
  const pointItems = tx.select({ id: items.id }).from(items).where(inArray(items.knowledgePointId, pointIds));
  const pointThreads = tx.select({ id: askThreads.id }).from(askThreads).where(inArray(askThreads.knowledgePointId, pointIds));
  tx.delete(asks).where(or(inArray(asks.knowledgePointId, pointIds), inArray(asks.threadId, pointThreads))).run();
  tx.delete(askThreads).where(inArray(askThreads.knowledgePointId, pointIds)).run();
  tx.delete(attempts).where(inArray(attempts.itemId, pointItems)).run();
  tx.delete(sessionItems).where(inArray(sessionItems.itemId, pointItems)).run();
  tx.delete(illustrations).where(inArray(illustrations.itemId, pointItems)).run();
  tx.delete(items).where(inArray(items.knowledgePointId, pointIds)).run();
  tx.delete(relations).where(or(inArray(relations.fromId, pointIds), inArray(relations.toId, pointIds))).run();
  tx.delete(memoryStates).where(inArray(memoryStates.knowledgePointId, pointIds)).run();
  tx.delete(knowledgePoints).where(inArray(knowledgePoints.id, pointIds)).run();
}
