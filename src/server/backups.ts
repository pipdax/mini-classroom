import { gzipSync, gunzipSync } from 'node:zlib';
import Database from 'better-sqlite3';
import { getTableConfig } from 'drizzle-orm/sqlite-core';
import { z } from 'zod';
import { EXPLAIN_FORMS, CONTRAST_FORM, QUESTION_FORMS, type QuestionForm } from '../domain/forms';
import { MAX_DOMAIN_DEPTH } from '../domain/classification';
import { DECOMPOSE_FAIL_STREAK } from '../domain/memory';
import { UserSettingsSchema } from '../settings';
import { MAX_BACKUP_DATABASE_BYTES, MAX_BACKUP_UPLOAD_BYTES, type BackupPreview, type BackupRestoreResult } from '../shared/backup';
import { McqSchema, questionSchema } from '../shared/content';
import { TopicBriefSchema } from '../shared/topic-planning';
import { TopicImagesSchema } from '../shared/topic-images';
import { TopicDocumentInputSchema } from '../shared/topic-attachments';
import { openDb, type Db } from '../store/db';
import * as schema from '../store/schema';
import { LearningError } from './views';

const APPLICATION_ID = 0x574b5442;
const BACKUP_VERSION = 1;
const MANIFEST_TABLE = '__weiketang_backup';
const MANIFEST_SQL = `CREATE TABLE ${MANIFEST_TABLE} (id INTEGER PRIMARY KEY CHECK (id = 1), created_at TEXT NOT NULL)`;
const MIGRATIONS_TABLE = '__drizzle_migrations';
const LEARNING_SETTING_KEYS = ['user_settings', 'onboarding_seen', 'last_topic_revisit'];
const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'ascii');
const SQLITE_WRITE_VERSION_OFFSET = 18;
const SQLITE_READ_VERSION_OFFSET = 19;
const SQLITE_ROLLBACK_VERSION = 1;
const DESERIALIZE_PADDING_BYTES = 32;

type SqlValue = string | number | Buffer | null;
type Row = Record<string, SqlValue>;
type Definition = ReturnType<typeof getTableConfig> & { identity: string[] };

/** 仅使用代码中声明的表和列，备份文件里的 SQL 不参与目标库写入。 */
const TABLES: Definition[] = Object.values(schema).map(table => {
  const definition = getTableConfig(table);
  const identity = definition.name === 'relations'
    ? ['from_id', 'to_id', 'type']
    : [...definition.columns.filter(column => column.primary), ...definition.primaryKeys.flatMap(key => key.columns)].map(column => column.name);
  return { ...definition, identity };
}).filter(table => table.name !== 'jobs');

const DateText = z.string().refine(value => Number.isFinite(Date.parse(value)));
const Card = z.object({
  due: DateText, stability: z.number().nonnegative(), difficulty: z.number().nonnegative(),
  elapsed_days: z.number().nonnegative(), scheduled_days: z.number().nonnegative(),
  reps: z.number().int().nonnegative(), lapses: z.number().int().nonnegative(), state: z.number().int().min(0).max(3),
  last_review: DateText.optional(),
});
const Progress = z.object({ attemptCount: z.number().int().nonnegative(), lastCorrectAt: DateText.nullable(), completed: z.boolean() });
const Stages = z.enum(['unlearned', 'inferred', 'understand', 'recall', 'apply', 'retain']);
const State = z.object({ stage: Stages, card: Card.nullable(), reviewProgress: Progress.optional() });
const TopicMessages = z.array(z.object({
  role: z.enum(['user', 'assistant']), content: z.string(), brief: TopicBriefSchema.nullable().optional(),
  images: TopicImagesSchema.optional(), documents: z.array(TopicDocumentInputSchema.extend({ text: z.string() })).optional(),
}));
const JSON_SHAPES: Record<string, z.ZodType> = {
  'topics.learning_brief': TopicBriefSchema,
  'topic_drafts.brief': TopicBriefSchema,
  'topic_drafts.messages': TopicMessages,
  'domains.candidates': z.array(z.string()),
  'memory_states.card': Card,
  'memory_states.review_progress': Progress,
  'attempts.answer': z.union([z.object({ choice: z.number().int() }), z.object({ text: z.string() })]),
  'attempts.state_before': State,
  'attempts.appeal': z.object({ reason: z.string(), feedback: z.string(), outcome: z.enum(['accepted', 'rejected', 'void']), at: DateText }),
  'placements.start_ids': z.array(z.string()),
  'placements.probes': z.array(z.object({ pointId: z.string(), question: McqSchema })),
  'placements.answers': z.array(z.object({ pointId: z.string(), choice: z.number().int(), result: z.enum(['unknown', 'correct', 'wrong']) })),
  'cheatsheets.scope': z.object({ topicIds: z.array(z.string()), stages: z.array(Stages) }),
  'topic_cheatsheets.entries': z.array(z.object({ pointId: z.string(), markdown: z.string() })),
  'topic_cheatsheets.requested_point_ids': z.array(z.string()),
};

