export interface DownloadProgressState {
  version: string;
  progress: number;
  totalBytes: number;
}

export interface DownloadProgressView {
  update: (progress: number) => void;
  show: () => void;
  close: () => void;
}

export interface DownloadProgressBridge {
  subscribe: (listener: (state: DownloadProgressState) => void) => () => void;
  background: () => void;
  cancel: () => void;
}
