export type Theme = 'light' | 'warm';

const THEME_KEY = 'weiketang.theme';

/** 读取当前浏览器的外观选择；首次使用或无法读取时保留日间模式。 */
export function readTheme(): Theme {
  try {
    return window.localStorage.getItem(THEME_KEY) === 'warm' ? 'warm' : 'light';
  } catch {
    return 'light';
  }
}

/** 将配色应用到整页，并同步可安装应用的顶栏颜色。 */
export function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  const color = getComputedStyle(document.documentElement).getPropertyValue('--chrome').trim();
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', color);
}

/** 保存外观选择；浏览器禁用存储时，本次打开的页面仍可正常切换。 */
export function saveTheme(theme: Theme): void {
  try {
    window.localStorage.setItem(THEME_KEY, theme);
  } catch {
    // 保存失败不阻止当前页面使用已选外观。
  }
}
