import { MAX_BACKUP_UPLOAD_BYTES, type BackupPreview, type BackupRestoreResult } from '../shared/backup';

/** 将服务端错误转换成可直接展示的提示，不把文件内容当作 JSON 消息。 */
async function requireSuccess(response: Response): Promise<void> {
  if (response.ok) return;
  const result = await response.json().catch(() => ({})) as { error?: string };
  throw new Error(result.error ?? `请求失败（${response.status}）`);
}

async function upload<T>(path: string, file: Blob): Promise<T> {
  if (file.size === 0) throw new Error('这个备份文件是空的，请重新选择。');
  if (file.size > MAX_BACKUP_UPLOAD_BYTES) throw new Error('备份文件超过 64 MB，无法导入。');
  const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file });
  await requireSuccess(response);
  return response.json() as Promise<T>;
}

export const backupApi = {
  async download(): Promise<{ filename: string; data: Blob }> {
    const response = await fetch('/api/backups/download');
    await requireSuccess(response);
    const disposition = response.headers.get('Content-Disposition') ?? '';
    const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1];
    let filename = '微课堂备份.weiketang-backup.gz';
    if (encoded) {
      try { filename = decodeURIComponent(encoded); } catch { /* 缺失或无效的文件名使用默认名称。 */ }
    }
    filename = filename.replace(/[\\/\u0000-\u001f]/g, '-');
    return { filename, data: await response.blob() };
  },
  preview: (file: Blob) => upload<BackupPreview>('/api/backups/preview', file),
  restore: (file: Blob) => upload<BackupRestoreResult>('/api/backups/restore', file),
};
