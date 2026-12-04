'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { WaitForTransactionReceiptTimeoutError, type Address, type Hash, type TransactionReceipt } from 'viem';
import { Details } from '@/dashboard/DashboardPanels';
import dashboard from '@/dashboard/dashboard.module.css';
import { inspectAbi, transferSignature, type TransferDraft } from './mandateDraft';
import { grantTransferMandate, inspectTarget, readMandateReceipt, type MandateConnection } from './mandateWallet';
import styles from './mandateBuilder.module.css';

const draftFields = [
  ['recipient', 'Allowed recipient address'],
  ['perTransaction', 'Per-transaction cap (tokens)'],
  ['cumulative', 'Cumulative cap (tokens)'],
  ['hours', 'Validity in hours'],
] as const;

const receiptMessages = {
  pending: 'Transaction broadcast',
  success: 'Mandate confirmed',
  reverted: 'Mandate transaction reverted',
} as const;

export function MandateBuilder({ connection, treasury }: { connection: MandateConnection; treasury?: Address }) {
  const router = useRouter();
  const [target, setTarget] = useState('');
  const [abi, setAbi] = useState('');
  const [inspection, setInspection] = useState<{ target: Address; functions: ReturnType<typeof inspectAbi> }>();
  const [selected, setSelected] = useState(false);
  const [draft, setDraft] = useState<TransferDraft>({
    recipient: treasury ?? '',
    perTransaction: '',
    cumulative: '',
    hours: '24',
  });
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [broadcast, setBroadcast] = useState<{ hash: Hash; chainId: number }>();
  const [receiptStatus, setReceiptStatus] = useState<keyof typeof receiptMessages>('pending');
  const [error, setError] = useState('');
  const hash = broadcast?.hash;
  const receiptMessage = busy ? 'Waiting for chain confirmation' : receiptMessages[receiptStatus];
  const supportsTransfer = inspection?.functions.some(
    (fn) => fn.signature === transferSignature && fn.stateMutability === 'nonpayable',
  );

  async function inspect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const functions = inspectAbi(abi);
      const address = await inspectTarget(connection.chainId, target);
      setInspection({ target: address, functions });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Contract inspection failed.');
    } finally {
      setBusy(false);
    }
  }

  function applyReceipt(receipt: TransactionReceipt) {
    setReceiptStatus(receipt.status);
    if (receipt.status === 'success') router.refresh();
  }

  function editGrant() {
    setBroadcast(undefined);
    setReceiptStatus('pending');
    setError('');
    setReview(false);
  }

  async function grant() {
    if (!inspection || !review) return;
    if (busy || hash) return;
    setBusy(true);
    setError('');
    try {
      const receipt = await grantTransferMandate(connection, inspection.target, draft, (hash) =>
        setBroadcast({ hash, chainId: connection.chainId }),
      );
      applyReceipt(receipt);
    } catch (failure) {
      if (failure instanceof WaitForTransactionReceiptTimeoutError) {
        setError('Confirmation is taking longer than expected. Check the original transaction again.');
        return;
      }
      const message = failure instanceof Error ? failure.message.split('\n')[0] : undefined;
      setError(message ?? 'Could not confirm the mandate.');
    } finally {
      setBusy(false);
    }
  }

  async function checkConfirmation() {
    if (!broadcast || busy) return;
    if (receiptStatus !== 'pending') return;
    setBusy(true);
    setError('');
    try {
      const receipt = await readMandateReceipt(broadcast.chainId, broadcast.hash);
      if (receipt) applyReceipt(receipt);
      else setError('The transaction is still awaiting a receipt.');
    } catch (failure) {
      const message = failure instanceof Error ? failure.message.split('\n')[0] : undefined;
      setError(message ?? 'Could not read the transaction receipt.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className={styles.builder}>
      <summary>Build a mandate</summary>
      {!inspection && (
        <form className={styles.form} onSubmit={inspect}>
          <label>
            Contract address
            <input required value={target} onChange={(event) => setTarget(event.target.value)} />
          </label>
          <label>
            Contract ABI (optional for ERC-20)
            <textarea maxLength={100_000} value={abi} onChange={(event) => setAbi(event.target.value)} />
          </label>
          <button type="submit" className={dashboard.button} disabled={busy}>
            Inspect contract
          </button>
        </form>
      )}
      {inspection && !review && (
        <div className={styles.form}>
          <p>Contract {inspection.target}</p>
          <ul className={styles.functions}>
            {inspection.functions.map((fn) => (
              <li key={fn.signature}>
                <code>{fn.signature}</code>
                <span>{fn.inputs.map((input) => input.name || input.type).join(', ') || 'No arguments'}</span>
                {fn.signature === transferSignature && fn.stateMutability === 'nonpayable' && (
                  <label>
                    <input type="checkbox" checked={selected} onChange={(event) => setSelected(event.target.checked)} />{' '}
                    Allow ERC-20 transfer · amount argument 2
                  </label>
                )}
              </li>
            ))}
          </ul>
          <p>
            Grantable action for this deployment is ERC-20 transfer with a fixed recipient and finite spending caps.
          </p>
          {!supportsTransfer && (
            <p>
              This ABI needs transfer(address,uint256) to build a transfer mandate. Change the contract or ABI to
              continue.
            </p>
          )}
          {!connection.referenceTarget && (
            <p>A reference mandate is needed to load the principal’s on-chain compliance profile.</p>
          )}
          {selected && (
            <form
              className={styles.form}
              onSubmit={(event) => {
                event.preventDefault();
                setReview(true);
              }}
            >
              {draftFields.map(([name, label]) => (
                <label key={name}>
                  {label}
                  <input
                    required
                    value={draft[name]}
                    onChange={(event) => setDraft({ ...draft, [name]: event.target.value })}
                  />
                </label>
              ))}
              <button type="submit" className={dashboard.button} disabled={!connection.referenceTarget}>
                Review grant
              </button>
            </form>
          )}
          <button
            type="button"
            className={dashboard.button}
            onClick={() => {
              setInspection(undefined);
              setSelected(false);
              setError('');
            }}
          >
            Change contract
          </button>
        </div>
      )}
      {inspection && review && (
        <div className={styles.form}>
          <Details
            rows={[
              { label: 'Chain ID', value: String(connection.chainId) },
              { label: 'RAMS registry', value: connection.registry },
              { label: 'Principal', value: connection.principal },
              { label: 'Agent', value: connection.agent },
              { label: 'Contract', value: inspection.target },
              { label: 'Action', value: transferSignature },
              ...draftFields.map(([name, label]) => ({ label, value: draft[name] })),
            ]}
          />
          {!hash && (
            <div className={styles.actions}>
              <button type="button" className={dashboard.button} disabled={busy} onClick={editGrant}>
                Edit grant
              </button>
              <button type="button" className={dashboard.button} disabled={busy} onClick={() => void grant()}>
                {busy ? 'Waiting for wallet…' : 'Grant with principal wallet'}
              </button>
            </div>
          )}
          {hash && (
            <p role="status">
              {receiptMessage} · {hash}
            </p>
          )}
          {hash && receiptStatus === 'pending' && !busy && (
            <button type="button" className={dashboard.button} onClick={() => void checkConfirmation()}>
              Check confirmation
            </button>
          )}
          {receiptStatus === 'reverted' && (
            <button type="button" className={dashboard.button} onClick={editGrant}>
              Edit grant
            </button>
          )}
          {receiptStatus === 'success' && (
            <button
              type="button"
              className={dashboard.button}
              onClick={() => {
                setTarget('');
                setAbi('');
                setInspection(undefined);
                setSelected(false);
                editGrant();
              }}
            >
              Build another mandate
            </button>
          )}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
