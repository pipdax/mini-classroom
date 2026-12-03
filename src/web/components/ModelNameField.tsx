import { Autocomplete } from '@base-ui/react/autocomplete';
import { useEffect, useId, useMemo, useState } from 'react';
import { type AiSettingsPatch, type AiSettingsView, api } from '../api';
import { Icon } from './Icon';

interface ModelNameFieldProps {
  target: 'text' | 'image';
  provider: AiSettingsView['text']['provider'];
  baseUrl: string;
  apiKey: string;
  savedKeyHint: string | null;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
}

/** 可自由编辑的模型名称；连接信息停输后获取候选，切换连接时丢弃旧结果。 */
export function ModelNameField({ target, provider, baseUrl, apiKey, savedKeyHint, value, onChange, placeholder }: ModelNameFieldProps) {
  const id = useId();
  const connection = useMemo(() => ({ target, provider, baseUrl: baseUrl.trim(), apiKey: apiKey.trim(), savedKeyHint }), [target, provider, baseUrl, apiKey, savedKeyHint]);
  const [retry, setRetry] = useState(0);
  const [showAll, setShowAll] = useState(false);
  const [result, setResult] = useState<{ connection: typeof connection; loading: boolean; models: string[]; message: string } | null>(null);
  const validAddress = connection.baseUrl ? URL.canParse(connection.baseUrl) && /^https?:\/\//.test(connection.baseUrl) : provider !== 'openai-compatible';
  const hasKey = Boolean(connection.apiKey || savedKeyHint);

  useEffect(() => {
    if (!validAddress || (!hasKey && retry === 0)) return;
    const controller = new AbortController();
    setResult({ connection, loading: true, models: [], message: '' });
    const timer = window.setTimeout(async () => {
      const fields = { baseUrl: connection.baseUrl, ...(connection.apiKey ? { apiKey: connection.apiKey } : {}) };
      const patch: AiSettingsPatch = connection.target === 'text'
        ? { text: { ...fields, provider: connection.provider } }
        : { image: fields };
      try {
        const response = await api.aiModels(connection.target, patch, controller.signal);
        if (!controller.signal.aborted) {
          setResult({ connection, loading: false, models: response.models, message: response.ok ? '' : response.message });
        }
      } catch {
        if (!controller.signal.aborted) setResult({ connection, loading: false, models: [], message: '获取模型列表失败，请稍后重试' });
      }
    }, 600);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [connection, validAddress, hasKey, retry]);

  const current = result?.connection === connection && validAddress ? result : null;
  const models = current?.models ?? [];
  let hint = '填写地址和密钥后自动获取，也可手动输入。';
  if (provider !== 'openai-compatible') hint = '填写密钥后自动获取，也可手动输入。';
  if (current?.loading) hint = '正在获取模型列表，仍可手动输入…';
  else if (current?.message) hint = `${current.message}；可手动输入模型名称。`;
  else if (current) hint = models.length ? `已获取 ${models.length} 个模型，可选择或手动修改。` : '接口未返回可用模型，可手动输入。';

  return (
    <div className="field">
      <label htmlFor={id}>模型名称</label>
      <Autocomplete.Root items={models} value={value} filter={showAll ? null : undefined} openOnInputClick modal={false}
        onValueChange={(next) => { setShowAll(false); onChange(next); }}>
        <Autocomplete.InputGroup className="model-name-input">
          <Autocomplete.Input id={id} className="input" placeholder={placeholder} aria-describedby={`${id}-hint`} />
          <Autocomplete.Trigger className="model-name-trigger select-caret" aria-label="查看可用模型" disabled={models.length === 0} onClick={() => setShowAll(true)}>
            <Icon name="chevron" />
          </Autocomplete.Trigger>
        </Autocomplete.InputGroup>
        <Autocomplete.Portal>
          <Autocomplete.Positioner className="dropdown-positioner" align="start" sideOffset={6} collisionPadding={8}>
            <Autocomplete.Popup className="dropdown-popup">
              <Autocomplete.Empty className="dropdown-empty">没有匹配项，可保留手动输入的名称。</Autocomplete.Empty>
              <Autocomplete.List className="dropdown-list" aria-label="可用模型">
                {(model: string) => <Autocomplete.Item key={model} value={model} className="dropdown-option model-name-option">{model}</Autocomplete.Item>}
              </Autocomplete.List>
            </Autocomplete.Popup>
          </Autocomplete.Positioner>
        </Autocomplete.Portal>
      </Autocomplete.Root>
      <span id={`${id}-hint`} className="hint" role="status">{hint}</span>
      <button type="button" className="model-list-retry" disabled={!validAddress || current?.loading} onClick={() => setRetry(count => count + 1)}>
        {current?.message ? '重试获取' : '刷新模型列表'}
      </button>
    </div>
  );
}
