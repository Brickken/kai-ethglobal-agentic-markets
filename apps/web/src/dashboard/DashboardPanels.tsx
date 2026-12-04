import type { ReactNode } from 'react';
import { OperatorConsole, type IConsoleSnapshot } from './OperatorConsole';
import styles from './dashboard.module.css';

interface IPanelProps {
  id: string;
  title: string;
  children: ReactNode;
}

export function Panel({ id, title, children }: IPanelProps) {
  return (
    <section id={id} aria-labelledby={`${id}-heading`} className={styles.panel}>
      <h2 id={`${id}-heading`} className={styles.panelTitle}>
        <span className={styles.orb} aria-hidden />
        {title}
      </h2>
      <div className={styles.panelBody}>{children}</div>
    </section>
  );
}

export interface IDetail {
  label: string;
  value: string;
  href?: string;
}

export function Details({ rows }: { rows: IDetail[] }) {
  return (
    <dl className={styles.details}>
      {rows.map(({ label, value, href }) => (
        <div className={styles.row} key={label}>
          <dt>{label}</dt>
          <dd>
            {href ? (
              <a className={styles.detailLink} href={href} target="_blank" rel="noopener noreferrer">
                {value}
              </a>
            ) : (
              value
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function DashboardPanels({
  overview,
  mandate,
  audit,
  consoleSnapshot,
  runControls,
  history,
  timelineStatus,
}: {
  overview: ReactNode;
  mandate: ReactNode;
  audit?: ReactNode;
  consoleSnapshot?: IConsoleSnapshot;
  runControls?: ReactNode;
  history?: ReactNode;
  timelineStatus?: ReactNode;
}) {
  return (
    <>
      <h1 className={styles.title}>Kai operator dashboard</h1>
      <div className={styles.grid}>
        <Panel id="run" title="Kai · CRT terminal">
          <OperatorConsole snapshot={consoleSnapshot} timelineStatus={timelineStatus} />
          {runControls ?? (
            <div className={styles.runControls}>
              <button type="button" className={styles.button} disabled>
                Run once
              </button>
              <p>Connect an agent deployment to start a run.</p>
            </div>
          )}
        </Panel>
        <Panel id="overview" title="Overview">
          {overview}
        </Panel>
        <Panel id="mandate" title="Mandate">
          {mandate}
        </Panel>
        <Panel id="history" title="History & live timeline">
          {history ?? <p>Run history and transaction events will appear here.</p>}
        </Panel>
        <Panel id="audit" title="HCS audit trail">
          {audit ?? <p>Audit messages will appear when HCS is configured and the agent publishes run evidence.</p>}
        </Panel>
      </div>
    </>
  );
}
