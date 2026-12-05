import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { MessageBoxOptions } from 'electron';
import { gt, prerelease, valid } from 'semver';
import { z } from 'zod';
import type { UpdateAsset, UpdateRequest } from './update-download';

const repositoryUrl = 'https://github.com/pipdax/mini-classroom';
const releasesApi = 'https://api.github.com/repos/pipdax/mini-classroom/releases';
export const UPDATE_CHECK_INTERVAL = 24 * 60 * 60 * 1000;

const releasesSchema = z.array(z.object({
  tag_name: z.string(),
  draft: z.boolean(),
  prerelease: z.boolean(),
  body: z.string().nullish(),
  assets: z.array(z.object({ name: z.string(), state: z.string(), size: z.number().int().nonnegative(), digest: z.string().nullish() })),
}));

const stateSchema = z.object({
  lastCheckedAt: z.number().finite().nonnegative().optional(),
  skippedVersion: z.string().optional(),
});
type UpdateState = z.infer<typeof stateSchema>;

interface UpdateTarget {
  currentVersion: string;
  platform: NodeJS.Platform;
  arch: string;
  linuxPackage?: 'AppImage' | 'deb';
}

export interface AvailableUpdate {
  version: string;
  prerelease: boolean;
  url: string;
  releaseNotes: string;
  installer: UpdateAsset;
  checksums?: UpdateAsset;
}

/** 在原生弹窗中以纯文本显示说明，限制行数和字数，保留完整的 Unicode 字符。 */
function releaseNotesPreview(body: string): string {
  const text = body.replace(/\r\n?/g, '\n').trim();
  if (!text) return '此版本暂未提供更新说明。';
  const maxLines = 12;
  const maxCharacters = 600;
  const lines = text.split('\n');
  const characters = Array.from(lines.slice(0, maxLines).join('\n'));
  const preview = characters.slice(0, maxCharacters).join('').trimEnd();
  if (lines.length > maxLines || characters.length > maxCharacters) {
    return `${preview}\n\n……（仅显示部分内容，完整说明请在发布页查看。）`;
  }
  return preview;
}

/** 按实际发布的安装包名称匹配系统与架构，不将源码或校验文件当成安装包。 */
function installerNames(version: string, target: UpdateTarget): string[] {
  const prefix = `mini-classroom-${version}`;
  if (target.platform === 'darwin' && (target.arch === 'arm64' || target.arch === 'x64')) {
    return [`${prefix}-mac-${target.arch}.dmg`, `${prefix}-mac-${target.arch}.zip`];
  }
  if (target.platform === 'win32' && target.arch === 'x64') return [`${prefix}-win-x64.exe`];
  if (target.platform === 'linux' && target.arch === 'x64') {
    if (target.linuxPackage === 'deb') return [`${prefix}-linux-amd64.deb`];
    if (target.linuxPackage === 'AppImage') return [`${prefix}-linux-x86_64.AppImage`];
    return [`${prefix}-linux-x86_64.AppImage`, `${prefix}-linux-amd64.deb`];
  }
  return [];
}

