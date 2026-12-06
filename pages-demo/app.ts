import { checkMandate, formatExpiry, formatKusd, loadMandate, parseAmount } from './hedera';

const form = document.querySelector<HTMLFormElement>('#mandate-form')!;
const amount = document.querySelector<HTMLInputElement>('#amount')!;
const controls = document.querySelector<HTMLFieldSetElement>('#controls')!;
const refresh = document.querySelector<HTMLButtonElement>('#refresh')!;
const chainStatus = document.querySelector<HTMLElement>('#chain-status')!;
const result = document.querySelector<HTMLElement>('#verdict')!;
const perTransaction = document.querySelector<HTMLElement>('#per-transaction')!;
const remaining = document.querySelector<HTMLElement>('#remaining')!;
const recipient = document.querySelector<HTMLElement>('#recipient')!;
const expires = document.querySelector<HTMLElement>('#expires')!;

let mandate: Awaited<ReturnType<typeof loadMandate>> | undefined;

function showVerdict(message: string, state = 'idle') {
  result.dataset.state = state;
  result.textContent = message;
}

async function refreshMandate() {
  mandate = undefined;
  controls.disabled = true;
  refresh.disabled = true;
  chainStatus.dataset.state = 'loading';
  chainStatus.textContent = 'Reading Hedera Testnet…';
  showVerdict('Choose an amount to check the mandate.');
  for (const field of [perTransaction, remaining, recipient, expires]) field.textContent = '—';

  try {
    mandate = await loadMandate();
    perTransaction.textContent = formatKusd(mandate.perTransaction);
    remaining.textContent = formatKusd(mandate.remaining);
    recipient.textContent = mandate.recipient;
    expires.textContent = formatExpiry(mandate.validUntil);
    chainStatus.dataset.state = 'ready';
    chainStatus.textContent = 'Hedera Testnet · Live reads';
    controls.disabled = false;
  } catch {
    chainStatus.dataset.state = 'error';
    chainStatus.textContent = 'Live mandate unavailable. Refresh to retry.';
  } finally {
    refresh.disabled = false;
  }
}

for (const preset of document.querySelectorAll<HTMLButtonElement>('button[data-amount]')) {
  preset.addEventListener('click', () => {
    amount.value = preset.dataset.amount ?? '';
    amount.dispatchEvent(new Event('input'));
    amount.focus();
  });
}

amount.addEventListener('input', () => {
  amount.removeAttribute('aria-invalid');
  showVerdict('Ready to check the mandate.');
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!mandate || controls.disabled) return;
  const requested = parseAmount(amount.value);
  if (requested === null) {
    amount.setAttribute('aria-invalid', 'true');
    showVerdict('Enter a positive amount with up to 15 whole digits and 6 decimal places.', 'error');
    amount.focus();
    return;
  }

  controls.disabled = true;
  refresh.disabled = true;
  showVerdict('Checking RAMS on Hedera Testnet…');

  try {
    const { allowed, reason, description } = await checkMandate(mandate, requested);
    const label = allowed ? 'Allowed' : `Blocked · ${reason}`;
    showVerdict(`${label} · ${formatKusd(requested)}. ${description}`, allowed ? 'ready' : 'error');
  } catch {
    showVerdict('The network check failed. Try Check mandate again.', 'error');
  } finally {
    controls.disabled = false;
    refresh.disabled = false;
  }
});

refresh.addEventListener('click', refreshMandate);
void refreshMandate();
