import { Select } from '@base-ui/react/select';
import type { CSSProperties } from 'react';
import { Icon } from './Icon';

export interface SelectOption<Value extends string = string> {
  value: Value;
  label: string;
  disabled?: boolean;
}

interface SelectFieldProps<Value extends string> {
  label: string;
  value: Value;
  options: readonly SelectOption<Value>[];
  onChange: (value: Value) => void;
  disabled?: boolean;
  prefix?: string;
  className?: string;
  title?: string;
  style?: CSSProperties;
}

/** 统一选择框和展开菜单的样式；键盘、焦点与边缘定位由基础控件处理。 */
export function SelectField<Value extends string>({ label, value, options, onChange, disabled, prefix, className = '', title, style }: SelectFieldProps<Value>) {
  return (
    <Select.Root<Value> value={value} items={options} disabled={disabled} modal={false} onValueChange={(next) => { if (next !== null) onChange(next); }}>
      <Select.Trigger className={`select ${className}`} aria-label={label} title={title} style={style}>
        {prefix && <span className="select-prefix">{prefix}</span>}
        <Select.Value className="select-value" />
        <Select.Icon className="select-caret"><Icon name="chevron" /></Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Positioner className="dropdown-positioner" align="start" sideOffset={6} collisionPadding={8} alignItemWithTrigger={false}>
          <Select.Popup className="dropdown-popup">
            <Select.List className="dropdown-list" aria-label={label}>
              {options.map((option) => (
                <Select.Item key={option.value} value={option.value} disabled={option.disabled} className="dropdown-option">
                  <span className="dropdown-check"><Select.ItemIndicator><Icon name="check" /></Select.ItemIndicator></span>
                  <Select.ItemText>{option.label}</Select.ItemText>
                </Select.Item>
              ))}
            </Select.List>
          </Select.Popup>
        </Select.Positioner>
      </Select.Portal>
    </Select.Root>
  );
}
