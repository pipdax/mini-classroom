import type { Route } from './router';

export interface TourStep {
  route: Route;
  /** 欢迎卡片不指向具体功能，使用 null 居中展示。 */
  target: string | null;
  title: string;
  description: string;
}

export const TOUR_STEPS: readonly TourStep[] = [
  {
    route: { name: 'home' }, target: null,
    title: '欢迎来到微课堂',
    description: '从一个想学的问题开始，用一节节短课配合练习与复习，逐步积累自己的知识。接下来带你认识主要功能和学习设置；随时可以退出，也能从首页右上角的问号重新打开教程。',
  },
  {
    route: { name: 'settings' }, target: 'settings',
    title: '先配置好 AI 模型',
    description: '开始学习前，在这里填写模型服务信息并测试连接。文本模型负责讲解、出题和批改；图像模型可按需配置。',
  },
  {
    route: { name: 'home' }, target: 'new-topic',
    title: '从一个想学的问题开始',
    description: '输入想学的领域或想解决的问题，也可以粘贴图片。先和 AI 聊清目标，确认主题后做一次简短摸底，再从适合你的起点开始学。',
  },
  {
    route: { name: 'home' }, target: 'learning',
    title: '有空就学一小节',
    description: '内容准备好后，从这里开始学习。每节会结合到期复习和新内容安排；中途离开也可以继续上次未完成的一节。',
  },
  {
    route: { name: 'today' }, target: 'today',
    title: '查看今天的安排',
    description: '在「今天」查看下一节内容、预计用时和今天的学习记录，也可以补充这次想学的内容，再开始新一节。',
  },
  {
    route: { name: 'history' }, target: 'history',
    title: '按日历回看历史课程',
    description: '选择日期，回看当天打开过的微课堂、讲解和作答记录。没答完的内容也能找到，还可以按学习主题筛选。',
  },
  {
    route: { name: 'map' }, target: 'map',
    title: '知道自己掌握了什么',
    description: '「认知地图」展示知识点和掌握情况。打开知识点可查看作答记录；忘记的内容，可以安排重新学习。',
  },
  {
    route: { name: 'starmap' }, target: 'starmap',
    title: '把知识连成一张星图',
    description: '「认知星图」把不同领域和知识点放进一张可探索的地图。拖动、缩放或点选节点，查看知识之间的联系。',
  },
  {
    route: { name: 'library' }, target: 'library',
    title: '整理成速查表，随时翻阅',
    description: '每个主题的速查表会随学习自动补充。你还可以导出内容、分享主题学习包，或备份自己的学习数据。',
  },
  {
    route: { name: 'personalization', tab: 'learning' }, target: 'personalization',
    title: '让课堂更适合自己',
    description: '在「课堂学习」调整学习安排和内容形式；「个性化提示词」可以调整教程与配图的表达方式。接下来看看三个常用设置。',
  },
  {
    route: { name: 'personalization', tab: 'learning' }, target: 'learning-pace',
    title: '安排每节的学习量',
    description: '选择一节学多久、最多引入几个新知识点。到期复习较多时，新学会自动减少；出现复习积压时，会先暂停新学。',
  },
  {
    route: { name: 'personalization', tab: 'learning' }, target: 'review-intensity',
    title: '选择合适的复习强度',
    description: '可选不复习、低（轻量巩固）或高（持续巩固）。默认从下一节生效，仅影响跟随全局设置的主题；勾选「同时修改本次课程」可调整本节未答内容。',
  },
  {
    route: { name: 'personalization', tab: 'learning' }, target: 'form-preferences',
    title: '选择更顺手的内容形式',
    description: '喜欢的讲解形式可设为「多用」，不想要的可选「不出」。选择题始终保留，简答和修正等其他检验形式都可关闭；高复习强度的主题会搭配已开启的形式。',
  },
  {
    route: { name: 'home' }, target: 'help',
    title: '随时回来再看一遍',
    description: '首页右上角的问号会一直保留。想回顾功能时，点这里重新打开教程。现在可以配置模型，添加第一个学习主题了。',
  },
];

export interface TourRect { left: number; top: number; width: number; height: number }
interface Size { width: number; height: number }

/** 以问号中心为收拢落点，起始圆覆盖整个窗口，卡片等比缩小至按钮内。 */
export function getTourExitGeometry(card: TourRect, help: TourRect, viewport: Size) {
  const centerX = help.left + help.width / 2;
  const centerY = help.top + help.height / 2;
  return {
    centerX,
    centerY,
    translateX: centerX - (card.left + card.width / 2),
    translateY: centerY - (card.top + card.height / 2),
    scale: Math.min(help.width / card.width, help.height / card.height, 1),
    radius: Math.hypot(Math.max(centerX, viewport.width - centerX), Math.max(centerY, viewport.height - centerY)),
  };
}

/** 在可见目标旁放置提示；空间不足时优先保住提示和操作按钮。 */
export function getTourLayout(target: TourRect | null, viewport: Size, card: Size) {
  const margin = 16;
  const gap = 16;
  const padding = 6;
  const clamp = (value: number, max: number) => Math.max(margin, Math.min(value, max));
  let spotlight: TourRect | null = null;
  if (target && target.width > 0 && target.height > 0) {
    const left = Math.max(4, target.left - padding);
    const top = Math.max(4, target.top - padding);
    const right = Math.min(viewport.width - 4, target.left + target.width + padding);
    const bottom = Math.min(viewport.height - 4, target.top + target.height + padding);
    if (right > left && bottom > top) spotlight = { left, top, width: right - left, height: bottom - top };
  }

  let left = (viewport.width - card.width) / 2;
  let top = (viewport.height - card.height) / 2;
  if (spotlight) {
    const right = spotlight.left + spotlight.width;
    const bottom = spotlight.top + spotlight.height;
    if (right + gap + card.width <= viewport.width - margin) {
      left = right + gap;
      top = spotlight.top + (spotlight.height - card.height) / 2;
    } else if (spotlight.left - gap - card.width >= margin) {
      left = spotlight.left - gap - card.width;
      top = spotlight.top + (spotlight.height - card.height) / 2;
    } else if (bottom + gap + card.height <= viewport.height - margin) {
      top = bottom + gap;
    } else if (spotlight.top - gap - card.height >= margin) {
      top = spotlight.top - gap - card.height;
    } else {
      // 极矮窗口无法同时完整展示目标与提示，提示放到空白较多的一侧。
      top = spotlight.top > viewport.height - bottom ? margin : viewport.height - card.height - margin;
    }
  }
  return {
    spotlight,
    card: { left: clamp(left, viewport.width - card.width - margin), top: clamp(top, viewport.height - card.height - margin) },
  };
}