/** 从已发布版本中选择本机可安装的最高版本，包含项目当前使用的预发布测试版。 */
export async function findAvailableUpdate(target: UpdateTarget, request: UpdateRequest): Promise<AvailableUpdate | undefined> {
  if (!valid(target.currentVersion)) throw new Error('无法识别当前应用版本。');
  const signal = AbortSignal.timeout(10_000);
  let latest: AvailableUpdate | undefined;
  let page = 1;
  while (true) {
    const response = await request(`${releasesApi}?per_page=100&page=${page}`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'mini-classroom' },
      signal,
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
    });
    if (!response.ok) throw new Error(`版本检查失败（HTTP ${response.status}）。`);
    const releases = releasesSchema.parse(await response.json());
    for (const release of releases) {
      const version = release.tag_name.replace(/^v/, '');
      if (release.draft || !valid(version) || !gt(version, target.currentVersion)) continue;
      if (latest && !gt(version, latest.version)) continue;
      const names = installerNames(version, target);
      let installer: UpdateAsset | undefined;
      const downloadBase = `${repositoryUrl}/releases/download/${encodeURIComponent(release.tag_name)}`;
      function downloadAsset(asset: (typeof release.assets)[number]): UpdateAsset {
        return {
          name: asset.name, size: asset.size,
          url: `${downloadBase}/${encodeURIComponent(asset.name)}`,
          sha256: /^sha256:[a-f\d]{64}$/i.test(asset.digest ?? '') ? asset.digest!.slice(7).toLowerCase() : undefined,
        };
      }
      for (const name of names) {
        const asset = release.assets.find((entry) => entry.name === name && entry.state === 'uploaded' && entry.size > 0);
        if (asset) { installer = downloadAsset(asset); break; }
      }
      if (!installer) continue;
      const checksums = release.assets.find((asset) => asset.name === 'SHA256SUMS.txt' && asset.state === 'uploaded' && asset.size > 0);
      latest = {
        version,
        prerelease: release.prerelease || prerelease(version) !== null,
        // 下载入口只由固定仓库和合法版本标签组成，不打开接口返回的任意地址。
        url: `${repositoryUrl}/releases/tag/${encodeURIComponent(release.tag_name)}`,
        releaseNotes: release.body ?? '',
        installer,
        checksums: checksums ? downloadAsset(checksums) : undefined,
      };
    }
    // 只读取下一页标记，后续请求仍发往固定仓库；整个检查共用超时。
    if (!/<[^>]+>;\s*rel="next"/.test(response.headers.get('link') ?? '')) return latest;
    page += 1;
  }
}

interface UpdateCheckerOptions extends UpdateTarget {
  statePath: string;
  request: UpdateRequest;
  isAvailable: () => boolean;
  showMessage: (options: MessageBoxOptions) => Promise<number>;
  openExternal: (url: string) => Promise<void>;
  downloadInstaller: (update: AvailableUpdate, signal: AbortSignal, onProgress: (progress: number) => void) => Promise<string>;
  openInstaller: (path: string) => Promise<void>;
  onDownloadProgress: (progress: number) => void;
  reportError: (error: unknown) => void;
}

