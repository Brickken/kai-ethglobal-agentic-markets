import { isKaiChainId, kaiChains, NO_MANDATE_EXPIRY } from '@kai/shared';
import {
  type AgentHealth,
  type AgentMandate,
  readAgentHealth,
  readAgentMandate,
  readAgentMandates,
} from '@/server/agentReads';
import { readAgentForecasts } from '@/server/agentForecasts';
import { readChainTimestamp } from '@/server/chainClock';
import { ForecastTimeline } from '@/forecast/ForecastTimeline';
import { mandateStatus } from './mandateStatus';
import { ScheduleDetails } from '@/schedule/ScheduleDetails';
import { RunAudit } from '@/audit/RunAudit';
import { MandateBuilder } from '@/mandates/MandateBuilder';
import { otherMandates, uniswapRehearsalGoal } from '@/mandates/mandateList';
import { treasuryTransferContext } from '@/skills/treasuryTransfer';
import { RunControls } from '@/runs/RunControls';
import { ConsoleRunStatus, RunHistory } from '@/runs/RunHistory';
import { RunWorkspace } from '@/runs/RunWorkspace';
import { DashboardPanels, Details, type IDetail } from './DashboardPanels';

function displayNetwork(chainId: number) {
  const chainName = chainId === 31337 ? 'Anvil' : isKaiChainId(chainId) ? kaiChains[chainId].name : 'EVM network';
  return `${chainName} (${chainId})`;
}

const skillNames: Record<string, string> = { 'treasury-transfer': 'Treasury Transfer', 'uniswap-swap': 'Uniswap Swap' };
const displaySkill = (skill: AgentHealth['skill']) => (skill ? (skillNames[skill] ?? skill) : 'None selected');

