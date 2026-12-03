import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_BACKUP_UPLOAD_BYTES, type BackupPreview } from '../../src/shared/backup';
import { backupApi } from '../../src/web/backup-api';
import { BackupPanel, BackupSummary } from '../../src/web/screens/BackupPanel';

afterEach(() => vi.unstubAllGlobals());

describe('个人备份界面', () => {
  it('提供一键打包下载和恢复入口，说明覆盖规则与实际备份范围', () => {
    const html = renderToStaticMarkup(createElement(BackupPanel, { onRestored: vi.fn() }));
    expect(html).toContain('打包并下载备份');
    expect(html).toContain('从备份恢复');
    expect(html).toContain('当前独有的记录保留');
    expect(html).toContain('同名但不同的主题仍分别保留');
    expect(html).toContain('作答和讨论记录');
    expect(html).toContain('模型连接设置和 API 密钥不包含在内');
    expect(html).toContain('type="file"');
    expect(html).not.toContain('导入并覆盖相同记录');
  });

  it('预览如实展示备份数量与覆盖数量，空数据不虚增', () => {
    const preview: BackupPreview = {
      createdAt: '2026-12-03T02:00:00Z', topics: 1, knowledgePoints: 8, courses: 3,
      sessions: 2, attempts: 3, images: 0, records: 20, addedRecords: 7, overwrittenRecords: 13,
    };
    const html = renderToStaticMarkup(createElement(BackupSummary, { preview }));
    expect(html).toContain('1 个主题');
    expect(html).toContain('0 张配图');
    expect(html).toContain('新增 7 条记录');
    expect(html).toContain('覆盖 13 条已有记录');
  });
});

describe('压缩备份的文件传输', () => {
  it('下载保持二进制原样，并使用服务端给出的备份文件名', async () => {
    const bytes = new Uint8Array([0x1f, 0x8b, 0x00, 0xff, 0x80]);
    const filename = '微课堂备份.weiketang-backup.gz';
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(bytes, {
      headers: { 'Content-Type': 'application/gzip', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}` },
    })));
    const downloaded = await backupApi.download();
    expect(downloaded.filename).toBe(filename);
    expect(new Uint8Array(await downloaded.data.arrayBuffer())).toEqual(bytes);
  });

  it('恢复上传原始文件，避免将压缩数据转换成 JSON 或字符串', async () => {
    const file = new Blob([new Uint8Array([0x1f, 0x8b, 0, 0xff])]);
    const fetch = vi.fn().mockResolvedValue(Response.json({ topics: 1 }));
    vi.stubGlobal('fetch', fetch);
    await expect(backupApi.restore(file)).resolves.toEqual({ topics: 1 });
    const [path, request] = fetch.mock.calls[0]!;
    expect(path).toBe('/api/backups/restore');
    expect(request.body).toBe(file);
    expect(request.headers['Content-Type']).toBe('application/octet-stream');
  });

  it('空文件和过大文件在上传前被拒绝', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    await expect(backupApi.preview(new Blob([]))).rejects.toThrow('空的');
    const oversized = new Blob(['x']);
    Object.defineProperty(oversized, 'size', { value: MAX_BACKUP_UPLOAD_BYTES + 1 });
    await expect(backupApi.preview(oversized)).rejects.toThrow('64 MB');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('服务端拒绝恢复时展示原因，不当作导入成功', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ error: '当前还有内容正在生成' }, { status: 409 })));
    await expect(backupApi.restore(new Blob(['backup']))).rejects.toThrow('当前还有内容正在生成');
  });
});