/** 完整保存学习数据；恢复时相同标识覆盖，当前独有内容继续保留。 */
export function createBackups({ db, migrationsFolder }: { db: Db; migrationsFolder?: string }) {
  function exportBackup(now: Date): { filename: string; data: Buffer } {
    const sqlite = db.$client;
    const pages = sqlite.pragma('page_count', { simple: true }) as number;
    const pageSize = sqlite.pragma('page_size', { simple: true }) as number;
    if (pages * pageSize > MAX_BACKUP_DATABASE_BYTES) throw new LearningError('学习数据超过当前备份大小上限', 413);
    const copy = databaseFromSnapshot(sqlite.serialize());
    try {
      copy.pragma('secure_delete = ON');
      const placeholders = LEARNING_SETTING_KEYS.map(() => '?').join(',');
      copy.prepare(`DELETE FROM app_settings WHERE key NOT IN (${placeholders})`).run(...LEARNING_SETTING_KEYS);
      copy.prepare('DELETE FROM jobs').run();
      copy.exec(MANIFEST_SQL);
      copy.prepare(`INSERT INTO ${MANIFEST_TABLE} (id, created_at) VALUES (1, ?)`).run(now.toISOString());
      copy.pragma(`application_id = ${APPLICATION_ID}`);
      copy.pragma(`user_version = ${BACKUP_VERSION}`);
      // 删除后重建文件，清除空闲页与单元格中的旧密钥、任务错误信息等残留字节。
      copy.exec('VACUUM');
      validateBackup(copy, migrationsFolder);
      const data = gzipSync(copy.serialize(), { level: 6, maxOutputLength: MAX_BACKUP_UPLOAD_BYTES });
      return { filename: `微课堂完整备份-${now.toISOString().slice(0, 10)}.weiketang-backup.gz`, data };
    } catch (error) {
      if (isSizeError(error)) throw new LearningError('备份文件超过当前 64 MB 的大小上限', 413);
      throw error;
    } finally {
      copy.close();
    }
  }

  function previewBackup(bytes: Buffer): BackupPreview {
    const source = openBackup(bytes, migrationsFolder);
    try {
      return previewOf(source, db.$client);
    } finally {
      source.close();
    }
  }

  function restoreBackup(bytes: Buffer, now: Date): BackupRestoreResult {
    assertNoRunningJobs(db.$client);
    const source = openBackup(bytes, migrationsFolder);
    try {
      return db.$client.transaction(() => {
        assertNoRunningJobs(db.$client);
        const preview = previewOf(source, db.$client);
        db.$client.pragma('defer_foreign_keys = ON');
        for (const table of TABLES) restoreTable(source, db.$client, table);
        if ((db.$client.pragma('foreign_key_check') as unknown[]).length > 0) {
          throw new LearningError('恢复后的关联记录不完整，本次导入已撤销', 400);
        }
        validateFirstLessons(db.$client);
        try {
          validateKnowledgeStructure(db.$client);
        } catch (error) {
          if (!(error instanceof LearningError)) throw error;
          throw new LearningError('备份与当前知识关系冲突，原数据已保留', 409);
        }
        const archivedSessions = reconcileOpenSession(source, db.$client, now);
        restorePendingWork(source, db.$client, now);
        return { ...preview, restoredAt: now.toISOString(), archivedSessions };
      }).immediate();
    } finally {
      source.close();
    }
  }

  return { exportBackup, previewBackup, restoreBackup };
}

