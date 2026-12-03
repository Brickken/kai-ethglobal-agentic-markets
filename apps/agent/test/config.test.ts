import { describe, expect, it } from 'vitest';
import { parseConfig } from '../src/config.ts';

describe('parseConfig', () => {
  it('applies defaults and treats empty values as unset', () => {
    const config = parseConfig({ AGENT_PRIVATE_KEY: '', PORT: '9000', KAI_ENFORCEMENT_DEMO: 'true' });
    expect(config.corsOrigin).toBe('http://localhost:3000');
    expect(config.runApiToken).toBeUndefined();
    expect(config.port).toBe(9000);
    expect(config.chainId).toBe(11155111);
    expect(config.model).toBe('claude-opus-5-5');
    expect(config.effort).toBe('medium');
    expect(config.agentPrivateKey).toBeUndefined();
    expect(config.enforcementDemo).toBe(true);
    expect(config.deploymentsDir).toMatch(/contracts\/deployments$/);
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
});
