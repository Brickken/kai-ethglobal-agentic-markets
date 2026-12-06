import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { appRoot, envFilePath, parseConfig } from '../src/config.ts';

describe('parseConfig', () => {
  it('applies defaults and treats empty values as unset', () => {
    const config = parseConfig({ AGENT_PRIVATE_KEY: '', PORT: '9000', KAI_ENFORCEMENT_DEMO: 'true' });
    expect(config.corsOrigin).toBe('http://localhost:3000');
    expect(config.runApiToken).toBeUndefined();
    expect(config.trigger).toBeUndefined();
    expect(config.port).toBe(9000);
    expect(config.chainId).toBe(11155111);
    expect(config.model).toBe('claude-haiku-5-5');
    expect(config.effort).toBe('medium');
    expect(config.agentPrivateKey).toBeUndefined();
    expect(config.enforcementDemo).toBe(true);
    expect(config.deploymentsDir).toMatch(/contracts\/deployments$/);
  });

  it('reuses bootstrap addresses when Treasury Transfer is selected explicitly', () => {
    const token = '0x1111111111111111111111111111111111111111';
    const recipient = '0x2222222222222222222222222222222222222222';
    const env = { KAI_DEMO_TOKEN: token, TREASURY_ADDRESS: recipient };
    expect(parseConfig(env).skill).toBeUndefined();
    expect(parseConfig(env).treasuryTransfer).toBeUndefined();
    const withSkill = parseConfig({ ...env, KAI_SKILL: 'treasury-transfer' });
    expect(withSkill.skill).toBe('treasury-transfer');
    expect(withSkill.treasuryTransfer).toEqual({ token, recipient });
    expect(() => parseConfig({ KAI_SKILL: 'treasury-transfer' })).toThrow(/requires a nonzero/);
  });

  it('enables interval runs only when a goal and valid interval are both set', () => {
    expect(parseConfig({ KAI_TRIGGER_INTERVAL_MS: '10000', KAI_TRIGGER_GOAL: ' Check the mandate ' }).trigger).toEqual({
      intervalMs: 10000,
      goal: 'Check the mandate',
    });
    expect(() => parseConfig({ KAI_TRIGGER_INTERVAL_MS: '10000' })).toThrow(/together/);
    expect(() => parseConfig({ KAI_TRIGGER_GOAL: 'Check the mandate' })).toThrow(/together/);
    expect(() => parseConfig({ KAI_TRIGGER_INTERVAL_MS: '2147483648', KAI_TRIGGER_GOAL: 'Check' })).toThrow(
      /Invalid configuration/,
    );
  });

  it.each(['*', 'https://ui.example/path', 'https://ui.example/'])('rejects invalid CORS origin %s', (origin) => {
    expect(() => parseConfig({ CORS_ORIGIN: origin })).toThrow(/Invalid configuration/);
  });

  it('rejects a short run API token', () => {
    expect(() => parseConfig({ KAI_RUN_API_TOKEN: 'short' })).toThrow(/Invalid configuration/);
  });

  it('rejects a malformed private key', () => {
    expect(() => parseConfig({ AGENT_PRIVATE_KEY: '0x1234' })).toThrow(/Invalid configuration/);
  });

  it('validates HCS audit configuration and Mirror Node override', () => {
    const config = parseConfig({
      KAI_HCS_TOPIC_ID: '0.0.123456',
      HEDERA_OPERATOR_ID: '0.0.5000',
      HEDERA_OPERATOR_KEY: '302e020100300506032b65700422042000',
      HEDERA_MIRROR_NODE_URL: 'https://testnet.mirrornode.hedera.com',
    });
    expect(config.hcs).toEqual({
      topicId: '0.0.123456',
      operatorId: '0.0.5000',
      operatorKey: '302e020100300506032b65700422042000',
    });
    expect(config.hederaMirrorNodeUrl).toBe('https://testnet.mirrornode.hedera.com');
    expect(() => parseConfig({ KAI_HCS_TOPIC_ID: '0.0.123456' })).toThrow(/requires HEDERA_OPERATOR_ID/);
    expect(() => parseConfig({ KAI_HCS_TOPIC_ID: 'bad-id' })).toThrow(/Invalid configuration/);
  });
});

describe('envFilePath', () => {
  it('reads apps/agent/.env unless KAI_ENV_FILE names another file', () => {
    expect(envFilePath({})).toBe(join(appRoot, '.env'));
    expect(envFilePath({ KAI_ENV_FILE: ' ' })).toBe(join(appRoot, '.env'));
    expect(envFilePath({ KAI_ENV_FILE: '.env.fork' })).toBe(join(appRoot, '.env.fork'));
  });
});

describe('uniswap-swap skill', () => {
  const base = { KAI_SKILL: 'uniswap-swap' };

  it('needs no Treasury Transfer addresses and applies swap defaults', () => {
    const config = parseConfig(base);
    expect(config.skill).toBe('uniswap-swap');
    expect(config.treasuryTransfer).toBeUndefined();
    expect(config.swap).toEqual({ tokenIn: undefined, tokenOut: undefined, fee: 500, slippageBps: 50 });
  });

  it('accepts token overrides and rejects an unknown fee tier or excessive slippage', () => {
    const tokenIn = '0x00000000000000000000000000000000000000a1';
    expect(parseConfig({ ...base, KAI_SWAP_TOKEN_IN: tokenIn, KAI_SWAP_FEE: '3000' }).swap).toMatchObject({
      tokenIn,
      fee: 3000,
    });
    expect(() => parseConfig({ ...base, KAI_SWAP_FEE: '2500' })).toThrow();
    expect(() => parseConfig({ ...base, KAI_SWAP_SLIPPAGE_BPS: '5000' })).toThrow();
  });
});
