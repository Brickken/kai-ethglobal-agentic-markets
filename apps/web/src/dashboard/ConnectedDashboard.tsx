import { isKaiChainId, kaiChains } from '@kai/shared';
import { type AgentHealth, type AgentMandate, readAgentHealth, readAgentMandate } from '../server/agentReads';
import { DashboardPanels, Details, type IDetail } from './DashboardPanels';

function NetworkDetails({ health }: { health: AgentHealth }) {
  const { chainId } = health;
  const chainName = chainId === 31337 ? 'Anvil' : isKaiChainId(chainId) ? kaiChains[chainId].name : 'EVM network';
  const rows: IDetail[] = [
    { label: 'Network', value: `${chainName} (${chainId})` },
    {
      label: 'Skill',
      value: health.skill === 'treasury-transfer' ? 'Treasury Transfer' : (health.skill ?? 'None selected'),
    },
    { label: 'Agent service', value: health.runsEnabled ? 'Runs enabled' : 'Runs unavailable' },
  ];
  if (health.agent) rows.push({ label: 'Agent', value: health.agent });
  if (health.principal) rows.push({ label: 'Principal', value: health.principal });
  if (health.executor) rows.push({ label: 'Executor', value: health.executor });

  return <Details rows={rows} />;
}

function amount(value: string | null | undefined, symbol?: string) {
  if (value === null) return 'Unlimited';
  if (value === undefined) return 'Unavailable';
  return symbol ? `${value} ${symbol}` : value;
}

function MandateDetails({ mandate }: { mandate: AgentMandate }) {
  if (!mandate.exists) return <p>No mandate has been granted for this contract.</p>;

  const status = mandate.revoked ? 'Revoked' : mandate.agentFrozen || mandate.principalFrozen ? 'Frozen' : 'Recorded';
  const rows: IDetail[] = [
    { label: 'Status', value: status },
    { label: 'Contract', value: mandate.target },
  ];
  if (mandate.treasury) rows.push({ label: 'Allowed treasury', value: mandate.treasury });
  if (mandate.token) {
    const { executorBalanceFormatted, treasuryBalanceFormatted, symbol } = mandate.token;
    rows.push({ label: 'Executor balance', value: amount(executorBalanceFormatted, symbol) });
    rows.push({ label: 'Treasury balance', value: amount(treasuryBalanceFormatted, symbol) });
  }

  for (const [index, limit] of mandate.limits.entries()) {
    const label = mandate.limits.length === 1 ? '' : ` ${index + 1}`;
    rows.push({
      label: `Per-transaction cap${label}`,
      value: amount(limit.maxTransactionValueFormatted, limit.assetSymbol),
    });
    rows.push({
      label: `Remaining allowance${label}`,
      value: amount(limit.remainingCumulativeValueFormatted, limit.assetSymbol),
    });
  }

  return <Details rows={rows} />;
}

async function loadMandate(health: AgentHealth) {
  if (health.treasuryTransfer) return readAgentMandate();

  const targets = Object.values(health.tokens);
  const target = health.tokens.DEMO ?? (targets.length === 1 ? targets[0] : undefined);
  return target ? readAgentMandate(target) : null;
}

export async function ConnectedDashboard() {
  const health = await readAgentHealth();
  if (!health.ok) {
    return (
      <DashboardPanels overview={<p role="alert">{health.message}</p>} mandate={<p>Agent connection required.</p>} />
    );
  }

  const mandate = await loadMandate(health.data);
  const audit = health.data.hcs;
  let mandatePanel = <p>Configure a demo token in the agent deployment to look up its mandate.</p>;
  if (mandate) {
    mandatePanel = mandate.ok ? <MandateDetails mandate={mandate.data} /> : <p role="alert">{mandate.message}</p>;
  }

  return (
    <DashboardPanels
      overview={<NetworkDetails health={health.data} />}
      mandate={mandatePanel}
      audit={
        audit?.enabled ? (
          <Details
            rows={[
              { label: 'Status', value: 'Enabled' },
              { label: 'Topic', value: audit.topicId ?? 'Unavailable' },
              { label: 'Pending messages', value: audit.pendingCount?.toString() ?? 'Unavailable' },
            ]}
          />
        ) : (
          <p>HCS is disabled for this deployment.</p>
        )
      }
    />
  );
}
