'use client';

import { useState } from 'react';
import dashboard from '@/dashboard/dashboard.module.css';
import styles from '@/runs/runs.module.css';
import { treasuryTransferGoal, type TreasuryContext } from './treasuryTransfer';

export function TreasurySkill({
  context,
  configuredSkill,
  onPrepare,
}: {
  context?: TreasuryContext;
  configuredSkill?: string | null;
  onPrepare: (goal: string) => void;
}) {
  const [amount, setAmount] = useState('');
  const [template, setTemplate] = useState('');
  const goal = context ? treasuryTransferGoal(amount, context) : undefined;

  return (
    <>
      <label htmlFor="skill-template">Skill template</label>
      <select id="skill-template" value={template} onChange={(event) => setTemplate(event.target.value)}>
        <option value="">Custom goal</option>
        <option value="treasury-transfer" disabled={!context}>
          Treasury Transfer{context ? '' : ' (unavailable)'}
        </option>
        <option value="uniswap" disabled>
          Uniswap (unavailable)
        </option>
      </select>
      {configuredSkill === 'treasury-transfer' && (
        <p className={styles.muted}>The deployment runs Treasury Transfer for every goal.</p>
      )}
      {template === 'treasury-transfer' && context && (
        <>
          <label htmlFor="treasury-amount">Transfer amount</label>
          <div className={styles.controls}>
            <input
              id="treasury-amount"
              inputMode="decimal"
              maxLength={78}
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
            />
            <button
              type="button"
              className={dashboard.button}
              disabled={!goal}
              onClick={() => {
                if (goal) onPrepare(goal);
              }}
            >
              Prepare transfer goal
            </button>
          </div>
          <p className={styles.data}>
            Treasury <code>{context.recipient}</code>
          </p>
          <p className={styles.muted}>
            Review and edit the prepared goal before running it. RAMS applies the mandate to each transaction.
          </p>
        </>
      )}
    </>
  );
}