/**
 * 将 serialize 已包含 WAL 内容的一致快照交给独立内存连接。
 *
 * SQLite 的 deserialize 不支持 WAL 文件头，官方规定可在副本上把读写版本改成 1。
 * 这里只修改已复制的字节，不更改源数据库或源日志模式；另预留恶意文件校验所需的缓冲。
 * 依据：https://www.sqlite.org/c3ref/deserialize.html
 */
function databaseFromSnapshot(bytes: Buffer): Database.Database {
  if (bytes.length < 100 || !bytes.subarray(0, SQLITE_HEADER.length).equals(SQLITE_HEADER)) {
    throw new LearningError('备份中的数据库文件无效', 400);
  }
  const copy = Buffer.alloc(bytes.length + DESERIALIZE_PADDING_BYTES);
  bytes.copy(copy);
  copy[SQLITE_WRITE_VERSION_OFFSET] = SQLITE_ROLLBACK_VERSION;
  copy[SQLITE_READ_VERSION_OFFSET] = SQLITE_ROLLBACK_VERSION;
  const sqlite = new Database(copy);
  try {
    sqlite.pragma('trusted_schema = OFF');
    sqlite.pragma('foreign_keys = ON');
    return sqlite;
  } catch (error) {
    sqlite.close();
    throw error;
  }
}

function openBackup(bytes: Buffer, migrationsFolder?: string): Database.Database {
  if (!Buffer.isBuffer(bytes) || bytes.length < 2 || bytes[0] !== 0x1f || bytes[1] !== 0x8b) {
    throw new LearningError('请选择微课堂导出的 .weiketang-backup.gz 备份文件', 400);
  }
  if (bytes.length > MAX_BACKUP_UPLOAD_BYTES) throw new LearningError('备份文件不能超过 64 MB', 413);
  let sqlite: Database.Database | undefined;
  try {
    const decoded = gunzipSync(bytes, { maxOutputLength: MAX_BACKUP_DATABASE_BYTES });
    sqlite = databaseFromSnapshot(decoded);
    sqlite.pragma('query_only = ON');
    if ((sqlite.pragma('page_count', { simple: true }) as number) * (sqlite.pragma('page_size', { simple: true }) as number) !== decoded.length) {
      throw new LearningError('备份文件长度与数据库内容不符', 400);
    }
    validateBackup(sqlite, migrationsFolder);
    return sqlite;
  } catch (error) {
    sqlite?.close();
    if (error instanceof LearningError) throw error;
    if (isSizeError(error)) throw new LearningError('备份解压后超过 256 MB，无法导入', 413);
    throw new LearningError('备份文件已损坏或无法读取，请重新选择', 400);
  }
}

function isSizeError(error: unknown): boolean {
  return error instanceof RangeError || (error instanceof Error && 'code' in error && error.code === 'ERR_BUFFER_TOO_LARGE');
}

function identifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

