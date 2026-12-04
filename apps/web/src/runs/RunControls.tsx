'use client';

import { type FormEvent, useState } from 'react';
import { TreasurySkill } from '@/skills/TreasurySkill';
import type { TreasuryContext } from '@/skills/treasuryTransfer';
import { maxGoalLength } from './contracts';
import { useRuns } from './RunWorkspace';
import chrome from '@/dashboard/dashboard.module.css';
import styles from './runs.module.css';

interface IRunControlsProps {
  enabled: boolean;
  rehearsalGoal?: string;
  treasuryContext?: TreasuryContext;
  configuredSkill?: string | null;
}

export function RunControls({ enabled, rehearsalGoal, treasuryContext, configuredSkill }: IRunControlsProps) {
  const [goal, setGoal] = useState('');
  const { activeRun, sending, ready, unresolvedHash, pendingRunId, submissionError, start, selectRun } = useRuns();
  const status = !enabled
    ? 'The agent has disabled run submission.'
    : activeRun
      ? 'A run is already in progress.'
      : unresolvedHash
        ? 'Waiting for the original transaction receipt.'
        : !ready
          ? 'Connect to the live timeline to start a run.'
          : undefined;
  const canSubmit = enabled && ready && !activeRun && !unresolvedHash && !sending && Boolean(goal.trim());

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (canSubmit) void start(goal);
  }

  return (
    <form className={styles.form} onSubmit={submit}>
      <TreasurySkill context={treasuryContext} configuredSkill={configuredSkill} onPrepare={setGoal} />
      <label htmlFor="run-goal">Run goal</label>
      <textarea
        id="run-goal"
        value={goal}
        onChange={(event) => setGoal(event.target.value)}
        maxLength={maxGoalLength}
        rows={3}
        placeholder="Describe what the agent should do"
      />
      <div className={styles.controls}>
        <button type="submit" className={chrome.button} disabled={!canSubmit}>
          {sending ? 'Submitting…' : 'Run once'}
        </button>
        {rehearsalGoal && (
          <button type="button" className={chrome.button} onClick={() => setGoal(rehearsalGoal)}>
            Use Anvil rehearsal goal
          </button>
        )}
      </div>
      {status && (
        <p className={styles.muted} role="status">
          {status}
        </p>
      )}
      {unresolvedHash && (
        <p className={styles.data}>
          Pending transaction <code>{unresolvedHash}</code>
        </p>
      )}
      {pendingRunId && (
        <button type="button" className={chrome.button} onClick={() => selectRun(pendingRunId)}>
          View pending run
        </button>
      )}
      {submissionError && (
        <p className={styles.error} role="alert">
          {submissionError}
        </p>
      )}
    </form>
  );
}
