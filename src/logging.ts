import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';
import { readState, writeState } from './settings';
import {
  DEFAULT_LOGGING_SETTINGS, LOG_LEVELS, LOG_PREVIEW_LIMIT, LoggingSettingsSchema, MAX_LOG_ENTRIES,
  type LogEntry, type LogLevel, type LogPreview, type LoggingSettings, type LogWriter,
} from './shared/logging';
import type { Executor } from './store/db';

const LOGGING_SETTINGS_KEY = 'logging_settings';
const MAX_MESSAGE_LENGTH = 2000;
const ERROR_LABELS = new Map([
  ['Error', '运行错误'], ['TypeError', '类型或网络请求错误'], ['SyntaxError', '数据解析失败'],
  ['AiOutputError', '模型返回内容格式不符合要求'], ['AI_APICallError', '模型接口调用失败'],
  ['AI_RetryError', '模型接口重试失败'], ['AI_NoObjectGeneratedError', '模型回复格式不正确'],
  ['ZodError', '配置或数据格式不正确'], ['SqliteError', '本机数据读写失败'],
  ['AbortError', '请求已取消'], ['TimeoutError', '请求超时'],
]);
const NETWORK_ERROR_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT']);

/** 读取本机日志偏好，独立于学习偏好和学习备份。 */
export function readLoggingSettings(db: Executor): LoggingSettings {
  const saved = LoggingSettingsSchema.partial().safeParse(readState(db, LOGGING_SETTINGS_KEY));
  return { ...DEFAULT_LOGGING_SETTINGS, ...(saved.success ? saved.data : {}) };
}

/**
 * 提取可安全记录的错误诊断，避免供应商错误正文带出密钥、提示词或回复。
 *
 * Args:
 *   error: 请求或后台任务捕获的错误。
 *
 * Returns:
 *   错误类型、状态码及已知网络故障，不包含错误正文和调用参数。
 */
export function describeLogError(error: unknown): string {
  if (!(error instanceof Error)) return '未知错误';
  const parts = [ERROR_LABELS.get(error.name) ?? '运行错误'];
  const status = 'statusCode' in error ? error.statusCode : 'status' in error ? error.status : undefined;
  if (typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599) parts.push(`HTTP ${status}`);
  const code = 'code' in error ? error.code : undefined;
  if (typeof code === 'string' && NETWORK_ERROR_CODES.has(code)) parts.push(code);
  if (error.cause instanceof Error && error.cause !== error) {
    const cause = error.cause;
    const causeCode = 'code' in cause ? cause.code : undefined;
    if (typeof causeCode === 'string' && NETWORK_ERROR_CODES.has(causeCode)) parts.push(causeCode);
  }
  return parts.join(' · ');
}

/**
 * 创建本机日志服务，独立存储以保留学习备份的数据结构。
 *
 * Args:
 *   db: 保存日志开关和级别的应用数据库。
 *   path: 独立日志数据库位置，测试默认使用内存。
 *
 * Returns:
 *   配置、写入、预览和关闭方法；调用方负责关闭日志数据库。
 */
export function createLogging(db: Executor, path = ':memory:') {
  let store: Database.Database | undefined;
  let closed = false;
  let writeError = '';

  function storage(): Database.Database {
    if (closed) throw new Error('日志服务已关闭');
    if (store) return store;
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    const opened = new Database(path);
    try {
      opened.pragma('journal_mode = WAL');
      opened.exec(`CREATE TABLE IF NOT EXISTS logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        createdAt TEXT NOT NULL, level TEXT NOT NULL, source TEXT NOT NULL, message TEXT NOT NULL
      )`);
      store = opened;
      return opened;
    } catch (error) {
      opened.close();
      throw error;
    }
  }

  /** 只接收固定事件文案；请求正文、原始 URL 和模型回复不得传入。 */
  const write: LogWriter = (entry, now = new Date()) => {
    try {
      const settings = readLoggingSettings(db);
      if (!settings.enabled || LOG_LEVELS.indexOf(entry.level) < LOG_LEVELS.indexOf(settings.level)) return;
      const sqlite = storage();
      sqlite.transaction(() => {
        sqlite.prepare('INSERT INTO logs (createdAt, level, source, message) VALUES (?, ?, ?, ?)')
          .run(now.toISOString(), entry.level, entry.source, entry.message.slice(0, MAX_MESSAGE_LENGTH));
        sqlite.prepare('DELETE FROM logs WHERE id < (SELECT id FROM logs ORDER BY id DESC LIMIT 1 OFFSET ?)').run(MAX_LOG_ENTRIES - 1);
      })();
      writeError = '';
    } catch {
      // 写日志失败不能打断学习；预览页提示用户检查本机存储。
      writeError = '日志写入失败，请检查本机存储空间和数据目录权限。';
    }
  };

  function updateSettings(patch: Partial<LoggingSettings>, now: Date): LoggingSettings {
    const next = LoggingSettingsSchema.parse({ ...readLoggingSettings(db), ...patch });
    writeState(db, LOGGING_SETTINGS_KEY, next, now);
    write({ level: 'info', source: 'app', message: `日志记录已开启，最低记录级别为 ${next.level.toUpperCase()}` }, now);
    return next;
  }

  function preview(level?: LogLevel): LogPreview {
    if (writeError) throw new Error(writeError);
    const sqlite = storage();
    const filter = level ? ' WHERE level = ?' : '';
    const args = level ? [level] : [];
    const entries = sqlite.prepare(`SELECT * FROM logs${filter} ORDER BY id DESC LIMIT ?`).all(...args, LOG_PREVIEW_LIMIT) as LogEntry[];
    const matched = sqlite.prepare(`SELECT count(*) AS value FROM logs${filter}`).get(...args) as { value: number };
    const retained = sqlite.prepare('SELECT count(*) AS value FROM logs').get() as { value: number };
    return { entries, matched: matched.value, retained: retained.value };
  }

  /** 清除所有级别的已保存日志，保留记录开关和级别，后续事件仍按偏好记录。 */
  function clear(): { deleted: number } {
    const deleted = storage().prepare('DELETE FROM logs').run().changes;
    writeError = '';
    return { deleted };
  }

  function close(): void {
    closed = true;
    store?.close();
    store = undefined;
  }

  return { getSettings: () => readLoggingSettings(db), updateSettings, preview, clear, write, close };
}

export type Logging = ReturnType<typeof createLogging>;
