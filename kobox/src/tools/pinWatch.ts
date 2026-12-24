import { parsePinsFile, type PinsFile } from '../interfaces/artifactPins.js';

// What the weekly release watch decides: pure, so it is tested without the
// network. The workflow .github/workflows/kobox-pins.yml runs it.

export type PinnedComponent = keyof PinsFile;

class Version {
  private constructor(private readonly parts: readonly number[]) {}

  static parse(raw: string): Version | undefined {
    const match = /(\d+)\.(\d+)\.(\d+)/.exec(raw);
    return match === null ? undefined : new Version([Number(match[1]), Number(match[2]), Number(match[3])]);
  }

  get major(): number {
    return this.parts[0] ?? 0;
  }

  // negative when this one is older, number by number: 1.4.10 is newer than 1.4.9
  compareTo(other: Version): number {
    for (let index = 0; index < this.parts.length; index += 1) {
      const difference = (this.parts[index] ?? 0) - (other.parts[index] ?? 0);
      if (difference !== 0) {
        return difference;
      }
    }
    return 0;
  }

  toString(): string {
    return this.parts.join('.');
  }
}

// '1.0.15', as a tag or a file name spells it ('v1.0.15'), or undefined
export function versionOf(raw: string): string | undefined {
  return Version.parse(raw)?.toString();
}

// the version a pinned url names, from its tag or file name
export function versionIn(url: string): Version | undefined {
  return Version.parse(url.slice(url.lastIndexOf('/', url.lastIndexOf('/') - 1)));
}

export type NextStep =
  | { readonly kind: 'up-to-date'; readonly nextMajor?: string }
  | { readonly kind: 'update'; readonly version: string; readonly nextMajor?: string };

// Components whose major versions a person moves between: the watch proposes
// releases of the pinned major and flags a newer one instead.
const MAJOR_BY_HAND: ReadonlySet<PinnedComponent> = new Set(['nextcloud']);

export function nextStep(input: {
  readonly component: PinnedComponent;
  readonly pinned: string;
  // upstream's release versions, in any order
  readonly newest: readonly string[];
}): NextStep {
  const pinned = versionIn(input.pinned);
  if (pinned === undefined) {
    throw new Error(`no version in the pinned url ${input.pinned}`);
  }
  const releases = input.newest
    .map((raw) => Version.parse(raw))
    .filter((version): version is Version => version !== undefined)
    .sort((a, b) => b.compareTo(a));
  const byHand = MAJOR_BY_HAND.has(input.component);
  const candidate = releases.find((version) => !byHand || version.major === pinned.major);
  const nextMajor = byHand ? releases.find((version) => version.major > pinned.major) : undefined;
  const flag = nextMajor === undefined ? {} : { nextMajor: nextMajor.toString() };
  if (candidate === undefined || candidate.compareTo(pinned) <= 0) {
    return { kind: 'up-to-date', ...flag };
  }
  return { kind: 'update', version: candidate.toString(), ...flag };
}

// the pins file with one component's release replaced, laid out as committed
export function withPin(
  text: string,
  component: PinnedComponent,
  release: { readonly url: string; readonly sha256: string },
): string {
  const pins = parsePinsFile(text);
  return `${JSON.stringify(parsePinsFile(JSON.stringify({ ...pins, [component]: release })), null, 2)}\n`;
}

// The pins file the e2e runs with (test/fixtures/pins-e2e.json): the shipped
// rTorrent build, which its members run, and no other real release. Written
// from pins.json whenever the watch moves a pin; a unit test compares the two.
export function e2ePinsFrom(shipped: string): string {
  const { rtorrent } = parsePinsFile(shipped);
  return `${JSON.stringify(rtorrent === undefined ? {} : { rtorrent }, null, 2)}\n`;
}

export interface UpstreamPort {
  versions(component: PinnedComponent): Promise<readonly string[]>;
  release(component: PinnedComponent, version: string): Promise<{ readonly url: string; readonly sha256: string }>;
}

export type PlannedChange =
  | {
      readonly component: PinnedComponent;
      readonly from: string;
      readonly to: string;
      readonly url: string;
      readonly sha256: string;
    }
  // a new major a person has to look at: an issue, not a pull request
  | { readonly component: PinnedComponent; readonly from: string; readonly nextMajor: string }
  // a release KoBox builds itself (rTorrent): an issue saying which to build
  | { readonly component: PinnedComponent; readonly from: string; readonly toBuild: string };

// pinned as KoBox's own build of upstream's source, never as upstream's file
const BUILT_BY_KOBOX: ReadonlySet<PinnedComponent> = new Set(['rtorrent']);

// One entry per newer release to propose and per new major to flag, in the
// pins file's order.
export async function planPins(text: string, upstream: UpstreamPort): Promise<PlannedChange[]> {
  const pins = parsePinsFile(text);
  const plan: PlannedChange[] = [];
  for (const component of Object.keys(pins) as PinnedComponent[]) {
    const pinned = pins[component];
    if (pinned === undefined) {
      continue;
    }
    const from = versionIn(pinned.url)?.toString() ?? '';
    const step = nextStep({ component, pinned: pinned.url, newest: await upstream.versions(component) });
    if (step.kind === 'update' && BUILT_BY_KOBOX.has(component)) {
      plan.push({ component, from, toBuild: step.version });
    } else if (step.kind === 'update') {
      plan.push({ component, from, to: step.version, ...(await upstream.release(component, step.version)) });
    }
    if (step.nextMajor !== undefined) {
      plan.push({ component, from, nextMajor: step.nextMajor });
    }
  }
  return plan;
}
