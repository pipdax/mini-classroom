import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { gzipSync, gunzipSync } from 'node:zlib';
import Database from 'better-sqlite3';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { createBackups } from '../../src/server/backups';
import { LearningError } from '../../src/server/views';
import { MAX_BACKUP_UPLOAD_BYTES } from '../../src/shared/backup';
import { openDb, type Db } from '../../src/store/db';
import { appSettings, cheatsheets, domains, items, jobs, knowledgePoints, relations, sessionItems, topicDrafts, topics } from '../../src/store/schema';
import { CORRECT_MARK, createFakeIllustrator, MCQ } from '../fixtures/fake-model';
import { createHarness, DAY1 } from '../fixtures/harness';

const AT = new Date('2026-12-03T02:00:00Z');
const PRIVATE_KEY = 'private-api-key-do-not-export-975318642';
const OLD_KEY = 'previous-private-key-do-not-export-864209753';

/** 从真正的学习入口产生课程、作答、图片、讨论，再补齐草稿及偏好。 */
async function populated() {
  const harness = createHarness({ illustrator: createFakeIllustrator().illustrator });
  const topicId = await harness.startTopic('学习备份测试');
  const session = (await harness.call('POST', '/api/sessions/next', {})).body.session;
  const item = session.items.find((entry: { question: { type: string } }) => entry.question.type === 'mcq');
  const answer = await harness.call('POST', '/api/attempts', { sessionId: session.id, itemId: item.id, answer: { choice: MCQ.answerIndex } });
  await harness.call('POST', `/api/attempts/${answer.body.attemptId}/rating`, { selfRating: 'good' });
  const thread = (await harness.call('POST', '/api/ask-threads', { sessionId: session.id, pointId: item.knowledgePointId })).body;
  await harness.call('POST', '/api/asks', { threadId: thread.id, itemId: item.id, pointId: item.knowledgePointId, question: '请帮我理解这个知识点' });
  await harness.call('POST', '/api/existing-knowledge', { text: '已经掌握的基础' });
  await harness.call('PUT', '/api/settings', { sessionMinutes: 17 });
  await harness.call('POST', '/api/onboarding/dismiss');
  await harness.worker.runUntilIdle();
  const placementId = await harness.startTopic('尚在摸底的主题', { skipPlacement: false });
  await harness.call('POST', `/api/topics/${placementId}/placement`, { background: '有一点编程基础' });
  await harness.worker.runUntilIdle();
  harness.db.insert(topicDrafts).values({
    id: 'saved-draft', idea: '尚未确认的学习目标', revision: 2, createdAt: DAY1, updatedAt: AT,
    messages: [{ role: 'user', content: '从这个文档里学习', documents: [{ name: '参考.md', dataUrl: `data:text/markdown;base64,${Buffer.from('参考内容').toString('base64')}`, text: '参考内容' }] }],
  }).run();
  harness.db.insert(cheatsheets).values({ id: 'legacy-sheet', title: '旧资料', scope: { topicIds: [topicId], stages: ['recall'] }, status: 'ready', markdown: '# 仍应保留的资料', createdAt: DAY1 }).run();
  harness.db.insert(appSettings).values({ key: 'last_topic_revisit', value: DAY1.toISOString(), updatedAt: DAY1 }).run();
  harness.db.insert(appSettings).values({ key: 'ai_settings', value: { apiKey: OLD_KEY.repeat(300) }, updatedAt: DAY1 }).run();
  harness.db.update(appSettings).set({ value: { apiKey: PRIVATE_KEY } }).where(eq(appSettings.key, 'ai_settings')).run();
  harness.db.insert(jobs).values({ type: 'fill_pool', payload: { secret: PRIVATE_KEY }, lastError: OLD_KEY, status: 'failed', createdAt: AT, updatedAt: AT }).run();
  return { ...harness, topicId, session, item };
}

function rows(db: Db, table: string) {
  return db.$client.prepare<Record<string, never>, Record<string, unknown>>(`SELECT * FROM "${table}"`).all({});
}

/** 排除后台任务和迁移日志，业务数据按主键的文本表示稳定比较。 */
function learningData(db: Db) {
  const tables = db.$client.prepare<[], { name: string }>("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*' AND name NOT IN ('jobs','__drizzle_migrations') ORDER BY name").all();
  return Object.fromEntries(tables.map(({ name }) => {
    let records = rows(db, name);
    if (name === 'app_settings') records = records.filter(record => ['user_settings', 'onboarding_seen', 'last_topic_revisit'].includes(record.key as string));
    if (name === 'relations') records = records.map(({ id: _id, ...record }) => record);
    records.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    return [name, records];
  }));
}

