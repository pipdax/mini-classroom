import { afterEach, describe, expect, it, vi } from 'vitest';
import { gunzipSync } from 'node:zlib';
import { createHarness, DAY1 } from '../fixtures/harness';

const harnesses: ReturnType<typeof createHarness>[] = [];
function setup(...args: Parameters<typeof createHarness>) {
  const harness = createHarness(...args);
  harnesses.push(harness);
  return harness;
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const harness of harnesses.splice(0)) {
    harness.services.logging.close();
    harness.db.$client.close();
  }
});

describe('设置日志接口与实际运行事件', () => {
  it('独立保存日志设置，不触发备课；非法级别和非布尔开关被拒绝', async () => {
    const { call, db } = setup();
    expect((await call('GET', '/api/settings/logging')).body).toEqual({ enabled: false, level: 'info' });
    expect((await call('PUT', '/api/settings/logging', { enabled: true, level: 'debug' })).body).toEqual({ enabled: true, level: 'debug' });
    expect(db.$client.prepare('SELECT count(*) AS count FROM jobs').get()).toEqual({ count: 0 });
    for (const patch of [{ level: 'trace' }, { enabled: 'false' }, { enabled: null }, { unexpected: 1 }]) {
      expect((await call('PUT', '/api/settings/logging', patch)).status).toBe(400);
    }
    expect((await call('GET', '/api/logs?level=trace')).status).toBe(400);
    expect((await call('GET', '/api/settings/logging')).body).toEqual({ enabled: true, level: 'debug' });
  });

  it('预览和健康检查不制造新日志，关闭记录后请求不再写入', async () => {
    const { call } = setup();
    await call('PUT', '/api/settings/logging', { enabled: true, level: 'debug' });
    const initial = (await call('GET', '/api/logs')).body;
    await call('GET', '/api/health');
    await call('GET', '/api/settings/logging');
    expect((await call('GET', '/api/logs')).body).toEqual(initial);
    await call('GET', '/api/topics');
    expect((await call('GET', '/api/logs?level=debug')).body.entries).toMatchObject([{ level: 'debug', source: 'http' }]);
    await call('PUT', '/api/settings/logging', { enabled: false });
    const stopped = (await call('GET', '/api/logs')).body;
    await call('GET', '/api/topics');
    await call('POST', '/api/topics', { title: '' });
    expect((await call('GET', '/api/logs')).body).toEqual(stopped);
  });

  it('请求失败会分级记录，不泄漏参数、请求头、正文或供应商错误原文', async () => {
    const { app, call, services } = setup();
    await call('PUT', '/api/settings/logging', { enabled: true, level: 'debug' });
    const secret = 'sensitive-content-123';
    await app.request(`/api/topics/${secret}?token=${secret}`, {
      method: 'DELETE', headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ secret }),
    });
    vi.spyOn(services.learning, 'listTopics').mockImplementation(() => { throw Object.assign(new Error(secret), { statusCode: 401 }); });
    expect((await call('GET', '/api/topics')).status).toBe(500);
    const errors = (await call('GET', '/api/logs?level=error')).body.entries;
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('HTTP 401');
    expect(errors[0].message).toContain('500');
    const warnings = (await call('GET', '/api/logs?level=warn')).body.entries;
    expect(warnings).toHaveLength(1);
    expect(warnings[0].message).toContain('/api/topics/:id');
    expect(JSON.stringify((await call('GET', '/api/logs')).body)).not.toContain(secret);
  });

  it('后台任务重试可预览，内容生成失败和正常完成分别有记录', async () => {
    const { call, worker } = setup({ networkFailures: { knowledge_graph: 1 } });
    await call('PUT', '/api/settings/logging', { enabled: true, level: 'debug' });
    await call('POST', '/api/topics', { title: '不应进入日志的私密主题' });
    await worker.runUntilIdle();
    const warnings = (await call('GET', '/api/logs?level=warn')).body.entries;
    expect(warnings.some((entry: { source: string; message: string }) => entry.source === 'jobs' && entry.message.includes('将重试'))).toBe(true);
    const entries = (await call('GET', '/api/logs')).body.entries;
    expect(entries.some((entry: { level: string; message: string }) => entry.level === 'info' && entry.message.includes('generate_graph'))).toBe(true);
    expect(JSON.stringify(entries)).not.toContain('不应进入日志的私密主题');
  });

  it('学习备份排除日志与日志偏好，恢复备份不覆盖本机日志设置', async () => {
    const { call, services } = setup();
    await call('PUT', '/api/settings/logging', { enabled: true, level: 'debug' });
    services.logging.write({ level: 'error', source: 'app', message: '仅在本机保留的诊断事件' }, DAY1);
    const backup = services.backups.exportBackup(DAY1);
    const bytes = gunzipSync(backup.data);
    expect(bytes.includes(Buffer.from('仅在本机保留的诊断事件'))).toBe(false);
    expect(bytes.includes(Buffer.from('logging_settings'))).toBe(false);
    services.backups.restoreBackup(backup.data, DAY1);
    expect(services.logging.getSettings()).toEqual({ enabled: true, level: 'debug' });
    expect(services.logging.preview('error').entries).toMatchObject([{ message: '仅在本机保留的诊断事件' }]);
  });

  it('清除全部日志后不会因清除请求产生新日志，保留原记录偏好', async () => {
    const { call, services } = setup();
    await call('PUT', '/api/settings/logging', { enabled: true, level: 'debug' });
    services.logging.write({ level: 'warn', source: 'app', message: '警告事件' }, DAY1);
    services.logging.write({ level: 'error', source: 'app', message: '错误事件' }, DAY1);
    const before = (await call('GET', '/api/logs')).body;
    expect(await call('DELETE', '/api/logs')).toEqual({ status: 200, body: { deleted: before.retained } });
    expect((await call('GET', '/api/logs')).body).toEqual({ entries: [], matched: 0, retained: 0 });
    expect((await call('GET', '/api/settings/logging')).body).toEqual({ enabled: true, level: 'debug' });
    expect(await call('DELETE', '/api/logs')).toEqual({ status: 200, body: { deleted: 0 } });
  });

  it('清除失败时返回可重试的错误，保留之前的日志', async () => {
    const { call, services } = setup();
    await call('PUT', '/api/settings/logging', { enabled: true });
    services.logging.write({ level: 'warn', source: 'app', message: '需要保留的原日志' }, DAY1);
    vi.spyOn(services.logging, 'clear').mockImplementation(() => { throw new Error('存储不可写'); });
    expect(await call('DELETE', '/api/logs')).toEqual({ status: 503, body: { error: '日志清除失败，请检查本机存储空间和数据目录权限后重试。' } });
    expect((await call('GET', '/api/logs?level=warn')).body.entries).toMatchObject([{ message: '需要保留的原日志' }]);
  });
});
