import { AiSettings } from './AiSettings';
import { LoggingSettings } from './LoggingSettings';

/** 常规设置：配置模型和本机运行日志。 */
export function SettingsScreen() {
  return (
    <>
      <div className="title-row" data-tour="settings">
        <div>
          <h1>设置</h1>
          <p className="sub">配置模型和运行日志。模型修改后点击保存，日志设置即时生效。</p>
        </div>
      </div>
      <AiSettings />
      <LoggingSettings />
    </>
  );
}