/** 管理检查频率和用户选择；状态独立保存，不改动学习数据库和旧记录导入资格。 */
export function createUpdateChecker(options: UpdateCheckerOptions) {
  let state: UpdateState = {};
  let pending: Promise<void> | undefined;
  let manuallyRequested = false;
  let downloadController: AbortController | undefined;
  try {
    state = stateSchema.parse(JSON.parse(readFileSync(options.statePath, 'utf8')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') options.reportError(error);
  }

  function saveState(): void {
    const temporaryPath = `${options.statePath}.tmp`;
    try {
      mkdirSync(dirname(options.statePath), { recursive: true });
      writeFileSync(temporaryPath, JSON.stringify(state), { mode: 0o600 });
      renameSync(temporaryPath, options.statePath);
    } catch (error) {
      options.reportError(error);
    } finally {
      try { rmSync(temporaryPath, { force: true }); } catch (error) { options.reportError(error); }
    }
  }

  async function openReleasePage(url: string): Promise<void> {
    try {
      await options.openExternal(url);
    } catch (error) {
      options.reportError(error);
      if (options.isAvailable()) await options.showMessage({ type: 'info', title: '检查更新', message: '没有打开下载页，请稍后重试。', buttons: ['知道了'] });
    }
  }

  async function installUpdate(update: AvailableUpdate): Promise<void> {
    const controller = new AbortController();
    const progressDialog = new AbortController();
    downloadController = controller;
    let finished = false;
    let installerPath: string | undefined;
    let failure: unknown;
    options.onDownloadProgress(0);
    const dialogClosed = options.showMessage({
      type: 'info', title: '正在下载更新', message: `正在下载微课堂 ${update.version}`,
      detail: '下载并校验完成后会打开安装包。你可以取消下载，继续使用当前版本。',
      buttons: ['取消下载'], defaultId: 0, cancelId: 0, signal: progressDialog.signal,
    }).then(() => { if (!finished) controller.abort(); }).catch((error) => { options.reportError(error); controller.abort(); });
    try {
      installerPath = await options.downloadInstaller(update, controller.signal, options.onDownloadProgress);
    } catch (error) {
      failure = error;
    } finally {
      finished = true;
      progressDialog.abort();
      await dialogClosed;
      downloadController = undefined;
      options.onDownloadProgress(-1);
    }
    if (controller.signal.aborted || !options.isAvailable()) return;
    if (installerPath) {
      try {
        await options.openInstaller(installerPath);
        return;
      } catch (error) {
        failure = error;
      }
    }
    options.reportError(failure);
    if (!options.isAvailable()) return;
    const response = await options.showMessage({
      type: 'info', title: '未能完成更新',
      message: installerPath ? '安装包已下载，但没有成功打开' : '未能下载安装包',
      detail: '可以前往此版本的 GitHub 发布页手动下载安装。当前版本和学习记录不受影响。',
      buttons: ['前往 GitHub 手动下载', '稍后再试'], defaultId: 0, cancelId: 1, noLink: true,
    });
    if (response === 0 && options.isAvailable()) await openReleasePage(update.url);
  }

  async function runCheck(): Promise<void> {
    const now = Date.now();
    if (!manuallyRequested && state.lastCheckedAt !== undefined) {
      const elapsed = now - state.lastCheckedAt;
      if (elapsed >= 0 && elapsed < UPDATE_CHECK_INTERVAL) return;
    }
    // 失败也计入自动检查间隔，避免离线或限流时每次重开都发请求；手动检查可随时重试。
    state.lastCheckedAt = now;
    saveState();
    let update: AvailableUpdate | undefined;
    try {
      update = await findAvailableUpdate(options, options.request);
    } catch (error) {
      options.reportError(error);
      if (manuallyRequested && options.isAvailable()) {
        await options.showMessage({
          type: 'info', title: '检查更新', message: '暂时无法检查更新',
          detail: '请检查网络连接后重试。你可以继续正常使用微课堂。', buttons: ['知道了'],
        });
      }
      return;
    }
    if (!options.isAvailable()) return;
    if (!update) {
      if (manuallyRequested) {
        await options.showMessage({
          type: 'info', title: '检查更新', message: '暂无适合这台电脑的新版本',
          detail: `当前版本：${options.currentVersion}。检查范围包含桌面测试版。`, buttons: ['知道了'],
        });
      }
      return;
    }
    if (!manuallyRequested && state.skippedVersion === update.version) return;
    const response = await options.showMessage({
      type: 'info', title: '微课堂有新版本',
      message: `发现微课堂 ${update.version}${update.prerelease ? '（测试版）' : ''}`,
      detail: `当前版本：${options.currentVersion}。\n\n本次更新说明：\n${releaseNotesPreview(update.releaseNotes)}\n\n选择“一键更新”会下载安装包并打开；也可查看完整说明。请退出微课堂后，按系统提示完成安装，学习记录会保留。`,
      buttons: ['一键更新', '稍后提醒', '跳过此版本', '查看完整说明'], defaultId: 1, cancelId: 1, noLink: true,
    });
    if (!options.isAvailable()) return;
    if (response === 3) {
      await openReleasePage(update.url);
      return;
    }
    if (response === 2) {
      state.skippedVersion = update.version;
      saveState();
      return;
    }
    if (state.skippedVersion === update.version) {
      delete state.skippedVersion;
      saveState();
    }
    if (response === 0) {
      await installUpdate(update);
    }
  }

  function check(manual = false): Promise<void> {
    if (!options.isAvailable()) return Promise.resolve();
    if (manual) manuallyRequested = true;
    // 手动检查加入正在进行的自动检查，复用请求并补上成功或失败的反馈。
    if (pending) return pending;
    pending = runCheck().catch(options.reportError).finally(() => {
      pending = undefined;
      manuallyRequested = false;
    });
    return pending;
  }

  return { check, cancelDownload: () => downloadController?.abort() };
}