/** 结构与当前程序生成的空库完全一致，拒绝触发器、视图、虚拟表和未知版本。 */
function validateBackup(source: Database.Database, migrationsFolder?: string): void {
  if (source.pragma('application_id', { simple: true }) !== APPLICATION_ID || source.pragma('user_version', { simple: true }) !== BACKUP_VERSION) {
    throw new LearningError('这不是当前版本支持的微课堂完整备份', 400);
  }
  const expected = openDb(':memory:', migrationsFolder);
  try {
    const objects = (sqlite: Database.Database) => sqlite.prepare(
      'SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE name != ? ORDER BY type, name',
    ).all(MANIFEST_TABLE);
    if (JSON.stringify(objects(source)) !== JSON.stringify(objects(expected.$client))) {
      throw new LearningError('备份的数据结构不完整或版本不匹配，请使用相同版本的微课堂导出', 400);
    }
    const history = (sqlite: Database.Database) => sqlite.prepare(`SELECT hash, created_at FROM ${MIGRATIONS_TABLE} ORDER BY created_at`).all();
    if (JSON.stringify(history(source)) !== JSON.stringify(history(expected.$client))) {
      throw new LearningError('备份版本与当前微课堂不匹配', 400);
    }
    const manifest = source.prepare<[string], { type: string; sql: string }>('SELECT type, sql FROM sqlite_schema WHERE name = ?').get(MANIFEST_TABLE);
    if (!manifest || manifest.type !== 'table' || manifest.sql !== MANIFEST_SQL) throw new LearningError('备份说明已损坏', 400);
    const records = source.prepare<[], { id: number; created_at: string }>(`SELECT id, created_at FROM ${MANIFEST_TABLE}`).all();
    if (records.length !== 1 || records[0]!.id !== 1 || !DateText.safeParse(records[0]!.created_at).success) throw new LearningError('备份时间无效', 400);
    if (source.pragma('quick_check', { simple: true }) !== 'ok' || (source.pragma('foreign_key_check') as unknown[]).length > 0) {
      throw new LearningError('备份已损坏或存在缺失的关联记录', 400);
    }
    if (source.prepare('SELECT 1 FROM jobs LIMIT 1').get()) throw new LearningError('备份包含不应恢复的后台任务', 400);
    const allowed = new Set(LEARNING_SETTING_KEYS);
    for (const row of source.prepare<[], { key: string }>('SELECT key FROM app_settings').iterate()) {
      if (!allowed.has(row.key)) throw new LearningError('备份包含模型配置或不支持的设置，不能导入', 400);
    }
    for (const table of TABLES) {
      for (const row of source.prepare<[], Row>(`SELECT * FROM ${identifier(table.name)}`).iterate()) validateRow(table, row);
    }
    validateFirstLessons(source);
    validateKnowledgeStructure(source);
    if (source.prepare('SELECT 1 FROM session_items GROUP BY session_id, position HAVING count(*) > 1 LIMIT 1').get()) {
      throw new LearningError('备份中同一节课程存在重复的内容位置，无法恢复', 400);
    }
  } finally {
    expected.$client.close();
  }
}

function validateRow(table: Definition, row: Row): void {
  for (const column of table.columns) {
    const value = row[column.name];
    let valid = true;
    if (value === null) {
      valid = !column.notNull;
    } else if (column.dataType === 'boolean') {
      valid = value === 0 || value === 1;
    } else if (column.dataType === 'number' || column.dataType === 'date') {
      valid = typeof value === 'number' && Number.isSafeInteger(value);
      if (valid && column.dataType === 'date') valid = Number.isFinite(new Date(value as number).getTime());
    } else if (column.dataType === 'buffer') {
      valid = Buffer.isBuffer(value);
    } else if (column.dataType === 'json') {
      valid = typeof value === 'string' && validJsonField(table.name, column.name, value, row);
    } else {
      valid = typeof value === 'string';
      if (valid && column.enumValues) valid = column.enumValues.includes(value as string);
    }
    if (!valid) {
      const label = table.name === 'items' ? '课程' : table.name === 'app_settings' ? '学习偏好' : table.name === 'memory_states' ? '学习进度' : '学习记录';
      throw new LearningError(`备份中的${label}内容无效`, 400);
    }
  }
  for (const name of table.identity) {
    if (typeof row[name] === 'string' && row[name]!.length === 0) throw new LearningError('备份存在缺少标识的记录', 400);
  }
}

