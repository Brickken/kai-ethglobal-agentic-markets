import { collectDemoEvidence, formatEvidenceMarkdown } from '../audit/evidence.ts';
import { loadConfig } from '../config.ts';
import { JsonlEventStore } from '../events/store.ts';

/**
 * Extracts and verifies judge-ready demo evidence (two public receipts, unchanged treasury balance on revert,
 * attributable OVER_TX_CAP reason source, and correlated HCS references) from KAI_EVENTS_FILE.
 * Usage: pnpm --filter @kai/agent collect-evidence [--run <runId>] [--json] [--markdown]
 */
const config = loadConfig();
const runFlagIndex = process.argv.indexOf('--run');
const explicitRunId = runFlagIndex >= 0 ? process.argv[runFlagIndex + 1] : undefined;
const events = new JsonlEventStore(config.eventsFile).load();
const report = collectDemoEvidence(events, explicitRunId);

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(formatEvidenceMarkdown(report));
}

if (!report.readyForSubmission) {
  process.exit(1);
}
