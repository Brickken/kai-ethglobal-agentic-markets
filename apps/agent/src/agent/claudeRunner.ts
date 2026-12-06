import Anthropic from '@anthropic-ai/sdk';
import type { BetaRunnableTool } from '@anthropic-ai/sdk/lib/tools/BetaRunnableTool';
import type { EventBus } from '../events/bus.ts';
import type { Logger } from '../logger.ts';
import type { GoalRunner } from './runs.ts';

export interface ClaudeRunnerOptions {
  client: Anthropic;
  model: string;
  effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  maxIterations: number;
  systemPrompt: string;
  tools: (runId: string) => BetaRunnableTool[];
  bus: EventBus;
  chainId: number;
  logger: Logger;
}

/**
 * Drives one goal with Claude through the SDK tool runner. Reasoning summaries and text between tool calls are
 * published as thought events; tools publish their own events. Returns the final answer text.
 */
export class ClaudeGoalRunner implements GoalRunner {
  constructor(private readonly options: ClaudeRunnerOptions) {}

  async run(goal: string, runId: string): Promise<string> {
    const { client, model, effort, maxIterations, systemPrompt, tools, bus, chainId } = this.options;
    const runner = client.beta.messages.toolRunner({
      model,
      max_tokens: 16000,
      system: systemPrompt,
      tools: tools(runId),
      messages: [{ role: 'user', content: goal }],
      max_iterations: maxIterations,
      thinking: { type: 'adaptive', display: 'summarized' },
      output_config: { effort },
      // Server-side fallback: if Opus or Sonnet declines, the API retries on a fallback model in the same call.
      // Haiku 5.5 has no fallback model, so a decline stays a decline.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
    });

    let last: Anthropic.Beta.BetaMessage | undefined;
    for await (const message of runner) {
      last = message;
      if (message.stop_reason === 'refusal') {
        const category = message.stop_details?.category;
        throw new Error(`Claude declined the request${category ? ` (${category})` : ''}.`);
      }
      const isFinal = message.stop_reason !== 'tool_use';
      for (const block of message.content) {
        if (block.type === 'thinking' && block.thinking.trim() !== '') {
          bus.publish({ kind: 'thought', runId, chainId, text: block.thinking });
        } else if (block.type === 'text' && !isFinal && block.text.trim() !== '') {
          bus.publish({ kind: 'thought', runId, chainId, text: block.text });
        }
      }
    }

    if (!last) {
      throw new Error('Claude returned no message.');
    }
    if (last.stop_reason === 'tool_use') {
      throw new Error(`Stopped after ${maxIterations} iterations without a final answer.`);
    }
    const answer = last.content
      .flatMap((block) => (block.type === 'text' ? [block.text] : []))
      .join('\n')
      .trim();
    return answer || 'Run finished without a summary.';
  }
}
