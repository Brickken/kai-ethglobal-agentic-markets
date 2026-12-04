'use client';

import { useRuns } from './RunWorkspace';
import { RunTimeline } from './RunTimeline';
import chrome from '@/dashboard/dashboard.module.css';
import styles from './runs.module.css';

const connectionLabels = {
  loading: 'Loading run history…',
  connecting: 'Connecting to the live timeline…',
  live: 'Live',
  reconnecting: 'Reconnecting…',
  offline: 'Disconnected',
};

export function ConsoleRunStatus() {
  const { selected } = useRuns();
  return selected ? selected.status : 'No run loaded';
}

export function RunHistory() {
  const { history, selected, selectedEvents, connection, connectionError, selectRun, refreshHistory } = useRuns();
  return (
    <div className={styles.history}>
      <div className={styles.eventHeader}>
        <p role="status" className={styles.connection} data-connected={connection === 'live'}>
          {connectionLabels[connection]}
        </p>
        {(connection === 'offline' || connection === 'reconnecting') && (
          <button type="button" className={chrome.button} onClick={refreshHistory}>
            Reconnect
          </button>
        )}
      </div>
      {connectionError && (
        <p className={styles.error} role="alert">
          {connectionError}
        </p>
      )}
      {history.length > 0 && selected ? (
        <div className={styles.historyColumns}>
          <ul className={styles.runList} aria-label="Run history">
            {history.map((run) => (
              <li key={run.id}>
                <button
                  type="button"
                  className={styles.runEntry}
                  aria-current={run.id === selected.id ? 'true' : undefined}
                  onClick={() => selectRun(run.id)}
                >
                  <span>{run.goal}</span>
                  <small>
                    {run.source && (run.source === 'interval' ? 'Scheduled · ' : 'Manual · ')}
                    {run.status} · <time dateTime={run.startedAt}>{run.startedAt.slice(11, 19)} UTC</time>
                  </small>
                </button>
              </li>
            ))}
          </ul>
          <section aria-label="Selected run" className={styles.selected}>
            <h3>{selected.goal}</h3>
            <p className={styles.data}>
              Run <code>{selected.id}</code> · {selected.status}
            </p>
            <RunTimeline events={selectedEvents} />
          </section>
        </div>
      ) : (
        connection === 'live' && (
          <p className={styles.muted}>No runs yet. Run a goal or wait for the next scheduled run.</p>
        )
      )}
    </div>
  );
}
