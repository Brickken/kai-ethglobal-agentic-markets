import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { DashboardShell } from '@/dashboard/DashboardShell';
import dashboard from '@/dashboard/dashboard.module.css';
import '@/app/globals.css';
import evidence from '../docs/demo/EVIDENCE.json';
import { GuestWorkspace } from './GuestWorkspace';
import { MandateTerminal } from './MandateTerminal';
import { formatExpiry, formatKusd, loadMandate, type LiveMandate } from './hedera';
import styles from './guest.module.css';

const demo = evidence.hederaTestnet;
const hashscan = 'https://hashscan.io/testnet';

type Detail = { label: string; value: string };
type MandateState = { status: 'loading' } | { status: 'ready'; mandate: LiveMandate } | { status: 'error' };

function Details({ entries }: { entries: Detail[] }) {
  return (
    <dl className={dashboard.details}>
      {entries.map(({ label, value }) => (
        <div className={dashboard.row} key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function RecordedTimeline() {
  return (
    <ol className={styles.timeline}>
      <li>
        <p data-tone="pass">100 KUSD · Confirmed</p>
        <a href={`${hashscan}/transaction/${demo.success.hash}`}>View transfer receipt ↗</a>
      </li>
      <li>
        <p data-tone="blocked">1,500 KUSD · {demo.revert.reason}</p>
        <a href={`${hashscan}/transaction/${demo.revert.hash}`}>View reverted receipt ↗</a>
      </li>
    </ol>
  );
}

function App() {
  const [read, setRead] = useState<MandateState>({ status: 'loading' });
  const [request, setRequest] = useState(0);
  const mandate = read.status === 'ready' ? read.mandate : undefined;

  useEffect(() => {
    let current = true;
    loadMandate().then(
      (result) => {
        if (current) setRead({ status: 'ready', mandate: result });
      },
      () => {
        if (current) setRead({ status: 'error' });
      },
    );
    return () => {
      current = false;
    };
  }, [request]);

  const status = {
    loading: 'Reading Hedera Testnet…',
    ready: 'Hedera Testnet · Live reads',
    error: 'Live mandate unavailable. Refresh to retry.',
  }[read.status];

  return (
    <DashboardShell
      account={
        <a className={dashboard.button} href="https://github.com/Brickken/kai-ethglobal-agentic-markets">
          GitHub ↗
        </a>
      }
    >
      <h1 className={dashboard.title}>Treasury Transfer</h1>
      <GuestWorkspace
        panels={{
          run: <MandateTerminal key={request} mandate={mandate} />,
          overview: (
            <div className={styles.stack}>
              <p role="status">{status}</p>
              <Details
                entries={[
                  { label: 'Asset', value: 'KUSD' },
                  { label: 'Policy', value: 'ERC-8226' },
                ]}
              />
              <button
                type="button"
                className={dashboard.button}
                disabled={read.status === 'loading'}
                onClick={() => {
                  setRead({ status: 'loading' });
                  setRequest((previous) => previous + 1);
                }}
              >
                Refresh mandate
              </button>
            </div>
          ),
          mandate: (
            <Details
              entries={[
                { label: 'Per-transaction cap', value: mandate ? formatKusd(mandate.perTransaction) : '—' },
                { label: 'Remaining allowance', value: mandate ? formatKusd(mandate.remaining) : '—' },
                { label: 'Approved treasury', value: mandate?.recipient ?? '—' },
              ]}
            />
          ),
          schedule: (
            <Details entries={[{ label: 'Expires', value: mandate ? formatExpiry(mandate.validUntil) : '—' }]} />
          ),
          history: <RecordedTimeline />,
          audit: (
            <div className={styles.stack}>
              <p>Two recorded outcomes</p>
              <a href={`${hashscan}/topic/${demo.topic}`}>View topic {demo.topic} ↗</a>
            </div>
          ),
        }}
      />
    </DashboardShell>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
