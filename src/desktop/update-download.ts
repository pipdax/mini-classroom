import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { chmod, mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';

export type UpdateRequest = (url: string, options: RequestInit) => Promise<Response>;

export interface UpdateAsset {
  name: string;
  url: string;
  size: number;
  sha256?: string;
}

interface DownloadOptions {
  installer: UpdateAsset;
  checksums?: UpdateAsset;
  directory: string;
  request: UpdateRequest;
  signal: AbortSignal;
  onProgress: (progress: number) => void;
}

/** 使用公开附件地址下载，允许 GitHub 跳转到附件存储服务，不发送登录信息。 */
async function requestAsset(asset: UpdateAsset, request: UpdateRequest, signal: AbortSignal): Promise<Response> {
  const response = await request(asset.url, {
    headers: { Accept: 'application/octet-stream', 'User-Agent': 'mini-classroom' },
    credentials: 'omit', redirect: 'follow', cache: 'no-store', signal,
  });
  if (!response.ok || !response.body) throw new Error(`未能下载安装包附件（HTTP ${response.status}）。`);
  return response;
}

/** 优先使用 GitHub 的文件摘要；旧附件从同一版本的校验清单读取。 */
async function installerChecksum(options: DownloadOptions, signal: AbortSignal): Promise<string> {
  if (options.installer.sha256 && /^[a-f\d]{64}$/i.test(options.installer.sha256)) return options.installer.sha256.toLowerCase();
  if (!options.checksums || options.checksums.size > 64 * 1024) throw new Error('该版本未提供可用的安装包校验信息。');
  const response = await requestAsset(options.checksums, options.request, signal);
  const reader = response.body!.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > options.checksums.size || received > 64 * 1024) throw new Error('安装包校验清单大小异常。');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (received !== options.checksums.size) throw new Error('安装包校验清单未下载完整。');
  const matches: string[] = [];
  for (const line of Buffer.concat(chunks).toString('utf8').split(/\r?\n/)) {
    const match = /^([a-f\d]{64}) [ *](.+)$/i.exec(line);
    if (match && match[2] === options.installer.name) matches.push(match[1]!.toLowerCase());
  }
  if (matches.length !== 1) throw new Error('校验清单没有唯一匹配此安装包的记录。');
  return matches[0]!;
}

/** 流式保存并校验安装包，只有完整且校验一致的文件才会进入下载目录。 */
export async function downloadUpdate(options: DownloadOptions): Promise<string> {
  const { installer } = options;
  if (basename(installer.name) !== installer.name || /[\\\x00]/.test(installer.name) || installer.name === '.' || installer.name === '..') {
    throw new Error('安装包文件名无效。');
  }
  if (!Number.isSafeInteger(installer.size) || installer.size <= 0) throw new Error('安装包大小无效。');
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(15 * 60 * 1000)]);
  signal.throwIfAborted();
  const checksum = await installerChecksum(options, signal);
  await mkdir(options.directory, { recursive: true });
  const temporaryDirectory = await mkdtemp(join(options.directory, '.download-'));
  const temporaryPath = join(temporaryDirectory, installer.name);
  const destination = join(options.directory, installer.name);
  try {
    const response = await requestAsset(installer, options.request, signal);
    const hash = createHash('sha256');
    let received = 0;
    const verify = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        received += chunk.byteLength;
        if (received > installer.size) {
          callback(new Error('安装包大小与发布信息不一致。'));
          return;
        }
        hash.update(chunk);
        options.onProgress(received / installer.size);
        callback(null, chunk);
      },
    });
    await pipeline(
      Readable.fromWeb(response.body as ReadableStream<Uint8Array>),
      verify,
      createWriteStream(temporaryPath, { flags: 'wx', mode: 0o600 }),
      { signal },
    );
    signal.throwIfAborted();
    if (received !== installer.size) throw new Error('安装包未下载完整。');
    if (hash.digest('hex') !== checksum) throw new Error('安装包校验失败，请重新下载。');
    if (installer.name.endsWith('.AppImage')) await chmod(temporaryPath, 0o700);
    await rename(temporaryPath, destination);
    return destination;
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}
