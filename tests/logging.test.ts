import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createLogging, describeLogError, type Logging } from '../src/logging';
import { LOG_LEVELS, LOG_PREVIEW_LIMIT, MAX_LOG_ENTRIES } from '../src/shared/logging';
import { openDb, type Db } from '../src/store/db';

const now = new Date('2026-12-10T08:00:00Z');
const resources: { db: Db; logging: Logging }[] = [];
const directories: string[] = [];

function setup() {
  const db = openDb(':memory:');
  const logging = createLogging(db);
  resources.push({ db, logging });
  return { db, logging };
}

afterEach(() => {
  for (const { db, logging } of resources.splice(0)) {
    logging.close();
    if (db.$client.open) db.$client.close();
  }
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe('本机运行日志', () => {
  it('默认不记录，关闭后停止写入并保留已有记录', () => {
    const { logging } = setup();
    expect(logging.getSettings()).toEqual({ enabled: false, level: 'info' });
    logging.write({ level: 'error', source: 'app', message: '关闭期间的错误' }, now);
    expect(logging.preview().entries).toEqual([]);
    logging.updateSettings({ enabled: true }, now);
    logging.write({ level: 'error', source: 'app', message: '开启期间的错误' }, now);
    const recorded = logging.preview();
    logging.updateSettings({ enabled: false }, now);
    logging.write({ level: 'error', source: 'app', message: '关闭后的错误' }, now);
    expect(logging.preview()).toEqual(recorded);
    logging.updateSettings({ enabled: true }, now);
    expect(logging.preview().entries.some(entry => entry.message === '开启期间的错误')).toBe(true);
  });

  it.each([
    ['debug', ['debug', 'info', 'warn', 'error']],
    ['info', ['info', 'warn', 'error']],
    ['warn', ['warn', 'error']],
    ['error', ['error']],
  ] as const)('最低级别 %s 只记录该级别及以上', (level, expected) => {
    const { logging } = setup();
    logging.updateSettings({ enabled: true, level }, now);
    for (const candidate of LOG_LEVELS) logging.write({ level: candidate, source: 'jobs', message: `业务事件 ${candidate}` }, now);
    const events = logging.preview().entries.filter(entry => entry.source === 'jobs').reverse();
    expect(events.map(entry => entry.level)).toEqual(expected);
  });

  it('级别筛选精确匹配并在限制条数之前执行，不修改记录偏好', () => {
    const { logging } = setup();
    logging.updateSettings({ enabled: true, level: 'debug' }, now);
    logging.write({ level: 'error', source: 'app', message: '较早的重要错误' }, now);
    for (let index = 0; index < LOG_PREVIEW_LIMIT + 5; index++) {
      logging.write({ level: 'info', source: 'app', message: `事件 ${index}` }, now);
    }
    expect(logging.preview().entries).toHaveLength(LOG_PREVIEW_LIMIT);
    expect(logging.preview('error')).toMatchObject({ entries: [{ level: 'error', message: '较早的重要错误' }], matched: 1 });
    expect(logging.preview('warn').entries).toEqual([]);
    expect(logging.getSettings()).toEqual({ enabled: true, level: 'debug' });
  });

  it('只保留最近的有限条记录，同一时间发生的记录仍按写入顺序倒序排列', () => {
    const { logging } = setup();
    logging.updateSettings({ enabled: true, level: 'warn' }, now);
    logging.write({ level: 'warn', source: 'app', message: '应被淘汰的旧事件' }, now);
    for (let index = 0; index < MAX_LOG_ENTRIES + 10; index++) {
      logging.write({ level: 'error', source: 'app', message: `事件 ${index}` }, now);
    }
    const preview = logging.preview();
    expect(preview.retained).toBe(MAX_LOG_ENTRIES);
    expect(preview.matched).toBe(MAX_LOG_ENTRIES);
    expect(preview.entries[0]).toMatchObject({ message: `事件 ${MAX_LOG_ENTRIES + 9}`, createdAt: now.toISOString() });
    expect(preview.entries[1]!.id).toBeLessThan(preview.entries[0]!.id);
    expect(logging.preview('warn').entries).toEqual([]);
  });

  it('重启后保留偏好和日志，日志不写入学习数据库', () => {
    const directory = mkdtempSync(join(tmpdir(), 'mini-classroom-logging-'));
    directories.push(directory);
    const dbPath = join(directory, 'learning.sqlite');
    const logPath = join(directory, 'runtime.sqlite');
    const db = openDb(dbPath);
    const logging = createLogging(db, logPath);
    try {
      logging.updateSettings({ enabled: true, level: 'warn' }, now);
      logging.write({ level: 'warn', source: 'ai', message: '持久化事件' }, now);
      expect(db.$client.prepare("SELECT name FROM sqlite_master WHERE name IN ('logs', 'runtime_logs')").all()).toEqual([]);
    } finally {
      logging.close();
      db.$client.close();
    }
    const reopened = openDb(dbPath);
    const restarted = createLogging(reopened, logPath);
    resources.push({ db: reopened, logging: restarted });
    expect(restarted.getSettings()).toEqual({ enabled: true, level: 'warn' });
    expect(restarted.preview().entries).toMatchObject([{ message: '持久化事件', level: 'warn' }]);
  });

  it('写入失败不打断业务，预览明确报告日志不可写', () => {
    const { db, logging } = setup();
    logging.updateSettings({ enabled: true }, now);
    logging.close();
    expect(() => logging.write({ level: 'error', source: 'app', message: '不可写时的事件' }, now)).not.toThrow();
    expect(() => logging.preview()).toThrow('日志写入失败');
    expect(db.$client.open).toBe(true);
  });

  it.each([true, false])('清除覆盖所有级别且不改变记录偏好（记录开关：%s）', enabled => {
    const { logging } = setup();
    logging.updateSettings({ enabled: true, level: 'debug' }, now);
    for (const level of LOG_LEVELS) logging.write({ level, source: 'app', message: `待清除事件 ${level}` }, now);
    for (let index = 0; index < LOG_PREVIEW_LIMIT; index++) logging.write({ level: 'info', source: 'app', message: `其他历史事件 ${index}` }, now);
    logging.updateSettings({ enabled }, now);
    const before = logging.preview();
    expect(before.retained).toBeGreaterThan(before.entries.length);
    const settings = logging.getSettings();
    expect(logging.clear()).toEqual({ deleted: before.retained });
    expect(logging.preview()).toEqual({ entries: [], matched: 0, retained: 0 });
    expect(logging.getSettings()).toEqual(settings);
    expect(logging.clear()).toEqual({ deleted: 0 });
    logging.write({ level: 'error', source: 'app', message: '清除后的新事件' }, now);
    expect(logging.preview().entries).toHaveLength(enabled ? 1 : 0);
  });
});

describe('日志错误诊断', () => {
  it('保留状态码和网络故障，不记录错误正文、响应正文、请求头和原因正文', () => {
    const secret = 'private-key-and-prompt';
    const error = Object.assign(new Error(secret, { cause: Object.assign(new Error(secret), { code: 'ECONNRESET' }) }), {
      statusCode: 401, responseBody: secret, requestHeaders: { Authorization: secret },
    });
    const message = describeLogError(error);
    expect(message).toContain('HTTP 401');
    expect(message).toContain('ECONNRESET');
    expect(message).not.toContain(secret);
    error.name = secret;
    expect(describeLogError(error)).not.toContain(secret);
    expect(describeLogError(secret)).toBe('未知错误');
  });
});