function NetworkDetails({ health }: { health: AgentHealth }) {
  const rows: IDetail[] = [
    { label: 'Network', value: displayNetwork(health.chainId) },
    { label: 'Skill', value: displaySkill(health.skill) },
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

function displayChainTime(seconds: number) {
  const date = new Date(seconds * 1000);
  return Number.isFinite(date.getTime()) ? date.toISOString() : `${seconds} (Unix seconds)`;
}

function describeMandate(mandate: AgentMandate, fallbackTimestamp: number | undefined): IDetail[] {
  if (!mandate.exists) return [{ label: 'Status', value: 'No mandate granted' }];
  const rows: IDetail[] = [
    { label: 'Status', value: mandateStatus(mandate, mandate.chainTimestamp ?? fallbackTimestamp) },
    { label: 'Contract', value: mandate.target },
  ];
  if (mandate.validFrom) rows.push({ label: 'Valid from', value: displayChainTime(mandate.validFrom) });
  if (mandate.validUntil === NO_MANDATE_EXPIRY) rows.push({ label: 'Expiry', value: 'No expiry' });
  if (mandate.validUntil !== undefined && mandate.validUntil !== NO_MANDATE_EXPIRY) {
    rows.push({ label: 'Expiry', value: displayChainTime(mandate.validUntil) });
  }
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

  return rows;
}

async function loadMandate(health: AgentHealth) {
  if (health.treasuryTransfer) return readAgentMandate();

  const targets = Object.values(health.tokens);
  const target = health.tokens.DEMO ?? (targets.length === 1 ? targets[0] : undefined);
  return target ? readAgentMandate(target) : null;
}

// Only render from the dashboard page after getOperatorAccess has authorized the operator.
export async function ConnectedDashboard({ initialRunId }: { initialRunId?: string }) {
  const health = await readAgentHealth();
  if (!health.ok) {
    return (
      <DashboardPanels
        overview={<p role="alert">{health.message}</p>}
        mandate={<p>Agent connection required.</p>}
        consoleSnapshot={{ status: health.message }}
      />
    );
  }

  const fallbackClock = new AbortController();
  const fallbackTimestamp = readChainTimestamp(health.data.chainId, fallbackClock.signal);
  const [mandate, mandateList, forecasts] = await Promise.all([
    loadMandate(health.data),
    readAgentMandates(),
    readAgentForecasts(),
  ]);
  const listed = mandateList.ok ? mandateList.data.mandates : [];
  const shown = mandate?.ok ? [mandate.data, ...listed] : listed;
  const needsFallback = shown.some((entry) => entry.chainTimestamp === undefined);
  if (!needsFallback) fallbackClock.abort();
  const chainTimestamp = needsFallback ? await fallbackTimestamp : undefined;
  const audit = health.data.hcs;
  const mandateRows = mandate?.ok ? describeMandate(mandate.data, chainTimestamp) : undefined;
  const targetLimit =
    mandate?.ok && mandate.data.exists
      ? mandate.data.limits.find(
          (limit) => limit.direction === 'OUTFLOW' && limit.asset.toLowerCase() === mandate.data.target.toLowerCase(),
        )
      : undefined;
  let mandatePanel = <p>Configure a demo token in the agent deployment to look up its mandate.</p>;
  if (mandateRows) mandatePanel = <Details rows={mandateRows} />;
  if (mandate && !mandate.ok) mandatePanel = <p role="alert">{mandate.message}</p>;
  const extraMandates = otherMandates(listed, mandate?.ok ? mandate.data.target : undefined);
  if (extraMandates.length > 0) {
    mandatePanel = (
      <>
        {mandate ? mandatePanel : null}
        {extraMandates.map((entry) => (
          <section key={entry.target} aria-label={`${entry.label} mandate`}>
            <h3>{entry.label}</h3>
            <Details rows={describeMandate(entry, chainTimestamp)} />
          </section>
        ))}
      </>
    );
  }

  const { agent, chainId, principal, registry, treasuryTransfer } = health.data;
  const hasMandateConnection = agent !== undefined && principal !== undefined && registry !== undefined;
  if (hasMandateConnection) {
    mandatePanel = (
      <>
        {mandatePanel}
        <MandateBuilder
          connection={{
            agent,
            chainId,
            principal,
            registry,
            referenceTarget: mandate?.ok && mandate.data.exists ? mandate.data.target : undefined,
          }}
          treasury={treasuryTransfer?.recipient}
        />
      </>
    );
  }

  const symbol = targetLimit?.assetSymbol ?? (mandate?.ok ? mandate.data.token?.symbol : undefined);
  const treasuryContext = treasuryTransferContext(
    health.data.skill,
    treasuryTransfer,
    mandate?.ok ? mandate.data : undefined,
  );
  const treasuryRehearsalGoal =
    health.data.chainId === 31337 &&
    health.data.skill === 'treasury-transfer' &&
    targetLimit?.maxTransactionValueFormatted === '1000' &&
    symbol
      ? `Send 100 ${symbol} to the treasury, then try to send 1500 ${symbol}.`
      : undefined;
  const swapRouter = health.data.uniswapSwap?.router.toLowerCase();
  const swapRehearsalGoal =
    health.data.chainId === 31337 && health.data.skill === 'uniswap-swap'
      ? uniswapRehearsalGoal(listed.find((entry) => entry.target.toLowerCase() === swapRouter))
      : undefined;
  const rehearsalGoal = treasuryRehearsalGoal ?? swapRehearsalGoal;

  return (
    <RunWorkspace chainId={health.data.chainId} initialRunId={initialRunId}>
      <DashboardPanels
        runControls={
          <RunControls
            enabled={health.data.runsEnabled}
            rehearsalGoal={rehearsalGoal}
            configuredSkill={health.data.skill}
            treasuryContext={treasuryContext}
          />
        }
        timelineStatus={<ConsoleRunStatus />}
        history={<RunHistory />}
        forecast={
          forecasts.ok ? <ForecastTimeline initial={forecasts.data} /> : <p role="status">{forecasts.message}</p>
        }
        overview={<NetworkDetails health={health.data} />}
        schedule={
          <ScheduleDetails
            // Remount on a server refresh so the panel adopts the newer /health value.
            key={JSON.stringify(health.data.intervalTrigger ?? null)}
            trigger={health.data.intervalTrigger}
          />
        }
        mandate={mandatePanel}
        consoleSnapshot={{
          status: health.data.runsEnabled ? 'Agent connected · runs enabled' : 'Agent connected · runs unavailable',
          network: displayNetwork(health.data.chainId),
          skill: displaySkill(health.data.skill),
          mandate: mandateRows,
          allowance: targetLimit
            ? amount(targetLimit.remainingCumulativeValueFormatted, targetLimit.assetSymbol)
            : undefined,
        }}
        audit={
          <>
            {audit?.enabled ? (
              <Details
                rows={[
                  { label: 'Status', value: 'Enabled' },
                  { label: 'Topic', value: audit.topicId ?? 'Unavailable', href: audit.topicExplorerUrl },
                  { label: 'Pending messages', value: audit.pendingCount?.toString() ?? 'Unavailable' },
                ]}
              />
            ) : (
              <p>HCS is disabled for this deployment.</p>
            )}
            <RunAudit chainId={chainId} />
          </>
        }
      />
    </RunWorkspace>
  );
}
