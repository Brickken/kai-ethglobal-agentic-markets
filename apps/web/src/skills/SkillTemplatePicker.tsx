'use client';

import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import styles from './skillTemplatePicker.module.css';

export type SkillTemplate = 'custom' | 'treasury-transfer';

type Choice = {
  id: SkillTemplate | 'uniswap';
  label: string;
  enabled: boolean;
};

interface Props {
  value: SkillTemplate;
  treasuryAvailable: boolean;
  onChange: (value: SkillTemplate) => void;
}

export function SkillTemplatePicker({ value, treasuryAvailable, onChange }: Props) {
  const id = useId();
  const listId = `${id}-options`;
  const labelId = `${id}-label`;
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  const [highlighted, setHighlighted] = useState<SkillTemplate>(value);
  const choices: Choice[] = [
    { id: 'custom', label: 'Custom goal', enabled: true },
    { id: 'treasury-transfer', label: 'Treasury Transfer', enabled: treasuryAvailable },
    { id: 'uniswap', label: 'Uniswap', enabled: false },
  ];
  const selectable = choices.filter((choice) => choice.enabled);
  const active = selectable.find((choice) => choice.id === highlighted) ?? selectable[0];
  const activeId = active ? `${listId}-${active.id}` : undefined;
  const selectedLabel = choices.find((choice) => choice.id === value)?.label;

  useEffect(() => {
    if (!open) return;
    function closeOutside(event: PointerEvent) {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    }
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [open]);

  useEffect(() => {
    if (!open || !activeId) return;
    const activeOption = Array.from(list.current?.children ?? []).find((option) => option.id === activeId);
    activeOption?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [open, activeId]);

  function openChoices() {
    setHighlighted(value);
    setOpen(true);
  }

  function select(choice?: Choice) {
    if (!choice?.enabled || choice.id === 'uniswap') return;
    onChange(choice.id);
    setOpen(false);
  }

  function moveHighlight(choice?: Choice) {
    if (choice?.enabled && choice.id !== 'uniswap') setHighlighted(choice.id);
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    switch (event.key) {
      case 'Enter':
      case ' ':
        event.preventDefault();
        if (open) select(active);
        else openChoices();
        return;
      case 'Escape':
        if (!open) return;
        event.preventDefault();
        setOpen(false);
        return;
      case 'Tab':
        if (open) select(active);
        return;
      case 'ArrowDown':
      case 'ArrowUp': {
        event.preventDefault();
        if (!open) {
          openChoices();
          return;
        }
        const offset = event.key === 'ArrowDown' ? 1 : -1;
        const index = selectable.findIndex((choice) => choice.id === active?.id);
        const nextIndex = Math.max(0, Math.min(selectable.length - 1, index + offset));
        moveHighlight(selectable[nextIndex]);
        return;
      }
      case 'Home':
      case 'End':
        event.preventDefault();
        setOpen(true);
        moveHighlight(event.key === 'Home' ? selectable[0] : selectable.at(-1));
        return;
    }
  }

  return (
    <div ref={root} className={styles.picker}>
      <label id={labelId} htmlFor={id}>
        Skill template
      </label>
      <button
        type="button"
        id={id}
        role="combobox"
        className={styles.trigger}
        aria-labelledby={labelId}
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open ? activeId : undefined}
        onBlur={() => setOpen(false)}
        onClick={() => {
          if (open) setOpen(false);
          else openChoices();
        }}
        onKeyDown={onKeyDown}
      >
        {selectedLabel}
        <span aria-hidden>{open ? '▴' : '▾'}</span>
      </button>
      <ul ref={list} id={listId} role="listbox" aria-labelledby={labelId} className={styles.list} hidden={!open}>
        {choices.map((choice) => (
          <li
            key={choice.id}
            id={`${listId}-${choice.id}`}
            role="option"
            aria-selected={value === choice.id}
            aria-disabled={!choice.enabled}
            className={styles.option}
            data-highlighted={open && active?.id === choice.id}
            onPointerMove={() => moveHighlight(choice)}
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => select(choice)}
          >
            <span>{choice.label}</span>
            {!choice.enabled && <span className={styles.unavailable}>Unavailable</span>}
            {value === choice.id && (
              <span className={styles.selected} aria-hidden>
                ✓
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
