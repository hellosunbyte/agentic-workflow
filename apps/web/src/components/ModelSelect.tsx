import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  EFFORT_LABEL,
  MODEL_CATALOG,
  normalizeModelChoice,
  type ModelOption,
  type ProviderId,
  type ThinkingEffort,
} from '@control-room/shared';

const CUSTOM = '__custom__';

export function ModelSelect({
  provider,
  value,
  effort,
  onChange,
  label,
}: {
  provider: ProviderId;
  value: string;
  effort?: ThinkingEffort;
  onChange: (model: string, effort?: ThinkingEffort) => void;
  label: string;
}) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const modelRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const effortRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const focusOnOpen = useRef<number | null>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState<string | null>(null);
  const [custom, setCustom] = useState(false);
  const [submenuSide, setSubmenuSide] = useState<'right' | 'left' | 'below'>('right');
  const [above, setAbove] = useState(false);
  const [submenuTop, setSubmenuTop] = useState(0);
  const options = MODEL_CATALOG[provider];
  const selection = normalizeModelChoice({ provider, model: value, effort });
  const selected = options.find((item) => item.value === selection.model);
  const isCustom = custom || (!!value && !selected);
  const text =
    provider === 'mock'
      ? 'No model (demo)'
      : selected?.label || (isCustom ? value || 'Custom model…' : 'Provider default');
  const items: readonly ModelOption[] = [
    { value: '', label: 'Provider default' },
    ...options,
    { value: CUSTOM, label: 'Custom model…' },
  ];
  const activeModel = options.find((item) => item.value === active);
  const effortChoices = [undefined, ...(activeModel?.efforts ?? [])];

  useEffect(() => {
    if (!open) return;
    if (focusOnOpen.current !== null) {
      modelRefs.current[focusOnOpen.current]?.focus();
      focusOnOpen.current = null;
    }
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  useLayoutEffect(() => {
    if (open && root.current) {
      const rect = root.current.getBoundingClientRect();
      setSubmenuSide(window.innerWidth - rect.right >= 190 ? 'right' : rect.left >= 190 ? 'left' : 'below');
      setAbove(window.innerHeight - rect.bottom < 300 && rect.top > window.innerHeight - rect.bottom);
    }
  }, [open]);

  useLayoutEffect(() => {
    if (!open || !activeModel?.efforts || !menu.current || submenuSide === 'below') return;
    const index = options.findIndex((item) => item.value === activeModel.value) + 1;
    const row = modelRefs.current[index];
    if (!row) return;
    const top = menu.current.getBoundingClientRect().top;
    const height = Math.min(360, window.innerHeight * 0.55, 42 + (activeModel.efforts.length + 1) * 36);
    setSubmenuTop(
      Math.max(0, Math.min(row.getBoundingClientRect().top - top, window.innerHeight - top - height - 16)),
    );
  }, [open, activeModel, options, submenuSide]);

  const close = () => {
    setOpen(false);
    setActive(null);
    trigger.current?.focus();
  };
  const choose = (model: string, level?: ThinkingEffort) => {
    setCustom(model === CUSTOM);
    onChange(model === CUSTOM ? '' : model, level);
    close();
  };
  const openEfforts = (model: ModelOption) => {
    setActive(model.value);
    queueMicrotask(() => effortRefs.current[0]?.focus());
  };
  const navigate = (event: KeyboardEvent, refs: (HTMLButtonElement | null)[], index: number) => {
    let next: number;
    switch (event.key) {
      case 'ArrowDown':
        next = (index + 1) % refs.length;
        break;
      case 'ArrowUp':
        next = (index - 1 + refs.length) % refs.length;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = refs.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    refs[next]?.focus();
  };

  return (
    <div
      ref={root}
      className="model-select"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open) {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
      }}
    >
      <div className="model-anchor">
        <button
          ref={trigger}
          type="button"
          className="select model-trigger"
          aria-label={`${label}: ${text}`}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-controls={open ? `${id}-models` : undefined}
          disabled={provider === 'mock'}
          onClick={() => {
            focusOnOpen.current = 0;
            setOpen(!open);
            setActive(null);
          }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              focusOnOpen.current = event.key === 'ArrowUp' ? items.length - 1 : 0;
              setOpen(true);
            }
          }}
        >
          <span>{text}</span>
          <span aria-hidden="true">⌄</span>
        </button>
        {open && (
          <div className={`model-popover submenu-${submenuSide}${above ? ' above' : ''}`}>
            <div
              ref={menu}
              id={`${id}-models`}
              className="model-menu"
              role="menu"
              aria-label={`${label} models`}
            >
              {items.map((item, index) => (
                <button
                  key={item.value}
                  ref={(element) => {
                    modelRefs.current[index] = element;
                  }}
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  className={`model-item${active === item.value ? ' active' : ''}`}
                  aria-haspopup={item.efforts?.length ? 'menu' : undefined}
                  aria-expanded={item.efforts?.length ? active === item.value : undefined}
                  aria-controls={item.efforts?.length && active === item.value ? `${id}-efforts` : undefined}
                  title={item.label}
                  onMouseEnter={() => setActive(item.efforts?.length ? item.value : null)}
                  onFocus={() => setActive(item.efforts?.length ? item.value : null)}
                  onClick={() => (item.efforts?.length ? openEfforts(item) : choose(item.value))}
                  onKeyDown={(event) => {
                    if (event.key === 'ArrowRight' && item.efforts?.length) {
                      event.preventDefault();
                      openEfforts(item);
                    } else navigate(event, modelRefs.current, index);
                  }}
                >
                  <span>{item.label}</span>
                  <span aria-hidden="true">
                    {item.efforts?.length
                      ? '›'
                      : item.value === selection.model || (item.value === CUSTOM && isCustom)
                        ? '✓'
                        : ''}
                  </span>
                </button>
              ))}
            </div>
            {!!activeModel?.efforts?.length && (
              <div
                className="effort-menu"
                id={`${id}-efforts`}
                style={submenuSide === 'below' ? undefined : { top: submenuTop }}
                role="menu"
                aria-label={`${activeModel.label} thinking effort`}
              >
                <div className="effort-heading">Thinking effort</div>
                {effortChoices.map((level, index) => (
                  <button
                    key={level ?? 'default'}
                    ref={(element) => {
                      effortRefs.current[index] = element;
                    }}
                    type="button"
                    role="menuitemradio"
                    tabIndex={-1}
                    className="model-item"
                    aria-checked={selection.model === activeModel.value && selection.effort === level}
                    onClick={() => choose(activeModel.value, level)}
                    onKeyDown={(event) => {
                      if (event.key === 'ArrowLeft') {
                        event.preventDefault();
                        modelRefs.current[items.findIndex((item) => item.value === active)]?.focus();
                        setActive(null);
                      } else navigate(event, effortRefs.current.slice(0, effortChoices.length), index);
                    }}
                  >
                    <span>{level ? EFFORT_LABEL[level] : 'Model default'}</span>
                    <span aria-hidden="true">
                      {selection.model === activeModel.value && selection.effort === level ? '✓' : ''}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
      {selection.effort && !isCustom && (
        <span className="model-effort">Thinking effort: {EFFORT_LABEL[selection.effort]}</span>
      )}
      {provider !== 'mock' && isCustom && (
        <input
          className="input"
          aria-label={`${label} ID`}
          placeholder="Enter model ID"
          maxLength={200}
          value={value}
          onChange={(event) => {
            setCustom(true);
            onChange(event.target.value);
          }}
        />
      )}
    </div>
  );
}
