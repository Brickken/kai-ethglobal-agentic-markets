import type { ReactNode } from 'react';
import { OperatorConsole, type IConsoleSnapshot } from './OperatorConsole';
import { WindowWorkspace } from './windows/WindowWorkspace';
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
  schedule,
  consoleSnapshot,
  runControls,
  history,
  forecast,
  timelineStatus,
}: {
  overview: ReactNode;
  mandate: ReactNode;
  audit?: ReactNode;
  schedule?: ReactNode;
  consoleSnapshot?: IConsoleSnapshot;
  runControls?: ReactNode;
  history?: ReactNode;
  forecast?: ReactNode;
  timelineStatus?: ReactNode;
}) {
  return (
    <>
      <h1 className={styles.title}>Kai operator dashboard</h1>
      <WindowWorkspace
        panels={{
          run: (
            <>
              <OperatorConsole snapshot={consoleSnapshot} timelineStatus={timelineStatus} />
              {runControls ?? (
                <div className={styles.runControls}>
                  <button type="button" className={styles.button} disabled>
                    Run once
                  </button>
                  <p>Connect an agent deployment to start a run.</p>
                </div>
              )}
            </>
          ),
          overview,
          mandate,
          schedule: schedule ?? <p>Connect an agent deployment to view the trigger.</p>,
          history: history ?? <p>Run history and transaction events will appear here.</p>,
          forecast: forecast ?? <p>Connect an agent deployment with forecast snapshots to view scenarios.</p>,
          audit: audit ?? (
            <p>Audit messages will appear when HCS is configured and the agent publishes run evidence.</p>
          ),
        }}
      />
    </>
  );
}
