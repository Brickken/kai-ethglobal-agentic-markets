import { describe, expect, it } from 'vitest';
import {
  formatNextRunAt,
  intervalTriggerSchema,
  projectNextRunAt,
  scheduleDescription,
} from '@/schedule/intervalSchedule';
import { runSchema } from '@/runs/contracts';

describe('interval trigger status', () => {
  it('distinguishes an unknown schedule from an explicitly disabled one', () => {
    expect(scheduleDescription(intervalTriggerSchema.parse(undefined))).toContain('unavailable');
    expect(scheduleDescription(intervalTriggerSchema.parse({ status: 'enabled', intervalMs: -1 }))).toContain(
      'unavailable',
    );
    expect(scheduleDescription(intervalTriggerSchema.parse({ status: 'disabled' }))).toContain('disabled');
    expect(scheduleDescription(intervalTriggerSchema.parse({ status: 'enabled', intervalMs: 2000 }))).toContain(
      'every 2 seconds',
    );
  });

  it('formats whole hours and displays the next run in UTC', () => {
    expect(scheduleDescription(intervalTriggerSchema.parse({ status: 'enabled', intervalMs: 3_600_000 }))).toContain(
      'every 1 hour',
    );
    expect(formatNextRunAt('2026-12-04T15:00:00Z')).toBe('4 Dec 2026, 15:00 UTC');
  });

  it('rolls a passed next run forward by whole intervals', () => {
    const now = Date.parse('2026-12-05T10:00:00Z');
    expect(projectNextRunAt('2026-12-05T10:00:05.000Z', 7_000, now)).toBe('2026-12-05T10:00:05.000Z');
    expect(projectNextRunAt('2026-12-05T10:00:00.000Z', 7_000, now)).toBe('2026-12-05T10:00:07.000Z');
    expect(projectNextRunAt('2026-12-05T09:59:40.000Z', 7_000, now)).toBe('2026-12-05T10:00:01.000Z');
  });

  it('preserves reported run origin and leaves older responses without a label', () => {
    const run = { id: 'run-1', goal: 'Transfer', status: 'completed', startedAt: '2026-12-04T15:00:00Z' };
    expect(runSchema.parse(run).source).toBeUndefined();
    expect(runSchema.parse({ ...run, source: 'interval' }).source).toBe('interval');
    expect(runSchema.parse({ ...run, source: 'unrecognized' }).source).toBeUndefined();
  });
});