function validJsonField(table: string, column: string, text: string, row: Row): boolean {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return false; }
  const shape = JSON_SHAPES[`${table}.${column}`];
  if (shape) return shape.safeParse(value).success;
  if (table === 'app_settings') {
    if (row.key === 'user_settings') return UserSettingsSchema.partial().strict().safeParse(value).success;
    if (row.key === 'onboarding_seen') return typeof value === 'boolean';
    if (row.key === 'last_topic_revisit') return DateText.safeParse(value).success;
    return false;
  }
  if (table === 'items' && column === 'content') {
    if (!(QUESTION_FORMS as readonly unknown[]).includes(row.question_form)) return false;
    const question = questionSchema(row.question_form as QuestionForm);
    if (row.kind === 'review') return z.object({ question }).safeParse(value).success;
    if (![...EXPLAIN_FORMS, CONTRAST_FORM].includes(row.form as typeof EXPLAIN_FORMS[number])) return false;
    return z.object({ explanation: z.string(), check: question, steps: z.array(z.string()).optional(), predict: z.object({
      scenario: z.string(), options: z.array(z.string()), answerIndex: z.number().int(), reveal: z.string(),
    }).optional() }).safeParse(value).success;
  }
  return value !== null && typeof value === 'object';
}

function validateFirstLessons(sqlite: Database.Database): void {
  if (sqlite.prepare(`SELECT 1 FROM knowledge_points p LEFT JOIN items i ON i.id = p.first_lesson_id
    WHERE p.first_lesson_id IS NOT NULL AND (i.id IS NULL OR i.knowledge_point_id != p.id OR i.kind != 'lesson') LIMIT 1`).get()) {
    throw new LearningError('备份的首讲与知识点对应关系不完整', 400);
  }
}

/** 校验星图层级与学习先后关系；合并两份各自合法的数据也可能形成新的环。 */
function validateKnowledgeStructure(sqlite: Database.Database): void {
  const domains = sqlite.prepare<[], { id: string; parent_id: string | null }>('SELECT id, parent_id FROM domains').all();
  const parents = new Map(domains.map(domain => [domain.id, domain.parent_id]));
  for (const domain of domains) {
    const seen = new Set<string>();
    let current: string | null = domain.id;
    while (current !== null) {
      if (!parents.has(current)) throw new LearningError('备份的领域层级存在缺失', 400);
      if (seen.has(current)) throw new LearningError('备份的领域层级存在循环', 400);
      seen.add(current);
      if (seen.size > MAX_DOMAIN_DEPTH) throw new LearningError(`备份的领域层级超过 ${MAX_DOMAIN_DEPTH} 层`, 400);
      current = parents.get(current)!;
    }
  }
  for (const type of ['prerequisite', 'composition']) {
    const edges = sqlite.prepare<[string], { from_id: string; to_id: string }>('SELECT from_id, to_id FROM relations WHERE type = ?').all(type);
    const incoming = new Map<string, number>();
    const outgoing = new Map<string, string[]>();
    for (const edge of edges) {
      incoming.set(edge.from_id, incoming.get(edge.from_id) ?? 0);
      incoming.set(edge.to_id, (incoming.get(edge.to_id) ?? 0) + 1);
      const next = outgoing.get(edge.from_id) ?? [];
      next.push(edge.to_id);
      outgoing.set(edge.from_id, next);
    }
    const ready = [...incoming].filter(([, count]) => count === 0).map(([id]) => id);
    for (let index = 0; index < ready.length; index++) {
      for (const next of outgoing.get(ready[index]!) ?? []) {
        const count = incoming.get(next)! - 1;
        incoming.set(next, count);
        if (count === 0) ready.push(next);
      }
    }
    if (ready.length !== incoming.size) throw new LearningError('备份中的知识关系存在循环', 400);
  }
}

function dataColumns(table: Definition): string[] {
  return table.columns.map(column => column.name).filter(name => table.name !== 'relations' || name !== 'id');
}

