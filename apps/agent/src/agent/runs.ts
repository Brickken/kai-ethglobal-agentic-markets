import { randomUUID } from 'node:crypto';
import type { RunSource } from '@kai/shared';
import type { Address, Hex } from 'viem';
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
  /** Absent on runs recorded before the origin was tracked. */
  source?: RunSource | undefined;
  finishedAt?: string | undefined;
  summary?: string | undefined;
  error?: string | undefined;
}

export class RunBusyError extends Error {
  constructor(readonly activeRunId?: string) {
    super(
      activeRunId
        ? `Run ${activeRunId} is still in progress. The agent runs one goal at a time.`
        : 'Another run is starting.',
    );
  }
}

export class RunPendingTransactionError extends Error {
  constructor(readonly hash: Hex) {
    super('A transaction is still pending. Wait for its receipt before starting another run.');
  }
}

/**
 * Starts goals in the background, one at a time (the agent has a single signer and one in-flight transaction),
 * and publishes the run lifecycle events.
 */
export class RunManager {
  private readonly runs = new Map<string, RunRecord>();
  private active: string | undefined;
  private starting = false;

  constructor(
    private readonly deps: {
      runner: GoalRunner;
      reconcilePending: () => Promise<void>;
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
          ...(event.source ? { source: event.source } : {}),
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

  /** Shared admission point for manual and scheduled runs. */
  async start(goal: string, signal?: AbortSignal, source: RunSource = 'manual'): Promise<RunRecord> {
    signal?.throwIfAborted();
    if (this.active || this.starting) {
      throw new RunBusyError(this.active);
    }
    this.starting = true;
    try {
      const { agent, principal, chainId } = this.deps.identity;
      if (this.deps.bus.pendingTransaction(chainId)) {
        await this.deps.reconcilePending();
        const unresolved = this.deps.bus.pendingTransaction(chainId);
        if (unresolved) throw new RunPendingTransactionError(unresolved.hash);
      }

      signal?.throwIfAborted();
      const id = randomUUID();
      const record: RunRecord = { id, goal, status: 'running', startedAt: new Date().toISOString(), source };
      this.deps.bus.publish({ kind: 'run_started', runId: id, chainId, goal, agent, principal, source });
      this.runs.set(id, record);
      this.active = id;
      void this.drive(record);
      return record;
    } finally {
      this.starting = false;
    }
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
