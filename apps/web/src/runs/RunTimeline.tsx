import type { RunEvent } from './contracts';
import { isTransactionEvent, timelineEntries, type ITimelineEntry } from './runState';
import styles from './runs.module.css';

const reasonLabels = {
  preflight: 'Preflight · before broadcast',
  simulation: 'Simulation · before broadcast',
  onchain_revert_data: 'On-chain revert data',
  parent_block_replay: 'Estimated from parent-block replay',
  receipt_status: 'Failed receipt · no decoded reason',
};

function eventLabel(event: RunEvent) {
  switch (event.kind) {
    case 'run_started':
      return 'Run started';
    case 'run_completed':
      return 'Run completed';
    case 'run_failed':
      return 'Run failed';
    case 'tool_called':
      return 'Tool called';
    case 'mandate_checked':
      return event.ok ? 'Mandate check passed' : 'Mandate check blocked';
    case 'tx_pending':
      return 'Transaction prepared';
    case 'tx_submitted':
      return 'Transaction pending';
    case 'tx_confirmed':
      return event.status === 'success' ? 'Transaction confirmed' : 'Transaction reverted';
    case 'tx_blocked':
      return event.stage === 'onchain' ? 'Transaction reverted' : 'Transfer blocked';
    case 'audit_published':
      return 'HCS audit published';
    case 'audit_failed':
      return 'HCS audit failed';
    default:
      return 'Agent activity';
  }
}

function eventTone(event: RunEvent) {
  const failed = event.kind === 'run_failed' || event.kind === 'audit_failed';
  if (event.kind === 'tx_blocked' || failed) return 'bad';
  if (event.kind === 'tx_confirmed') return event.status === 'success' ? 'ok' : 'bad';
  if (event.kind === 'tx_submitted' || event.kind === 'tx_pending') return 'pending';
  return undefined;
}

function explorerLink(value: string | undefined) {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:') return url.href;
  } catch {
    return undefined;
  }
}

const amount = (value: string, symbol: string | undefined) => (symbol ? `${value} ${symbol}` : value);

function TransactionDetails({ event, blockNumber }: { event: RunEvent; blockNumber?: string }) {
  if (!isTransactionEvent(event)) return null;
  const link = explorerLink(event.explorerUrl);
  const source =
    event.kind === 'tx_blocked'
      ? (event.reasonSource ?? (event.stage === 'onchain' ? 'receipt_status' : event.stage))
      : undefined;
  const cap = event.perTransactionCapFormatted;
  return (
    <>
      {event.kind === 'tx_blocked' && (
        <p>
          <code>{event.reason}</code>
          {source && ` · ${reasonLabels[source]}`}
        </p>
      )}
      {event.amountFormatted !== undefined && <p>Amount {amount(event.amountFormatted, event.tokenSymbol)}</p>}
      {cap !== undefined && <p>Per-transaction cap {cap === null ? 'Unlimited' : amount(cap, event.tokenSymbol)}</p>}
      {event.treasuryBalanceFormatted !== undefined && (
        <p>Treasury balance {amount(event.treasuryBalanceFormatted, event.tokenSymbol)}</p>
      )}
      {blockNumber && <p>Block {blockNumber}</p>}
      {event.hash && (
        <p className={styles.data}>
          {link ? (
            <a href={link} target="_blank" rel="noreferrer" title="Open transaction in explorer">
              <code>{event.hash}</code>
            </a>
          ) : (
            <code>{event.hash}</code>
          )}
        </p>
      )}
    </>
  );
}

function TimelineEntry({ entry }: { entry: ITimelineEntry }) {
  const { event, blockNumber } = entry;
  return (
    <li className={styles.event} data-event-id={event.id} data-tone={eventTone(event)}>
      <div className={styles.eventHeader}>
        <strong>{eventLabel(event)}</strong>
        <time dateTime={event.ts}>{event.ts.slice(11, 19)} UTC</time>
      </div>
      {event.kind === 'tool_called' && (
        <p>
          <code>{event.tool}</code>
        </p>
      )}
      {event.kind === 'mandate_checked' && !event.ok && (
        <p>
          <code>{event.reason}</code>
        </p>
      )}
      {event.kind === 'run_completed' && <p>{event.summary}</p>}
      {event.kind === 'run_failed' && <p>The agent reported a failed run.</p>}
      <TransactionDetails event={event} blockNumber={blockNumber} />
    </li>
  );
}

export function RunTimeline({ events }: { events: readonly RunEvent[] }) {
  const entries = timelineEntries(events);
  if (!entries.length) return <p className={styles.muted}>No events for this run yet.</p>;

  return (
    <ol className={styles.events} aria-label="Run events">
      {entries.map((entry) => (
        <TimelineEntry entry={entry} key={entry.key} />
      ))}
    </ol>
  );
}
