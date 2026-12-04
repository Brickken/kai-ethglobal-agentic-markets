'use client';

import { useEffect, useState } from 'react';
import dashboard from '@/dashboard/dashboard.module.css';
import { Details, type IDetail } from '@/dashboard/DashboardPanels';
import { useRuns } from '@/runs/RunWorkspace';
import styles from '@/runs/runs.module.css';
import { auditEvents, hasCorrelatedDemoEvidence, evidenceSchema, type RunEvidence } from './evidence';

function httpsLink(value?: string) {
  return value?.startsWith('https://') ? value : undefined;
}

function reportRows(label: string, outcome?: RunEvidence['authorized']): IDetail[] {
  if (!outcome) return [];
  return [
    { label, value: outcome.hash, href: outcome.explorerUrl },
    ...(outcome.amountFormatted
      ? [{ label: `${label} amount`, value: [outcome.amountFormatted, outcome.tokenSymbol].filter(Boolean).join(' ') }]
      : []),
    ...(outcome.reason
      ? [{ label: 'Block reason', value: [outcome.reason, outcome.reasonSource].filter(Boolean).join(' · ') }]
      : []),
  ];
}

export function RunAudit({ chainId }: { chainId: number }) {
  const { selected, selectedEvents } = useRuns();
  const runId = selected?.id;
  const audit = auditEvents(selectedEvents);
  const revision = selectedEvents.findLast((event) =>
    ['tx_confirmed', 'tx_blocked', 'audit_published', 'audit_failed'].includes(event.kind),
  )?.id;
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    runId: string;
    revision?: string;
    attempt: number;
    retryable?: boolean;
    evidence?: RunEvidence;
    message?: string;
  }>();

  useEffect(() => {
    if (!runId || !revision) return;
    const controller = new AbortController();
    async function read() {
      if (!runId) return;
      try {
        const response = await fetch(`/api/kai/runs/${encodeURIComponent(runId)}/evidence`, {
          signal: controller.signal,
          cache: 'no-store',
        });
        if (response.status === 404) {
          if (!controller.signal.aborted)
            setResult({ runId, revision, attempt, message: 'Evidence reports are unavailable from this deployment.' });
          return;
        }
        if (!response.ok) throw new Error('Evidence unavailable');
        const evidence = evidenceSchema.parse(await response.json());
        if (!controller.signal.aborted) setResult({ runId, revision, attempt, evidence });
      } catch {
        if (!controller.signal.aborted)
          setResult({ runId, revision, attempt, retryable: true, message: 'Could not load this run’s evidence.' });
      }
    }
    void read();
    return () => controller.abort();
  }, [runId, revision, attempt]);

  if (!runId) return <p>Select a run to view its audit records.</p>;
  const matchesRevision = result?.runId === runId && result.revision === revision;
  const current = matchesRevision && result.attempt === attempt ? result : undefined;
  const report = current?.evidence;
  const blockedByCap = selectedEvents.some((event) => event.kind === 'tx_blocked' && event.reason === 'OVER_TX_CAP');
  const hasDemoOutcomes = Boolean(report?.authorized && report.rejected);
  const showDemoEvidence = blockedByCap || hasDemoOutcomes;
  const correlated = report?.runId === runId && hasCorrelatedDemoEvidence(report, selectedEvents, chainId);
  const ready = correlated && report.readyForSubmission;
  return (
    <div className={styles.selected}>
      <p className={styles.data}>
        Run <code>{runId}</code>
      </p>
      {audit.length ? (
        <ul className={styles.events} aria-label="HCS messages for this run">
          {audit.map((event) => (
            <li className={styles.event} key={event.auditKey}>
              {event.kind === 'audit_published' ? (
                <Details
                  rows={[
                    { label: 'Outcome', value: event.outcome },
                    { label: 'HCS topic', value: event.topicId, href: httpsLink(event.topicExplorerUrl) },
                    { label: 'Message sequence', value: event.sequenceNumber, href: httpsLink(event.messageMirrorUrl) },
                    ...(event.hash ? [{ label: 'Transaction', value: event.hash }] : []),
                  ]}
                />
              ) : (
                <p role="status">Publication failed for an audit record. The original run status is in the timeline.</p>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p>No HCS messages recorded for this run.</p>
      )}
      {current?.message && <p role="status">{current.message}</p>}
      {current?.retryable && (
        <button type="button" className={dashboard.button} onClick={() => setAttempt((value) => value + 1)}>
          Retry evidence
        </button>
      )}
      {revision && !current && <p role="status">Loading run evidence…</p>}
      {showDemoEvidence && report && (
        <>
          <p role="status">{ready ? 'Demo evidence ready for review' : 'Demo evidence incomplete'}</p>
          {correlated && (
            <Details
              rows={[
                ...reportRows('Confirmed transfer', report.authorized),
                ...reportRows('Reverted transfer', report.rejected),
              ]}
            />
          )}
        </>
      )}
    </div>
  );
}
