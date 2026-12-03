/** 备份文件上传上限；解压后的数据库另受独立限制。 */
export const MAX_BACKUP_UPLOAD_BYTES = 64 * 1024 * 1024;
export const MAX_BACKUP_DATABASE_BYTES = 256 * 1024 * 1024;

export interface BackupPreview {
  createdAt: string;
  topics: number;
  knowledgePoints: number;
  courses: number;
  sessions: number;
  attempts: number;
  images: number;
  records: number;
  addedRecords: number;
  overwrittenRecords: number;
}

export interface BackupRestoreResult extends BackupPreview {
  restoredAt: string;
  archivedSessions: number;
}