function sourceRows(source: Database.Database, table: Definition): IterableIterator<Row> {
  const distinct = table.name === 'relations' ? 'DISTINCT ' : '';
  return source.prepare<[], Row>(`SELECT ${distinct}${dataColumns(table).map(identifier).join(',')} FROM ${identifier(table.name)}`).iterate();
}

function matchingRecord(target: Database.Database, table: Definition) {
  if (table.name === 'session_items') {
    return target.prepare('SELECT 1 FROM session_items WHERE session_id = ? AND (item_id = ? OR position = ?) LIMIT 1');
  }
  return target.prepare(`SELECT 1 FROM ${identifier(table.name)} WHERE ${table.identity.map(name => `${identifier(name)} = ?`).join(' AND ')} LIMIT 1`);
}

function previewOf(source: Database.Database, target: Database.Database): BackupPreview {
  let records = 0;
  let overwrittenRecords = 0;
  for (const table of TABLES) {
    const existing = matchingRecord(target, table);
    for (const row of sourceRows(source, table)) {
      records++;
      const identity = table.name === 'session_items'
        ? [row.session_id!, row.item_id!, row.position!]
        : table.identity.map(name => row[name]!);
      if (existing.get(...identity)) overwrittenRecords++;
    }
  }
  const count = (name: string) => source.prepare<[], { count: number }>(`SELECT count(*) AS count FROM ${identifier(name)}`).get()!.count;
  return {
    createdAt: source.prepare<[], { created_at: string }>(`SELECT created_at FROM ${MANIFEST_TABLE}`).get()!.created_at,
    topics: count('topics'), knowledgePoints: count('knowledge_points'), courses: count('items'), sessions: count('sessions'),
    attempts: count('attempts'), images: count('illustrations'), records, addedRecords: records - overwrittenRecords, overwrittenRecords,
  };
}

function restoreTable(source: Database.Database, target: Database.Database, table: Definition): void {
  const columns = dataColumns(table);
  const insert = `INSERT INTO ${identifier(table.name)} (${columns.map(identifier).join(',')}) VALUES (${columns.map(() => '?').join(',')})`;
  if (table.name === 'relations') {
    const existing = matchingRecord(target, table);
    const statement = target.prepare(insert);
    for (const row of sourceRows(source, table)) {
      if (!existing.get(...table.identity.map(name => row[name]!))) statement.run(...columns.map(name => row[name]!));
    }
    return;
  }
  const updates = columns.filter(name => !table.identity.includes(name)).map(name => `${identifier(name)} = excluded.${identifier(name)}`);
  const conflict = ` ON CONFLICT (${table.identity.map(identifier).join(',')}) DO UPDATE SET ${updates.join(',')}`;
  const statement = target.prepare(insert + conflict);
  const replacePosition = table.name === 'session_items'
    ? target.prepare('DELETE FROM session_items WHERE session_id = ? AND position = ? AND item_id != ?')
    : null;
  for (const row of sourceRows(source, table)) {
    // 重新生成会更换内容标识，恢复时同一课堂位置仍只放一项；课程和作答本体保留。
    replacePosition?.run(row.session_id!, row.position!, row.item_id!);
    statement.run(...columns.map(name => row[name]!));
  }
}

function assertNoRunningJobs(target: Database.Database): void {
  if (target.prepare("SELECT 1 FROM jobs WHERE status = 'running' LIMIT 1").get()) {
    throw new LearningError('AI 正在生成内容，请等当前任务结束后再导入备份', 409);
  }
}

/** 继续备份中最近的一节；其余课程保留历史，不重放评分或学习进度。 */
function reconcileOpenSession(source: Database.Database, target: Database.Database, now: Date): number {
  const latest = (sqlite: Database.Database) => sqlite.prepare<[], { id: string }>(
    'SELECT id FROM sessions WHERE finished_at IS NULL ORDER BY started_at DESC, id DESC LIMIT 1',
  ).get();
  const active = latest(source) ?? latest(target);
  if (!active) return 0;
  return target.prepare('UPDATE sessions SET finished_at = ? WHERE finished_at IS NULL AND id != ?').run(now.getTime(), active.id).changes;
}

