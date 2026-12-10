import { z } from 'zod';

export const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const;
export type LogLevel = typeof LOG_LEVELS[number];
export const LOG_LEVEL_LABELS: Record<LogLevel, string> = {
  debug: 'DEBUG · 调试', info: 'INFO · 信息', warn: 'WARN · 警告', error: 'ERROR · 错误',
};
export const LOG_SOURCES = ['app', 'http', 'jobs', 'ai'] as const;
export const LOG_SOURCE_LABELS: Record<typeof LOG_SOURCES[number], string> = {
  app: '应用', http: '服务请求', jobs: '后台任务', ai: '模型调用',
};
export const MAX_LOG_ENTRIES = 1000;
export const LOG_PREVIEW_LIMIT = 200;

export const LoggingSettingsSchema = z.object({ enabled: z.boolean(), level: z.enum(LOG_LEVELS) });
export type LoggingSettings = z.infer<typeof LoggingSettingsSchema>;
export const DEFAULT_LOGGING_SETTINGS: LoggingSettings = { enabled: false, level: 'info' };

export interface LogEntry {
  id: number;
  createdAt: string;
  level: LogLevel;
  source: typeof LOG_SOURCES[number];
  message: string;
}

export type LogEvent = Pick<LogEntry, 'level' | 'source' | 'message'>;
export type LogWriter = (entry: LogEvent, now?: Date) => void;

export interface LogPreview {
  entries: LogEntry[];
  matched: number;
  retained: number;
}
