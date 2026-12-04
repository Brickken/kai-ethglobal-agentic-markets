/**
 * End-to-end test of the on-chain path, without the LLM: anvil, the Foundry deploy script, an OpenZeppelin ERC20Mock
 * as the demo token, the principal bootstrap (compliance, EIP-7702 delegation, transfer mandate), then the agent's
 * execution service and tools.
 * Opt-in: KAI_E2E=1 pnpm --filter @kai/agent test. Needs Foundry (anvil, forge) on PATH or in ~/.foundry/bin.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createTestClient,
  createWalletClient,
  erc20Abi,
  getAddress,
  http,
  parseAbi,
  parseUnits,
  type Address,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { deploymentSchema, type Deployment } from '@kai/shared';
import { prepareTransfer } from '../src/actions/erc20.ts';
import { createKaiTools } from '../src/agent/tools.ts';
import { HcsAuditService } from '../src/audit/hcs.ts';
import { bootstrapPrincipal } from '../src/chain/bootstrap.ts';
import { createChainContext, type ChainContext } from '../src/chain/clients.ts';
import { ExecutionService } from '../src/chain/execution.ts';
import { MandateService } from '../src/chain/mandate.ts';
import { TokenService } from '../src/chain/tokens.ts';
import { repoRoot } from '../src/config.ts';
import { EventBus } from '../src/events/bus.ts';
import { createLogger } from '../src/logger.ts';

// Anvil's well-known default development keys. They hold value only on local chains.
const KEYS = {
  deployer: '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
  principal: '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d',
  agent: '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a',
} as const;

const PORT = 8555;
const RPC_URL = `http://127.0.0.1:${PORT}`;
const TREASURY: Address = '0x000000000000000000000000000000000000dEaD';
const ATTACKER: Address = '0x00000000000000000000000000000000badbad00';
const foundryPath = [join(homedir(), '.foundry', 'bin'), process.env.PATH].join(':');
const contractsDir = join(repoRoot, 'contracts');

describe.skipIf(!process.env.KAI_E2E)('on-chain path on anvil', () => {
  let anvil: ChildProcess | undefined;
  let deployment: Deployment;
  let token: Address;
  let chain: ChainContext;
  let mandate: MandateService;
  let bus: EventBus;
  const principal = privateKeyToAccount(KEYS.principal);
  const logger = createLogger('silent');

  const execution = (enforcementDemo: boolean) =>
    new ExecutionService({
      chain,
      mandate,
      bus,
      logger,
      enforcementDemo,
      tokens: new TokenService(chain.publicClient, { kUSDC: token }),
    });

  beforeAll(async () => {
    anvil = spawn('anvil', ['--port', String(PORT), '--hardfork', 'prague', '--silent'], {
      env: { ...process.env, PATH: foundryPath },
    });
    chain = createChainContext({ chainId: 31337, rpcUrl: RPC_URL, agentPrivateKey: KEYS.agent });
    for (let attempt = 0; ; attempt++) {
      try {
        await chain.publicClient.getChainId();
        break;
      } catch (error) {
        if (attempt > 50) throw error;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }

    const deploy = spawnSync(
      'forge',
      ['script', 'script/Deploy.s.sol', '--rpc-url', RPC_URL, '--broadcast', '--slow'],
      {
        cwd: contractsDir,
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: foundryPath,
          PRIVATE_KEY_DEPLOYER_ANVIL: KEYS.deployer,
        },
      },
    );
    if (deploy.status !== 0) {
      throw new Error(`forge script failed:\n${deploy.stdout}\n${deploy.stderr}`);
    }
    const file = join(contractsDir, 'deployments', '31337.json');
    expect(existsSync(file)).toBe(true);
    deployment = deploymentSchema.parse(JSON.parse(readFileSync(file, 'utf8')));

    const create = spawnSync(
      'forge',
      [
        'create',
        'lib/openzeppelin-contracts/contracts/mocks/token/ERC20Mock.sol:ERC20Mock',
        '--rpc-url',
        RPC_URL,
        '--private-key',
        KEYS.deployer,
        '--broadcast',
      ],
      { cwd: contractsDir, encoding: 'utf8', env: { ...process.env, PATH: foundryPath } },
    );
    const deployedTo = /Deployed to: (0x[0-9a-fA-F]{40})/.exec(create.stdout)?.[1];
    if (!deployedTo) {
      throw new Error(`forge create failed:\n${create.stdout}\n${create.stderr}`);
    }
    token = getAddress(deployedTo);
    const asDeployer = createWalletClient({
      chain: chain.chain,
      transport: http(RPC_URL),
      account: privateKeyToAccount(KEYS.deployer),
    });
    await chain.publicClient.waitForTransactionReceipt({
      hash: await asDeployer.writeContract({
        address: token,
        abi: parseAbi(['function mint(address account, uint256 amount)']),
        functionName: 'mint',
        args: [principal.address, parseUnits('10000', 18)],
      }),
    });

    await bootstrapPrincipal({
      chain,
      rpcUrl: RPC_URL,
      deployment,
      deployer: privateKeyToAccount(KEYS.deployer),
      principal,
      agent: chain.agent!.address,
      token,
      treasury: TREASURY,
      rateLimitDemo: true,
    });
    mandate = new MandateService(chain.publicClient, deployment.agentMandate);
    bus = new EventBus();
  }, 120_000);

  afterAll(() => {
    anvil?.kill();
  });

  const usdc = () => token;
  const balanceOf = (owner: Address) =>
    chain.publicClient.readContract({ address: usdc(), abi: erc20Abi, functionName: 'balanceOf', args: [owner] });

  it('reads the mandate the bootstrap granted', async () => {
    const view = await mandate.getMandate({
      agent: chain.agent!.address,
      principal: principal.address,
      target: usdc(),
    });
    expect(view.exists).toBe(true);
    expect(view.actions).toHaveLength(1);
    expect(view.actions[0]?.selector).toBe('0xa9059cbb');
    expect(view.limits[0]).toMatchObject({
      maxTransactionValue: parseUnits('1000', 18),
      capacity: parseUnits('500', 18),
      available: parseUnits('500', 18),
      refillAmount: parseUnits('100', 18),
      refillPeriod: 3600,
    });
  });

  it('executes Treasury Transfer through RAMS and blocks a second call over the cap', async () => {
    const tools = createKaiTools(
      {
        chainId: 31337,
        agent: chain.agent!.address,
        principal: principal.address,
        executor: principal.address,
        mandate,
        execution: execution(false),
        tokens: new TokenService(chain.publicClient, { kUSDC: token }),
        treasuryTransfer: { token, recipient: TREASURY },
        bus,
      },
      'e2e',
    );
    const transfer = tools.find((tool) => tool.name === 'transfer_token')!;
    const result = await transfer.run({ token: 'kUSDC', to: TREASURY, amount: '100' });
    expect(result).toContain('"status":"EXECUTED"');
    expect(await balanceOf(TREASURY)).toBe(parseUnits('100', 18));
    expect(bus.history({ runId: 'e2e' }).map((event) => event.kind)).toEqual([
      'tool_called',
      'mandate_checked',
      'tx_pending',
      'tx_submitted',
      'tx_confirmed',
    ]);

    const blocked = await transfer.run({ token: 'kUSDC', to: TREASURY, amount: '1500' });
    expect(blocked).toContain('"status":"BLOCKED"');
    expect(blocked).toContain('OVER_TX_CAP');
    expect(await balanceOf(TREASURY)).toBe(parseUnits('100', 18));
  });

  it('blocks a transfer to a recipient outside the mandate at preflight', async () => {
    const result = await execution(false).execute(prepareTransfer({ token: usdc(), to: ATTACKER, amount: 1n }), {
      principal: principal.address,
      executor: principal.address,
    });
    expect(result).toMatchObject({ status: 'blocked', stage: 'preflight', reason: 'CONSTRAINT_FAILED' });
  });

  it('blocks an amount over the per-transaction cap at preflight', async () => {
    const result = await execution(false).execute(
      prepareTransfer({ token: usdc(), to: TREASURY, amount: parseUnits('1500', 18) }),
      { principal: principal.address, executor: principal.address },
    );
    expect(result).toMatchObject({ status: 'blocked', stage: 'preflight', reason: 'OVER_TX_CAP' });
  });

  it('lets the chain revert the same call when the agent skips its own checks (enforcement demo) and correlates HCS', async () => {
    const before = await balanceOf(TREASURY);
    let seq = 0;
    const audit = new HcsAuditService({
      bus,
      logger,
      retryBaseDelayMs: 0,
      publisher: {
        topicId: '0.0.999999',
        publish: async () => ({ topicId: '0.0.999999', sequenceNumber: String(++seq) }),
      },
    });
    const stopAudit = audit.start();
    try {
      const result = await execution(true).execute(
        prepareTransfer({ token: usdc(), to: TREASURY, amount: parseUnits('1500', 18) }),
        { principal: principal.address, executor: principal.address, runId: 'demo' },
      );
      await audit.flush();
      expect(result).toMatchObject({
        status: 'blocked',
        stage: 'onchain',
        reason: 'OVER_TX_CAP',
        reasonSource: 'parent_block_replay',
        amountFormatted: '1500',
        perTransactionCapFormatted: '1000',
        treasuryBalanceFormatted: '100',
      });
      expect(result.status === 'blocked' && result.hash).toBeTruthy();
      expect(await balanceOf(TREASURY)).toBe(before);
      expect(bus.history({ runId: 'demo' }).map((event) => event.kind)).toEqual([
        'tx_pending',
        'tx_submitted',
        'tx_confirmed',
        'tx_blocked',
        'audit_published',
      ]);
      expect(bus.history({ runId: 'demo' }).at(-1)).toMatchObject({
        kind: 'audit_published',
        outcome: 'reverted',
        reason: 'OVER_TX_CAP',
        reasonSource: 'parent_block_replay',
        topicId: '0.0.999999',
      });
    } finally {
      stopAudit();
    }
  });

  it('reports the bucket to the model and blocks spending until capacity refills', async () => {
    const tools = createKaiTools(
      {
        chainId: 31337,
        agent: chain.agent!.address,
        principal: principal.address,
        executor: principal.address,
        mandate,
        execution: execution(false),
        tokens: new TokenService(chain.publicClient, { kUSDC: token }),
        bus,
      },
      'rate-limit',
    );
    const run = { principal: principal.address, executor: principal.address, runId: 'rate-limit' };
    const executor = execution(false);
    const drain = prepareTransfer({ token: usdc(), to: TREASURY, amount: parseUnits('100', 18) });
    expect(await executor.execute(drain, run)).toMatchObject({ status: 'executed' });

    const readMandate = tools.find((tool) => tool.name === 'get_mandate');
    const result = await readMandate!.run({ target: 'kUSDC' });
    if (typeof result !== 'string') throw new Error('Expected the mandate tool to return JSON text.');
    const view = JSON.parse(result);
    expect(view.limits[0]).toMatchObject({ capacity: '500', refillAmount: '100', refillPeriod: 3600 });
    const amount = parseUnits(view.limits[0].available, 18) + parseUnits('50', 18);
    const call = prepareTransfer({ token: usdc(), to: TREASURY, amount });
    expect(await execution(false).execute(call, run)).toMatchObject({
      status: 'blocked',
      stage: 'preflight',
      reason: 'RATE_LIMITED',
    });

    const testClient = createTestClient({ mode: 'anvil', transport: http(RPC_URL) });
    await testClient.increaseTime({ seconds: 3600 });
    await testClient.mine({ blocks: 1 });
    expect(await executor.execute(call, run)).toMatchObject({ status: 'executed' });
  }, 20_000);

  it('runs the transfer tool the model calls, with amounts in token units', async () => {
    const tools = createKaiTools(
      {
        chainId: 31337,
        agent: chain.agent!.address,
        principal: principal.address,
        executor: principal.address,
        mandate,
        execution: execution(false),
        tokens: new TokenService(chain.publicClient, { kUSDC: token }),
        bus,
      },
      'tool-run',
    );
    const transfer = tools.find((tool) => tool.name === 'transfer_token');
    // Mixed case with a wrong checksum, as a model might write it.
    const output = await transfer!.run({
      token: 'kusdc',
      to: '0x00000000000000000000000000000000BAdBad00',
      amount: '5',
    });
    expect(output).toContain('"status":"BLOCKED"');
    expect(output).toContain('CONSTRAINT_FAILED');
    expect(bus.history({ runId: 'tool-run' })[0]).toMatchObject({ kind: 'tool_called', tool: 'transfer_token' });
  });

  it('keeps the existing mandate at its expiry timestamp and renews it after chain time advances', async () => {
    const key = { agent: chain.agent!.address, principal: principal.address, target: token };
    const previous = await mandate.getMandate(key);
    const clock = createTestClient({ mode: 'anvil', transport: http(RPC_URL) });
    await clock.setNextBlockTimestamp({ timestamp: BigInt(previous.validUntil) });
    await clock.mine({ blocks: 1 });

    const options = {
      chain,
      rpcUrl: RPC_URL,
      deployment,
      deployer: privateKeyToAccount(KEYS.deployer),
      principal,
      agent: key.agent,
      token,
      treasury: TREASURY,
    };
    await bootstrapPrincipal(options);
    expect((await mandate.getMandate(key)).validUntil).toBe(previous.validUntil);

    await clock.setNextBlockTimestamp({ timestamp: BigInt(previous.validUntil) + 1n });
    await clock.mine({ blocks: 1 });
    await bootstrapPrincipal(options);
    expect((await mandate.getMandate(key)).validUntil).toBe(previous.validUntil + 1 + 7 * 86400);
  }, 20_000);
});
