import type { ItemPurpose, Stage } from './api';
import type { ReviewIntensity } from '../domain/review';

export const REVIEW_INTENSITY_LABEL: Record<ReviewIntensity, string> = {
  none: '不复习',
  low: '低 · 轻量巩固',
  high: '高 · 持续巩固',
};

export const REVIEW_INTENSITY_DESCRIPTION: Record<ReviewIntensity, string> = {
  none: '保留新知识的讲解和当场小题，未学懂的内容会继续讲解；学过后不再自动安排复习或抽查。认知地图保留实际掌握阶段，知识点可能一直停留在回忆等阶段，不会自动变成熟练。',
  low: '首次选择题答对并自评轻松后，不再自动复习。有过困难或仅达到良好的内容，连续两次在不同日期答对且最后一次轻松后，完成轻量巩固。小题和常规复习使用选择题，遇到误解会先重新讲清楚。',
  high: '按掌握情况持续安排间隔复习：轻松内容的间隔逐渐拉长，需要巩固的内容继续确认，使用选择题及你开启的其他形式检验。只用选择题时，应用阶段检验情境判断。',
};

/** 掌握阶段，按阶梯顺序 */
export const STAGES: Stage[] = ['unlearned', 'inferred', 'understand', 'recall', 'apply', 'retain'];

export const STAGE_LABEL: Record<Stage, string> = {
  unlearned: '未学',
  inferred: '推断掌握',
  understand: '理解',
  recall: '回忆',
  apply: '应用',
  retain: '保持',
};

export const PURPOSE_LABEL: Record<ItemPurpose, string> = {
  new: '新学',
  advance: '重讲',
  contrast: '对比讲解',
  review: '复习',
  spot_check: '抽查',
};

export const ERROR_LABEL = { misconception: '误解', forgetting: '遗忘' } as const;
export const RATING_LABEL = { hard: '困难', good: '良好', easy: '轻松' } as const;
export const PRIORITY_LABEL: Record<number, string> = { 1: '低', 2: '中', 3: '高' };

export const OPTION_LETTERS = ['A', 'B', 'C', 'D', 'E'];

/** "10月20日 周二" */
export function formatDay(day: string): string {
  return new Date(`${day}T00:00:00`).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'short' });
}

/** "10/28 14:37" */
export function formatTime(iso: string): string {
  return new Date(iso).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/** 距现在多久之后："3 天后""今天" */
export function relativeDue(iso: string, now = new Date()): string {
  const days = Math.round((new Date(iso).getTime() - now.getTime()) / (24 * 3600 * 1000));
  if (days <= 0) return '已到期';
  if (days === 1) return '明天';
  return `${days} 天后`;
}