function changeBackup(bytes: Buffer, mutate: (sqlite: Database.Database) => void): Buffer {
  const sqlite = new Database(gunzipSync(bytes));
  try {
    // 这里专门构造损坏文件，关闭副本约束后才能验证恢复入口会拒绝缺失引用。
    sqlite.pragma('foreign_keys = OFF');
    mutate(sqlite);
    return gzipSync(sqlite.serialize());
  } finally {
    sqlite.close();
  }
}

function expectLearningError(action: () => unknown, status: number) {
  try {
    action();
    expect.fail('预期操作被拒绝');
  } catch (error) {
    expect(error).toBeInstanceOf(LearningError);
    expect((error as LearningError).status).toBe(status);
  }
}

describe('完整学习备份与覆盖恢复', () => {
  it('所有学习记录完整回环，图片与草稿附件保持原样，模型密钥及其空闲页残留不进入文件', async () => {
    const source = await populated();
    const destination = openDb(':memory:');
    try {
      destination.insert(appSettings).values({ key: 'ai_settings', value: { apiKey: '接收端已有密钥' }, updatedAt: DAY1 }).run();
      const file = createBackups(source).exportBackup(AT);
      expect(file.filename).toMatch(/\.weiketang-backup\.gz$/);
      const raw = gunzipSync(file.data);
      expect(raw.includes(Buffer.from(PRIVATE_KEY))).toBe(false);
      expect(raw.includes(Buffer.from(OLD_KEY))).toBe(false);
      expect(source.db.$client.serialize().includes(Buffer.from(PRIVATE_KEY))).toBe(true);
      const backupDb = new Database(raw);
      try {
        expect(backupDb.prepare('SELECT * FROM jobs').all()).toEqual([]);
        expect(backupDb.prepare("SELECT * FROM app_settings WHERE key='ai_settings'").all()).toEqual([]);
      } finally { backupDb.close(); }
      const service = createBackups({ db: destination });
      const preview = service.previewBackup(file.data);
      expect(preview).toMatchObject({ createdAt: AT.toISOString(), topics: 2, attempts: 1, sessions: 1, overwrittenRecords: 0 });
      expect(preview.images).toBeGreaterThan(0);
      expect(preview.courses).toBeGreaterThan(0);
      expect(preview.records).toBe(preview.addedRecords);
      expect(service.restoreBackup(file.data, AT).restoredAt).toBe(AT.toISOString());
      expect(learningData(destination)).toEqual(learningData(source.db));
      expect(destination.select().from(appSettings).where(eq(appSettings.key, 'ai_settings')).get()?.value).toEqual({ apiKey: '接收端已有密钥' });
      expect(source.db.select().from(appSettings).where(eq(appSettings.key, 'ai_settings')).get()?.value).toEqual({ apiKey: PRIVATE_KEY });
      expect(destination.$client.pragma('foreign_key_check')).toEqual([]);
    } finally {
      destination.$client.close();
      source.db.$client.close();
    }
  });

  it('同ID覆盖，当前独有同名主题及复合主键记录保留，关系整数ID碰撞不会覆盖其它主题', async () => {
    const source = await populated();
    const target = createHarness();
    try {
      const ownId = await target.startTopic('学习备份测试');
      const ownPoints = target.db.select().from(knowledgePoints).where(eq(knowledgePoints.topicId, ownId)).all();
      const ownRelations = rows(target.db, 'relations');
      expect(ownRelations.some(relation => relation.id === rows(source.db, 'relations')[0]!.id)).toBe(true);
      const service = createBackups(target);
      const file = createBackups(source).exportBackup(AT);
      service.restoreBackup(file.data, AT);
      expect(target.db.select().from(topics).all().filter(topic => topic.title === '学习备份测试')).toHaveLength(2);
      expect(target.db.select().from(knowledgePoints).where(eq(knowledgePoints.topicId, ownId)).all()).toEqual(ownPoints);
      expect(rows(target.db, 'relations')).toEqual(expect.arrayContaining(ownRelations));
      target.db.update(topics).set({ title: '导入后改过的名称' }).where(eq(topics.id, source.topicId)).run();
      target.db.update(sessionItems).set({ position: 99, hiddenFromHistory: true }).where(eq(sessionItems.sessionId, source.session.id)).run();
      const ownItem = target.db.select().from(items).get()!;
      target.db.insert(sessionItems).values({ sessionId: source.session.id, itemId: ownItem.id, position: 100, purpose: 'new' }).run();
      const beforeCounts = Object.fromEntries(Object.entries(learningData(target.db)).map(([name, records]) => [name, records.length]));
      const preview = service.previewBackup(file.data);
      expect(preview.overwrittenRecords).toBe(preview.records);
      expect(preview.addedRecords).toBe(0);
      service.restoreBackup(file.data, AT);
      expect(target.db.select().from(topics).where(eq(topics.id, source.topicId)).get()?.title).toBe('学习备份测试');
      const sourceEntry = source.db.select().from(sessionItems).where(eq(sessionItems.itemId, source.item.id)).get()!;
      expect(target.db.select().from(sessionItems).where(eq(sessionItems.itemId, source.item.id)).get()).toEqual(sourceEntry);
      expect(target.db.select().from(sessionItems).where(eq(sessionItems.itemId, ownItem.id)).get()).toMatchObject({ position: 100 });
      expect(Object.fromEntries(Object.entries(learningData(target.db)).map(([name, records]) => [name, records.length]))).toEqual(beforeCounts);
      const stable = learningData(target.db);
      service.restoreBackup(file.data, new Date(AT.getTime() + 1000));
      expect(learningData(target.db)).toEqual(stable);
      expect(rows(target.db, 'relations')).toEqual(expect.arrayContaining(ownRelations));
    } finally {
      source.db.$client.close();
      target.db.$client.close();
    }
  });

  it('磁盘WAL中尚未checkpoint的内容也进入备份，源库与日志模式不改变', () => {
    const directory = mkdtempSync(join(tmpdir(), 'weiketang-backup-'));
    const source = openDb(join(directory, 'source.sqlite'));
    const target = openDb(':memory:');
    try {
      source.$client.pragma('wal_autocheckpoint = 0');
      source.insert(topics).values({ id: 'wal-topic', title: 'WAL里的新记录', createdAt: AT }).run();
      source.insert(appSettings).values({ key: 'ai_settings', value: { apiKey: PRIVATE_KEY }, updatedAt: AT }).run();
      const before = rows(source, 'topics');
      expect(source.$client.pragma('journal_mode', { simple: true })).toBe('wal');
      const file = createBackups({ db: source }).exportBackup(AT);
      createBackups({ db: target }).restoreBackup(file.data, AT);
      expect(rows(target, 'topics')).toEqual(before);
      expect(rows(source, 'topics')).toEqual(before);
      expect(source.$client.pragma('journal_mode', { simple: true })).toBe('wal');
      expect(gunzipSync(file.data).includes(Buffer.from(PRIVATE_KEY))).toBe(false);
      expect(source.select().from(appSettings).where(eq(appSettings.key, 'ai_settings')).get()?.value).toEqual({ apiKey: PRIVATE_KEY });
    } finally {
      source.$client.close(); target.$client.close(); rmSync(directory, { recursive: true, force: true });
    }
  });

  it('损坏、错误版本、额外SQL对象、外键和JSON错误都在写入前拒绝', async () => {
    const source = await populated();
    const target = openDb(':memory:');
    try {
      target.insert(topics).values({ id: 'keep', title: '保留记录', createdAt: AT }).run();
      const service = createBackups({ db: target });
      const bytes = createBackups(source).exportBackup(AT).data;
      const before = learningData(target);
      const broken = [
        Buffer.from('不是备份文件'),
        bytes.subarray(0, bytes.length - 10),
        changeBackup(bytes, sqlite => { sqlite.pragma('user_version = 999'); }),
        changeBackup(bytes, sqlite => { sqlite.exec('CREATE TRIGGER bad AFTER INSERT ON topics BEGIN DELETE FROM topics; END'); }),
        changeBackup(bytes, sqlite => { sqlite.exec('CREATE VIEW unexpected AS SELECT * FROM topics'); }),
        changeBackup(bytes, sqlite => { sqlite.exec('CREATE TABLE unexpected (value TEXT)'); }),
        changeBackup(bytes, sqlite => { sqlite.prepare('UPDATE knowledge_points SET topic_id = ?').run('missing-topic'); }),
        changeBackup(bytes, sqlite => { sqlite.prepare('UPDATE items SET content = ?').run('{invalid'); }),
        changeBackup(bytes, sqlite => { sqlite.prepare('UPDATE topic_drafts SET messages = ?').run('null'); }),
        changeBackup(bytes, sqlite => { sqlite.prepare('UPDATE memory_states SET card = ?').run('{"unexpected":1}'); }),
        changeBackup(bytes, sqlite => { sqlite.prepare('INSERT INTO app_settings VALUES(?,?,?)').run('ai_settings', '{"apiKey":"forged"}', AT.getTime()); }),
      ];
      for (const file of broken) {
        expectLearningError(() => service.restoreBackup(file, AT), 400);
        expect(learningData(target)).toEqual(before);
      }
      const tooLarge = Buffer.alloc(MAX_BACKUP_UPLOAD_BYTES + 1);
      tooLarge[0] = 0x1f; tooLarge[1] = 0x8b;
      expectLearningError(() => service.previewBackup(tooLarge), 413);
      expect(learningData(target)).toEqual(before);
    } finally {
      source.db.$client.close(); target.$client.close();
    }
  });

  it('备份本身含有重复课程位置时拒绝预览和恢复，不改变当前记录', async () => {
    const source = await populated();
    const target = openDb(':memory:');
    try {
      const bytes = createBackups(source).exportBackup(AT).data;
      const malformed = changeBackup(bytes, sqlite => { sqlite.prepare('UPDATE session_items SET position = 0').run(); });
      target.insert(topics).values({ id: 'keep-original', title: '保留的当前主题', createdAt: AT }).run();
      const before = learningData(target);
      const service = createBackups({ db: target });
      expectLearningError(() => service.previewBackup(malformed), 400);
      expectLearningError(() => service.restoreBackup(malformed, AT), 400);
      expect(learningData(target)).toEqual(before);
      source.db.update(sessionItems).set({ position: 0 }).run();
      expectLearningError(() => createBackups(source).exportBackup(AT), 400);
    } finally { source.db.$client.close(); target.$client.close(); }
  });

  it('恢复中途实际写入失败会回滚先前已写的表和覆盖内容', async () => {
    const source = await populated();
    const target = openDb(':memory:');
    try {
      target.insert(topics).values({ id: source.topicId, title: '事务失败时应保留', createdAt: AT }).run();
      const before = learningData(target);
      const bytes = createBackups(source).exportBackup(AT).data;
      target.$client.exec("CREATE TEMP TRIGGER fail_restore BEFORE INSERT ON asks BEGIN SELECT RAISE(ABORT, '模拟后段写入失败'); END");
      expect(() => createBackups({ db: target }).restoreBackup(bytes, AT)).toThrow('模拟后段写入失败');
      expect(learningData(target)).toEqual(before);
      expect(rows(target, 'jobs')).toEqual([]);
      expect(target.$client.pragma('foreign_key_check')).toEqual([]);
    } finally {
      source.db.$client.close(); target.$client.close();
    }
  });

  it('后台任务正在执行时拒绝恢复，防止旧模型结果在恢复后写回', async () => {
    const source = await populated();
    const target = openDb(':memory:');
    try {
      target.insert(jobs).values({ type: 'fill_pool', payload: {}, status: 'running', createdAt: AT, updatedAt: AT }).run();
      const before = learningData(target);
      expectLearningError(() => createBackups({ db: target }).restoreBackup(createBackups(source).exportBackup(AT).data, AT), 409);
      expect(learningData(target)).toEqual(before);
      expect(rows(target, 'jobs')[0]).toMatchObject({ status: 'running' });
    } finally {
      source.db.$client.close(); target.$client.close();
    }
  });

  it('源后台队列不复制，按恢复对象续排未完成工作并保留目标独有任务', () => {
    const source = openDb(':memory:');
    const target = openDb(':memory:');
    try {
      source.insert(topics).values({ id: 'restored', title: '待生成主题', createdAt: AT }).run();
      source.insert(jobs).values({ type: 'generate_graph', payload: { topicId: 'restored' }, status: 'pending', tries: 2, createdAt: DAY1, updatedAt: DAY1 }).run();
      target.insert(topics).values([{ id: 'restored', title: '恢复前的名称', createdAt: AT }, { id: 'own', title: '目标独有', createdAt: AT }]).run();
      target.insert(jobs).values([
        { type: 'generate_graph', payload: { topicId: 'restored', old: true }, status: 'pending', createdAt: DAY1, updatedAt: DAY1 },
        { type: 'generate_graph', payload: { topicId: 'own' }, status: 'pending', createdAt: DAY1, updatedAt: DAY1 },
        { type: 'fill_pool', payload: { now: DAY1.toISOString() }, status: 'pending', createdAt: DAY1, updatedAt: DAY1 },
      ]).run();
      const original = target.select().from(jobs).all();
      createBackups({ db: target }).restoreBackup(createBackups({ db: source }).exportBackup(AT).data, AT);
      const after = target.select().from(jobs).all();
      expect(after.find(job => job.id === original[0]!.id)?.status).toBe('done');
      expect(after.find(job => job.id === original[1]!.id)).toEqual(original[1]);
      expect(after.find(job => job.id === original[2]!.id)).toEqual(original[2]);
      const resumed = after.filter(job => job.type === 'generate_graph' && job.status === 'pending' && (job.payload as { topicId: string }).topicId === 'restored');
      expect(resumed).toHaveLength(1);
      expect(resumed[0]).toMatchObject({ tries: 0, payload: { topicId: 'restored' } });
    } finally { source.$client.close(); target.$client.close(); }
  });

  it('旧备份中的待生成主题恢复后复用当前已有知识结构，不再生成重复知识点', async () => {
    const source = openDb(':memory:');
    const target = createHarness();
    try {
      const id = await target.startTopic('已经生成过图谱');
      const beforePoints = target.db.select().from(knowledgePoints).where(eq(knowledgePoints.topicId, id)).all();
      const beforeGraphs = target.calls.filter(call => call === 'knowledge_graph').length;
      source.insert(topics).values({ id, title: '早期备份', graphStatus: 'pending', createdAt: DAY1 }).run();
      createBackups(target).restoreBackup(createBackups({ db: source }).exportBackup(AT).data, AT);
      expect(target.db.select().from(topics).where(eq(topics.id, id)).get()?.graphStatus).toBe('ready');
      await target.worker.runUntilIdle();
      expect(target.calls.filter(call => call === 'knowledge_graph')).toHaveLength(beforeGraphs);
      expect(target.db.select().from(knowledgePoints).where(eq(knowledgePoints.topicId, id)).all()).toEqual(beforePoints);
    } finally { source.$client.close(); target.db.$client.close(); }
  });

  it('恢复旧的未结束课程时只保留一节当前课，较新的课程留在历史且不重放评分', async () => {
    const learner = await populated();
    try {
      const service = createBackups(learner);
      const file = service.exportBackup(AT);
      const progressAtBackup = rows(learner.db, 'memory_states');
      const answeredIds = new Set(rows(learner.db, 'attempts').map(attempt => attempt.item_id));
      for (const item of learner.session.items) {
        if (answeredIds.has(item.id)) continue;
        const answer = ['mcq', 'pick_line'].includes(item.question.type) ? { choice: MCQ.answerIndex } : { text: CORRECT_MARK };
        const response = await learner.call('POST', '/api/attempts', { sessionId: learner.session.id, itemId: item.id, answer });
        if (response.body.needsRating) await learner.call('POST', `/api/attempts/${response.body.attemptId}/rating`, { selfRating: 'good' });
      }
      await learner.call('POST', `/api/sessions/${learner.session.id}/finish`);
      await learner.worker.runUntilIdle();
      const newer = (await learner.call('POST', '/api/sessions/next', {}, new Date(DAY1.getTime() + 60_000))).body.session;
      expect(newer.id).not.toBe(learner.session.id);
      const recordsBefore = rows(learner.db, 'attempts');
      const coursesBefore = rows(learner.db, 'session_items').filter(entry => entry.session_id === newer.id);
      const callsBefore = learner.calls.length;
      const restored = service.restoreBackup(file.data, AT);
      expect(restored.archivedSessions).toBe(1);
      const open = rows(learner.db, 'sessions').filter(session => session.finished_at === null);
      expect(open).toHaveLength(1);
      expect(open[0]!.id).toBe(learner.session.id);
      expect(rows(learner.db, 'sessions').find(session => session.id === newer.id)?.finished_at).toBe(AT.getTime());
      expect(rows(learner.db, 'session_items').filter(entry => entry.session_id === newer.id)).toEqual(coursesBefore);
      expect(rows(learner.db, 'attempts')).toEqual(recordsBefore);
      expect(rows(learner.db, 'memory_states')).toEqual(progressAtBackup);
      expect(learner.calls).toHaveLength(callsBefore);
    } finally { learner.db.$client.close(); }
  });

  it('备份没有进行中的课程时继续当前课程', async () => {
    const source = openDb(':memory:');
    const learner = createHarness();
    try {
      await learner.startTopic();
      const current = (await learner.call('POST', '/api/sessions/next', {})).body.session;
      const result = createBackups(learner).restoreBackup(createBackups({ db: source }).exportBackup(AT).data, AT);
      expect(result.archivedSessions).toBe(0);
      expect(rows(learner.db, 'sessions').filter(session => session.finished_at === null).map(session => session.id)).toEqual([current.id]);
    } finally { source.$client.close(); learner.db.$client.close(); }
  });

  it.each(['prerequisite', 'composition'] as const)('两份各自合法的 %s 关系合并形成循环时整次恢复回滚', type => {
    const source = openDb(':memory:');
    const target = openDb(':memory:');
    try {
      for (const [db, title] of [[source, '备份标题'], [target, '当前标题']] as const) {
        db.insert(topics).values({ id: 'shared-topic', title, graphStatus: 'ready', placementStatus: 'skipped', createdAt: AT }).run();
        db.insert(knowledgePoints).values([
          { id: 'point-a', topicId: 'shared-topic', title: '甲', summary: '知识甲', position: 0 },
          { id: 'point-b', topicId: 'shared-topic', title: '乙', summary: '知识乙', position: 1 },
        ]).run();
      }
      source.insert(relations).values({ fromId: 'point-a', toId: 'point-b', type }).run();
      target.insert(relations).values({ fromId: 'point-b', toId: 'point-a', type }).run();
      const file = createBackups({ db: source }).exportBackup(AT);
      const before = learningData(target);
      expectLearningError(() => createBackups({ db: target }).restoreBackup(file.data, AT), 409);
      expect(() => createBackups({ db: target }).restoreBackup(file.data, AT)).toThrow('备份与当前知识关系冲突，原数据已保留');
      expect(learningData(target)).toEqual(before);
      expect(rows(target, 'jobs')).toEqual([]);
    } finally { source.$client.close(); target.$client.close(); }
  });

  it('源备份中的领域缺失、自指和超深层级会被拒绝，正常五层仍能恢复', () => {
    const source = openDb(':memory:');
    const target = openDb(':memory:');
    try {
      source.insert(topics).values({ id: 'domain-topic', title: '领域结构', graphStatus: 'ready', createdAt: AT }).run();
      for (let index = 0; index < 5; index++) {
        source.insert(domains).values({ id: `domain-${index}`, name: `领域${index}`, candidates: [`领域${index}`], parentId: index === 0 ? null : `domain-${index - 1}`, createdAt: AT }).run();
      }
      source.insert(knowledgePoints).values({ id: 'domain-point', topicId: 'domain-topic', title: '知识点', summary: '要点', position: 0, domainId: 'domain-4' }).run();
      const file = createBackups({ db: source }).exportBackup(AT);
      const invalid = [
        changeBackup(file.data, sqlite => { sqlite.prepare('UPDATE domains SET parent_id = ? WHERE id = ?').run('domain-4', 'domain-4'); }),
        changeBackup(file.data, sqlite => { sqlite.prepare('UPDATE domains SET parent_id = ? WHERE id = ?').run('missing', 'domain-4'); }),
        changeBackup(file.data, sqlite => { sqlite.prepare('INSERT INTO domains (id,parent_id,name,candidates,created_at) VALUES (?,?,?,?,?)').run('domain-5', 'domain-4', '第六层', '["第六层"]', AT.getTime()); }),
      ];
      for (const data of invalid) {
        expectLearningError(() => createBackups({ db: target }).restoreBackup(data, AT), 400);
        expect(rows(target, 'topics')).toEqual([]);
      }
      createBackups({ db: target }).restoreBackup(file.data, AT);
      expect(rows(target, 'domains')).toHaveLength(5);
      source.update(domains).set({ parentId: 'domain-4' }).where(eq(domains.id, 'domain-4')).run();
      expectLearningError(() => createBackups({ db: source }).exportBackup(AT), 400);
    } finally { source.$client.close(); target.$client.close(); }
  });
});
