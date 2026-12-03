import { randomUUID } from 'node:crypto';
import type { Address } from 'viem';
import type { EventBus } from '../events/bus.ts';
import { errorMessage } from '../json.ts';
import type { Logger } from '../logger.ts';

export interface GoalRunner {
  /** Pursues the goal and returns a final summary. Throws on failure. */
  run(goal: string, runId: string): Promise<string>;
}

export interface RunRecord {
  id: string;
  goal: string;
  status: 'running' | 'completed' | 'failed';
  startedAt: string;
  finishedAt?: string | undefined;
  summary?: string | undefined;
  error?: string | undefined;
}

export class RunBusyError extends Error {
  constructor(readonly activeRunId: string) {
    super(`Run ${activeRunId} is still in progress. The agent runs one goal at a time.`);
  }
}

/**
 * Starts goals in the background, one at a time (the agent has a single signer and one in-flight transaction),
 * and publishes the run lifecycle events.
 */
export class RunManager {
  private readonly runs = new Map<string, RunRecord>();
  private active: string | undefined;

  constructor(
    private readonly deps: {
      runner: GoalRunner;
      bus: EventBus;
      logger: Logger;
      identity: { agent: Address; principal: Address; chainId: number };
    },
  ) {
    this.rehydrate();
  }

  private rehydrate(): void {
    for (const event of this.deps.bus.history()) {
      if (!event.runId) {
        continue;
      }
      if (event.kind === 'run_started') {
        this.runs.set(event.runId, {
          id: event.runId,
          goal: event.goal,
          status: 'running',
          startedAt: event.ts,
        });
      } else if (event.kind === 'run_completed') {
        const existing = this.runs.get(event.runId);
        if (existing) {
          Object.assign(existing, { status: 'completed', summary: event.summary, finishedAt: event.ts });
        }
      } else if (event.kind === 'run_failed') {
        const existing = this.runs.get(event.runId);
        if (existing) {
          Object.assign(existing, { status: 'failed', error: event.error, finishedAt: event.ts });
        }
      }
    }
    for (const record of this.runs.values()) {
      if (record.status === 'running') {
        Object.assign(record, { status: 'failed', error: 'Interrupted by service restart.' });
      }
    }
  }

  start(goal: string): RunRecord {
    if (this.active) {
      throw new RunBusyError(this.active);
    }
    const id = randomUUID();
    const record: RunRecord = { id, goal, status: 'running', startedAt: new Date().toISOString() };
    this.runs.set(id, record);
    this.active = id;
    const { agent, principal, chainId } = this.deps.identity;
    this.deps.bus.publish({ kind: 'run_started', runId: id, chainId, goal, agent, principal });
    void this.drive(record);
    return record;
  }

  /** Resolves when the run finishes. For tests and scripts. */
  async wait(runId: string, timeoutMs = 120_000): Promise<RunRecord> {
    const started = Date.now();
    for (;;) {
      const record = this.runs.get(runId);
      if (!record) {
        throw new Error(`Unknown run ${runId}`);
      }
      if (record.status !== 'running') {
        return record;
      }
      if (Date.now() - started > timeoutMs) {
        throw new Error(`Run ${runId} did not finish within ${timeoutMs} ms`);
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  get(id: string): RunRecord | undefined {
    return this.runs.get(id);
  }

  list(): RunRecord[] {
    return [...this.runs.values()].reverse();
  }

  private async drive(record: RunRecord): Promise<void> {
    const chainId = this.deps.identity.chainId;
    try {
      const summary = await this.deps.runner.run(record.goal, record.id);
      Object.assign(record, { status: 'completed', summary, finishedAt: new Date().toISOString() });
      this.deps.bus.publish({ kind: 'run_completed', runId: record.id, chainId, summary });
    } catch (error) {
      const message = errorMessage(error);
      this.deps.logger.error({ runId: record.id, err: error }, 'run failed');
      Object.assign(record, { status: 'failed', error: message, finishedAt: new Date().toISOString() });
      this.deps.bus.publish({ kind: 'run_failed', runId: record.id, chainId, error: message });
    } finally {
      this.active = undefined;
    }
  }
}
