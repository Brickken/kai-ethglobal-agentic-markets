'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { runListSchema, type Run, type RunEvent } from './contracts';
import { fetchHistory, submitRun } from './runClient';
import { changesMandateState, decodeEvent, mergeEvents, pendingTransaction, runHistory } from './runState';

type Connection = 'loading' | 'connecting' | 'live' | 'reconnecting' | 'offline';

export function useRunWorkspace(chainId: number, initialRunId: string | undefined) {
  const router = useRouter();
  const [runs, setRuns] = useState<Run[]>([]);
  const [events, setEvents] = useState<RunEvent[]>([]);
  const [selectedId, setSelectedId] = useState(initialRunId);
  const [connection, setConnection] = useState<Connection>('loading');
  const [connectionError, setConnectionError] = useState<string>();
  const [submissionError, setSubmissionError] = useState<string>();
  const [pendingHash, setPendingHash] = useState<string>();
  const [sending, setSending] = useState(false);
  const [revision, setRevision] = useState(0);
  const submitting = useRef(false);

  function refreshHistory() {
    setConnection('loading');
    setConnectionError(undefined);
    setRevision((value) => value + 1);
  }

  useEffect(() => {
    const controller = new AbortController();
    let stream: EventSource | undefined;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    let connectedBefore = false;
    let reconnectAttempt = 0;
    let cursor = 0;

    function connect() {
      if (controller.signal.aborted) return;
      const source = new EventSource(`/api/kai/events/stream?afterId=${cursor}`);
      stream = source;
      source.onopen = () => {
        reconnectAttempt = 0;
        setConnection('live');
        if (connectedBefore) {
          fetch('/api/kai/runs', { signal: controller.signal, cache: 'no-store' })
            .then(async (response) => {
              if (!response.ok) return;
              const latest = runListSchema.safeParse(await response.json());
              if (latest.success && !controller.signal.aborted) setRuns(latest.data);
            })
            .catch(() => undefined);
        }
        connectedBefore = true;
      };
      source.onmessage = ({ data }) => {
        try {
          const event = decodeEvent(JSON.parse(data));
          if (!event) return;
          cursor = Math.max(cursor, Number(event.id));
          setEvents((current) => mergeEvents(current, [event]));
          if (changesMandateState(event)) router.refresh();
        } catch {
          // Ignore an invalid frame and keep consuming the stream.
        }
      };
      source.onerror = () => {
        if (controller.signal.aborted) return;
        if (source.readyState !== EventSource.CLOSED) {
          setConnection('reconnecting');
          return;
        }
        // A proxy error can close EventSource permanently during an agent restart.
        // Recreate it from the last accepted cursor once the agent is reachable.
        if (reconnectAttempt >= 4) {
          setConnection('offline');
          return;
        }
        setConnection('reconnecting');
        reconnectTimer = setTimeout(connect, 750 * 2 ** reconnectAttempt++);
      };
    }

    fetchHistory(controller.signal)
      .then(({ runs: history, events: past, afterId }) => {
        if (controller.signal.aborted) return;
        setRuns(history);
        setEvents(past);
        cursor = afterId;
        setConnection('connecting');
        connect();
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setConnection('offline');
        setConnectionError(error instanceof Error ? error.message : 'Run history is currently unavailable.');
      });

    return () => {
      controller.abort();
      clearTimeout(reconnectTimer);
      stream?.close();
    };
  }, [revision, router]);

  const history = useMemo(() => runHistory(runs, events), [runs, events]);
  const activeRun = history.find((run) => run.status === 'running');
  const pending = useMemo(() => pendingTransaction(events, chainId), [events, chainId]);
  const selected = history.find((run) => run.id === selectedId) ?? activeRun ?? history[0];
  const selectedEvents = selected ? events.filter((event) => event.runId === selected.id) : [];
  const pendingConfirmed =
    pendingHash &&
    events.some((event) => event.kind === 'tx_confirmed' && event.hash.toLowerCase() === pendingHash.toLowerCase());
  const unresolvedHash = pending?.hash ?? (pendingConfirmed ? undefined : pendingHash);
  const ready = connection === 'live' || connection === 'connecting';

  function selectRun(id: string) {
    setSelectedId(id);
    const url = new URL(location.href);
    url.searchParams.set('run', id);
    window.history.replaceState(null, '', url);
  }

  async function start(goal: string) {
    if (!ready || submitting.current) return;
    if (activeRun || unresolvedHash) return;
    submitting.current = true;
    setSending(true);
    setSubmissionError(undefined);
    try {
      const result = await submitRun(goal);
      if (result.status === 'started') {
        setRuns((current) => [...current.filter((run) => run.id !== result.run.id), result.run]);
        selectRun(result.run.id);
      } else if (result.status === 'busy') {
        if (result.runId) selectRun(result.runId);
        setSubmissionError('The agent already has a run starting or in progress.');
        refreshHistory();
      } else if (result.status === 'pending') {
        setPendingHash(result.hash);
        refreshHistory();
      } else {
        setSubmissionError(result.message);
      }
    } catch {
      setSubmissionError('Run submission could not be confirmed. Check the history before trying again.');
      refreshHistory();
    } finally {
      submitting.current = false;
      setSending(false);
    }
  }

  return {
    history,
    activeRun,
    selected,
    selectedEvents,
    connection,
    connectionError,
    submissionError,
    sending,
    unresolvedHash,
    pendingRunId: pending?.runId,
    ready,
    selectRun,
    start,
    refreshHistory,
  };
}
