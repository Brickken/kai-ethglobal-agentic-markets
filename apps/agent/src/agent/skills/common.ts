/**
 * Mandatory rule included in every agent skill and the base system prompt: all on-chain actions must be routed through
 * the RAMS executor's execute(address target, bytes data) function rather than calling target contracts directly.
 */
export const SKILL_EXECUTOR_RULE =
  "Always perform every on-chain action via the executor's execute(address target, bytes data) function; never call target contracts directly.";

/** Formats a skill instruction block and automatically appends the shared executor rule for every skill. */
export function formatSkillInstructions(skillName: string, rules: readonly string[]): string {
  return [`- Skill: ${skillName}.`, ...rules.map((rule) => `- ${rule}`), `- ${SKILL_EXECUTOR_RULE}`].join('\n');
}
