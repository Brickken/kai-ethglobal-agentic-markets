import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { kaiEventSchema, type KaiEvent } from '@kai/shared';
import { toJson } from '../json.ts';

export interface EventStore {
  load(): KaiEvent[];
  append(event: KaiEvent): void;
}

export class MemoryEventStore implements EventStore {
  private readonly events: KaiEvent[] = [];

  load(): KaiEvent[] {
    return [...this.events];
  }

  append(event: KaiEvent): void {
    this.events.push(event);
  }
}

/** Append-only JSON Lines file: the agent's audit trail survives restarts. */
export class JsonlEventStore implements EventStore {
  constructor(private readonly path: string) {}

  load(): KaiEvent[] {
    if (!existsSync(this.path)) {
      return [];
    }
    return readFileSync(this.path, 'utf8')
      .split('\n')
      .filter((line) => line.trim() !== '')
      .flatMap((line) => {
        try {
          const parsed = kaiEventSchema.safeParse(JSON.parse(line));
          return parsed.success ? [parsed.data] : [];
        } catch {
          return [];
        }
      });
  }

  append(event: KaiEvent): void {
    mkdirSync(dirname(this.path), { recursive: true });
    // A leading newline separates a new record from any partial tail left by a crash.
    appendFileSync(this.path, `\n${toJson(event)}\n`, { flush: true });
  }
}
