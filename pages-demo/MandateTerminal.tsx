import { useState, type FormEvent } from 'react';
import { renderHourglass } from '@/dashboard/hourglassArt';
import consoleStyles from '@/dashboard/operatorConsole.module.css';
import { checkMandate, formatKusd, parseAmount, type LiveMandate } from './hedera';
import styles from './guest.module.css';

const presets = [
  { amount: '100', label: '100 KUSD' },
  { amount: '1500', label: '1,500 KUSD' },
];

export function MandateTerminal({ mandate }: { mandate: LiveMandate | undefined }) {
  const [amount, setAmount] = useState('100');
  const [busy, setBusy] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const [verdict, setVerdict] = useState<{ text: string; tone?: 'pass' | 'blocked' }>();
  const hourglass = renderHourglass({ top: mandate?.allowanceFraction ?? 0, flowing: false, frame: 0 }).join('\n');

  function updateAmount(value: string) {
    setAmount(value);
    setVerdict(undefined);
    setInvalid(false);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!mandate || busy) return;
    const requested = parseAmount(amount);
    if (requested === null) {
      setInvalid(true);
      setVerdict({ text: 'Enter a positive amount with up to 15 whole digits and 6 decimal places.', tone: 'blocked' });
      return;
    }

    setBusy(true);
    setVerdict({ text: 'Checking RAMS on Hedera Testnet…' });
    try {
      const { allowed, reason, description } = await checkMandate(mandate, requested);
      const label = allowed ? 'Allowed' : `Blocked · ${reason}`;
      setVerdict({
        text: `${label} · ${formatKusd(requested)}. ${description}`,
        tone: allowed ? 'pass' : 'blocked',
      });
    } catch {
      setVerdict({ text: 'The network check failed. Try Check mandate again.', tone: 'blocked' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={consoleStyles.screen}>
      <p className={consoleStyles.subtitle}>RAMS operator console</p>
      <div className={consoleStyles.matrix}>
        <figure className={consoleStyles.glass}>
          <figcaption>Allowance</figcaption>
          <pre aria-hidden>{hourglass}</pre>
          <span>{mandate ? formatKusd(mandate.remaining) : 'Unavailable'}</span>
        </figure>
        <fieldset className={consoleStyles.commands} disabled={busy || !mandate}>
          <legend>Transfer presets</legend>
          {presets.map((preset, index) => (
            <button
              type="button"
              className={`${consoleStyles.command} ${styles.preset}`}
              key={preset.amount}
              aria-label={`Use ${preset.label}`}
              aria-pressed={amount === preset.amount}
              onClick={() => updateAmount(preset.amount)}
            >
              <span>{String(index + 1).padStart(2, '0')}</span>
              <span>{preset.label}</span>
            </button>
          ))}
        </fieldset>
      </div>
      <form className={styles.checkForm} onSubmit={submit} noValidate>
        <label htmlFor="amount">Transfer amount in KUSD</label>
        <div className={`${consoleStyles.prompt} ${styles.checkPrompt}`}>
          <span aria-hidden>kai:~$</span>
          <input
            id="amount"
            value={amount}
            inputMode="decimal"
            maxLength={24}
            autoComplete="off"
            disabled={busy || !mandate}
            aria-invalid={invalid}
            onChange={(event) => updateAmount(event.currentTarget.value)}
          />
          <button type="submit" disabled={busy || !mandate}>
            Check mandate
          </button>
        </div>
      </form>
      <p className={styles.verdict} role="status" data-tone={verdict?.tone}>
        {verdict?.text ?? 'Read-only check on Hedera Testnet. No wallet or gas required.'}
      </p>
    </div>
  );
}