/** 按恢复后的对象重建未完成任务，保留当前独有对象的排队任务。 */
function restorePendingWork(source: Database.Database, target: Database.Database, now: Date): void {
  const ids = (table: string) => new Set(source.prepare<[], { id: string }>(`SELECT id FROM ${identifier(table)}`).all().map(row => row.id));
  const topicIds = ids('topics');
  const pointIds = ids('knowledge_points');
  const imageIds = ids('illustrations');
  const pending = target.prepare<[], { id: number; type: string; payload: string }>("SELECT id, type, payload FROM jobs WHERE status = 'pending'").all();
  const finish = target.prepare("UPDATE jobs SET status = 'done', updated_at = ? WHERE id = ?");
  for (const job of pending) {
    let payload: Record<string, unknown>;
    try { payload = JSON.parse(job.payload) as Record<string, unknown>; } catch { continue; }
    if (!payload || typeof payload !== 'object') continue;
    const affected = (['generate_graph', 'prepare_placement', 'generate_cheatsheet'].includes(job.type) && topicIds.has(payload.topicId as string))
      || (job.type === 'generate_illustration' && imageIds.has(payload.illustrationId as string))
      || (job.type === 'decompose' && pointIds.has(payload.knowledgePointId as string));
    if (affected) finish.run(now.getTime(), job.id);
  }
  const insertJob = target.prepare("INSERT INTO jobs (type, payload, status, tries, created_at, updated_at) VALUES (?, ?, 'pending', 0, ?, ?)");
  const enqueue = (type: string, payload: unknown) => insertJob.run(type, JSON.stringify(payload), now.getTime(), now.getTime());
  for (const topic of source.prepare<[], { id: string; graph_status: string; placement_status: string }>('SELECT id, graph_status, placement_status FROM topics').all()) {
    if (topic.graph_status === 'pending') {
      // 备份时尚未生成、当前却已有完整知识点时，沿用合并后留下的知识结构。
      const hasGraph = target.prepare('SELECT 1 FROM knowledge_points WHERE topic_id = ? LIMIT 1').get(topic.id);
      if (hasGraph) target.prepare("UPDATE topics SET graph_status = 'ready' WHERE id = ?").run(topic.id);
      else enqueue('generate_graph', { topicId: topic.id });
    }
    if (topic.placement_status === 'preparing') enqueue('prepare_placement', { topicId: topic.id });
  }
  for (const image of source.prepare<[], { id: string }>("SELECT id FROM illustrations WHERE status = 'pending'").all()) {
    enqueue('generate_illustration', { illustrationId: image.id });
  }
  for (const sheet of source.prepare<[], { topic_id: string }>("SELECT topic_id FROM topic_cheatsheets WHERE status = 'pending'").all()) {
    enqueue('generate_cheatsheet', { topicId: sheet.topic_id });
  }
  for (const state of source.prepare<[number], { knowledge_point_id: string }>(
    "SELECT knowledge_point_id FROM memory_states WHERE decomposed_at IS NULL AND fail_streak >= ? AND stage IN ('understand','recall')",
  ).all(DECOMPOSE_FAIL_STREAK)) enqueue('decompose', { knowledgePointId: state.knowledge_point_id });
  // 旧版速查表没有可续跑的生成入口，保留内容并明确标记失败，避免永久停在生成中。
  const legacy = source.prepare<[], { id: string }>("SELECT id FROM cheatsheets WHERE status = 'pending'").all();
  for (const sheet of legacy) target.prepare("UPDATE cheatsheets SET status = 'failed' WHERE id = ?").run(sheet.id);
  if (topicIds.size > 0) {
    for (const type of ['fill_pool', 'classify_domains']) {
      if (!target.prepare("SELECT 1 FROM jobs WHERE type = ? AND status = 'pending' LIMIT 1").get(type)) enqueue(type, { now: now.toISOString() });
    }
  }
}
