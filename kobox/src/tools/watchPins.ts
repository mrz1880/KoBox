import { readFileSync, writeFileSync } from 'node:fs';
import { parsePinsFile } from '../interfaces/artifactPins.js';
import { e2ePinsFrom, planPins, withPin, type PinnedComponent } from './pinWatch.js';
import { UpstreamReleases } from './upstreamReleases.js';

// The weekly release watch, run by .github/workflows/kobox-pins.yml:
//   node dist/tools/watchPins.js plan            one JSON line per change to propose
//   node dist/tools/watchPins.js set <component> <url> <sha256>
// Both act on pins.json in the current directory. plan reads GitHub's API with
// GH_TOKEN when it is set.
const PINS = 'pins.json';
const E2E_PINS = 'test/fixtures/pins-e2e.json';

async function main(argv: readonly string[]): Promise<void> {
  const [command, component, url, sha256] = argv;
  if (command === 'plan') {
    const plan = await planPins(readFileSync(PINS, 'utf8'), new UpstreamReleases(fetch, process.env.GH_TOKEN));
    for (const change of plan) {
      process.stdout.write(`${JSON.stringify(change)}\n`);
    }
    return;
  }
  if (command === 'set' && component !== undefined && url !== undefined && sha256 !== undefined) {
    // checked like the file itself: an unknown component or a bad sum fails here
    const updated = withPin(readFileSync(PINS, 'utf8'), component as PinnedComponent, { url, sha256 });
    parsePinsFile(updated);
    writeFileSync(PINS, updated);
    writeFileSync(E2E_PINS, e2ePinsFrom(updated));
    return;
  }
  throw new Error('usage: watchPins plan | watchPins set <component> <url> <sha256>');
}

main(process.argv.slice(2)).catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
