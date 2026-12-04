import { describe, expect, it } from 'vitest';
import { getAddress } from 'viem';
import { buildSystemPrompt } from '../src/agent/prompt.ts';
import { formatSkillInstructions, SKILL_EXECUTOR_RULE } from '../src/agent/skills/common.ts';
import { treasuryTransferInstructions } from '../src/agent/skills/treasuryTransfer.ts';

const AGENT = getAddress('0x00000000000000000000000000000000000000a1');
const PRINCIPAL = getAddress('0x00000000000000000000000000000000000000b2');
const EXECUTOR = getAddress('0x00000000000000000000000000000000000000c3');
const TOKEN = getAddress('0x1111111111111111111111111111111111111111');
const TREASURY = getAddress('0x000000000000000000000000000000000000dEaD');

describe('system prompt and skill executor rule', () => {
  it('requires every skill formatted via formatSkillInstructions to use the executor execute() function', () => {
    const customSkill = formatSkillInstructions('Custom Rebalance', ['Rebalance only whitelisted pools.']);
    expect(customSkill).toContain(SKILL_EXECUTOR_RULE);
    expect(customSkill).toContain('execute(address target, bytes data)');
  });

  it('includes the executor execute() requirement in Treasury Transfer and base system prompt', () => {
    const skillBlock = treasuryTransferInstructions({ token: TOKEN, recipient: TREASURY });
    expect(skillBlock).toContain(SKILL_EXECUTOR_RULE);

    const basePrompt = buildSystemPrompt({
      chainName: 'Hedera Testnet',
      chainId: 296,
      agent: AGENT,
      principal: PRINCIPAL,
      executor: EXECUTOR,
      tokens: { hDEMO: TOKEN },
      venues: [],
    });
    expect(basePrompt).toContain("RAMS executor's\n  execute(address target, bytes data) function");

    const withSkillPrompt = buildSystemPrompt({
      chainName: 'Hedera Testnet',
      chainId: 296,
      agent: AGENT,
      principal: PRINCIPAL,
      executor: EXECUTOR,
      tokens: { hDEMO: TOKEN },
      venues: [],
      treasuryTransfer: { token: TOKEN, recipient: TREASURY },
    });
    expect(withSkillPrompt).toContain(SKILL_EXECUTOR_RULE);
  });
});
