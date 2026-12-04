'use client';

import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import type { IDetail } from './DashboardPanels';
import { renderHourglass } from './hourglassArt';
import { gsap, prefersReducedMotion, useGSAP } from './motion';
import styles from './operatorConsole.module.css';

export interface IConsoleSnapshot {
  status: string;
  network?: string;
  skill?: string;
  mandate?: readonly IDetail[];
  allowance?: string;
}

const previewSnapshot: IConsoleSnapshot = { status: 'Agent service disconnected' };
const commands = [
  { name: 'status', description: 'Show the loaded agent and network.' },
  { name: 'mandate', description: 'Show the loaded mandate and limits.' },
  { name: 'help', description: 'List commands.' },
  { name: 'clear', description: 'Clear the console.' },
] as const;
const hourglass = renderHourglass({ top: 0.5, frame: 0, flowing: false }).join('\n');

interface IConsoleEntry {
  id: number;
  command: string;
  output: readonly string[];
}

function commandOutput(command: string, snapshot: IConsoleSnapshot): readonly string[] {
  switch (command) {
    case 'status':
      return [
        snapshot.status,
        `Network: ${snapshot.network ?? 'Unavailable'}`,
        `Skill: ${snapshot.skill ?? 'Unavailable'}`,
      ];
    case 'mandate':
      return snapshot.mandate?.map(({ label, value }) => `${label}: ${value}`) ?? ['No mandate data loaded.'];
    case 'help':
      return commands.map(({ name, description }) => `${name} · ${description}`);
    default:
      return ['Unknown command. Type help to see the available commands.'];
  }
}

export function OperatorConsole({
  snapshot = previewSnapshot,
  timelineStatus,
}: {
  snapshot?: IConsoleSnapshot | undefined;
  timelineStatus?: ReactNode;
}) {
  const [input, setInput] = useState('');
  const [entries, setEntries] = useState<IConsoleEntry[]>([]);
  const root = useRef<HTMLDivElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const nextEntryId = useRef(0);

  useGSAP(
    () => {
      if (prefersReducedMotion()) return;
      gsap.from(root.current, { opacity: 0.45, scaleY: 0.97, duration: 0.42, ease: 'power2.out' });
    },
    { scope: root },
  );

  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [entries]);

  function runCommand(value: string) {
    const command = value.trim().toLowerCase();
    if (!command) return;

    setInput('');
    if (command === 'clear') {
      setEntries([]);
      return;
    }
    const entry = { id: nextEntryId.current++, command, output: commandOutput(command, snapshot) };
    setEntries((previous) => [...previous.slice(-19), entry]);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    runCommand(input);
  }

  return (
    <div ref={root} className={styles.screen}>
      <p className={styles.subtitle}>RAMS operator console</p>
      <div className={styles.matrix}>
        <div className={styles.glasses}>
          <figure className={styles.glass}>
            <figcaption>Allowance</figcaption>
            <pre aria-hidden>{hourglass}</pre>
            <span>{snapshot.allowance ?? 'Unavailable'}</span>
          </figure>
          <figure className={styles.glass}>
            <figcaption>Timeline</figcaption>
            <pre aria-hidden>{hourglass}</pre>
            <span>{timelineStatus ?? 'No run loaded'}</span>
          </figure>
        </div>
        <fieldset className={styles.commands}>
          <legend>Commands</legend>
          {commands.map(({ name, description }) => (
            <button type="button" className={styles.command} key={name} onClick={() => runCommand(name)}>
              <span>{name}</span>
              <span>{description}</span>
            </button>
          ))}
        </fieldset>
      </div>
      <div ref={log} className={styles.log} role="log" aria-label="Console output">
        <p>{snapshot.status}</p>
        {entries.map(({ id, command, output }) => (
          <div className={styles.entry} key={id}>
            <p className={styles.echo}>$ {command}</p>
            {output.map((line, lineIndex) => (
              <p key={lineIndex}>{line}</p>
            ))}
          </div>
        ))}
      </div>
      <form className={styles.prompt} onSubmit={handleSubmit}>
        <span aria-hidden>kai:~$</span>
        <input
          aria-label="Console command"
          autoComplete="off"
          spellCheck={false}
          maxLength={100}
          placeholder="Type help"
          value={input}
          onChange={(event) => setInput(event.target.value)}
        />
        <button type="submit" disabled={!input.trim()}>
          Enter
        </button>
      </form>
    </div>
  );
}
