import { createContext, useContext, useEffect, useEffectEvent, useState, useSyncExternalStore, type SetStateAction } from 'react';

/** 草稿只属于本次打开的窗口。读取附件或提交期间切换页面，返回后仍能收到更新。 */
export function createWindowDrafts() {
  const values = new Map<string, unknown>();
  const listeners = new Set<() => void>();
  function notify() {
    for (const listener of listeners) listener();
  }
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    get<T>(key: string) {
      return values.get(key) as T | undefined;
    },
    set(key: string, value: unknown) {
      if (Object.is(values.get(key), value)) return;
      if (value === undefined) values.delete(key);
      else values.set(key, value);
      notify();
    },
    clear() {
      values.clear();
      notify();
    },
  };
}

/** 提交只由用户触发。换页期间请求继续执行，返回后由当前页面接收同一份结果。 */
export function useDraftRequest<T>(key: string, onSuccess: (value: T) => void, onError: (error: Error) => void) {
  const [pending, save, clear] = useWindowDraft<Promise<T> | null>(`request:${key}`, null);
  const success = useEffectEvent(onSuccess);
  const failure = useEffectEvent(onError);
  useEffect(() => {
    if (!pending) return;
    let active = true;
    pending.then(
      value => {
        if (!active) return;
        clear();
        success(value);
      },
      (error: Error) => {
        if (!active) return;
        clear();
        failure(error);
      },
    );
    return () => { active = false; };
  }, [pending]);

  return { busy: !!pending, start: save };
}

export const WindowDrafts = createContext<ReturnType<typeof createWindowDrafts> | null>(null);

/** 未编辑时随已保存的内容更新，清空输入框也算编辑。只有提交成功或主动放弃才重置。 */
export function useWindowDraft<T>(key: string, initial: T) {
  const shared = useContext(WindowDrafts);
  const [store] = useState(() => shared ?? createWindowDrafts());
  const read = () => store.get<T>(key);
  const saved = useSyncExternalStore(store.subscribe, read, read);
  const value = saved === undefined ? initial : saved;

  function update(next: SetStateAction<T>) {
    if (typeof next === 'function') {
      const previous = read();
      store.set(key, (next as (current: T) => T)(previous === undefined ? initial : previous));
    } else {
      store.set(key, next);
    }
  }
  return [value, update, () => store.set(key, undefined)] as const;
}
