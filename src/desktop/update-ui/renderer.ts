import type { DownloadProgressBridge } from './types';

declare global {
  interface Window { downloadProgress: DownloadProgressBridge }
}

const heading = document.getElementById('heading')!;
const version = document.getElementById('version')!;
const percentage = document.getElementById('percentage')!;
const size = document.getElementById('size')!;
const progress = document.getElementById('progress') as HTMLProgressElement;
const status = document.getElementById('status')!;
const cancel = document.getElementById('cancel') as HTMLButtonElement;
const background = document.getElementById('background') as HTMLButtonElement;

const unsubscribe = window.downloadProgress.subscribe((state) => {
  const fraction = Math.max(0, Math.min(1, state.progress));
  // 收到全部字节后仍需校验文件，不能把 100% 误报为已经安装完成。
  const percent = Math.floor(fraction * 100);
  version.textContent = `微课堂 ${state.version}`;
  progress.value = percent;
  percentage.textContent = `${percent}%`;
  progress.setAttribute('aria-valuetext', `${percent}%`);
  const total = state.totalBytes / (1024 * 1024);
  size.textContent = `${(total * fraction).toFixed(1)} MB / ${total.toFixed(1)} MB`;
  heading.textContent = percent === 100 ? '正在校验安装包' : '正在下载更新';
  status.textContent = percent === 100 ? '下载已完成，校验通过后会自动打开安装包。' : '可以转到后台继续学习，完成后会自动打开安装包。';
});

background.addEventListener('click', () => window.downloadProgress.background());
cancel.addEventListener('click', () => {
  cancel.disabled = true;
  background.disabled = true;
  status.textContent = '正在取消下载…';
  window.downloadProgress.cancel();
});
window.addEventListener('beforeunload', unsubscribe, { once: true });
