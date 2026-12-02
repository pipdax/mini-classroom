import { describe, expect, it } from 'vitest';
import { createPreferences } from '../../src/server/preferences';
import { jobs } from '../../src/store/schema';
import { createHarness } from '../fixtures/harness';

describe('首次使用教程的展示状态', () => {
  it('新用户需要引导，仅读取状态不会把教程标成已看过', async () => {
    const { call } = createHarness();
    for (let count = 0; count < 2; count += 1) {
      expect(await call('GET', '/api/onboarding')).toEqual({ status: 200, body: { seen: false } });
    }
  });

  it('完成或跳过后持久保存，多次关闭安全且不改变学习设置或生成课程', async () => {
    const { call, db, calls } = createHarness();
    const settings = (await call('GET', '/api/settings')).body;
    for (let count = 0; count < 2; count += 1) {
      expect(await call('POST', '/api/onboarding/dismiss')).toEqual({ status: 200, body: { seen: true } });
    }
    expect((await call('GET', '/api/onboarding')).body).toEqual({ seen: true });
    expect(createPreferences({ db, env: {} }).getOnboarding()).toEqual({ seen: true });
    expect((await call('GET', '/api/settings')).body).toEqual(settings);
    expect(db.select().from(jobs).all()).toEqual([]);
    expect(calls).toEqual([]);
  });
});
