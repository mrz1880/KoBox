import { z } from 'zod';

// The releases a box installs, mapped to install settings. They live in one
// file, `pins.json` at the root of the package, shipped with each KoBox
// release: a new version of a component is a new commit, tested by the CI,
// and the Tuesday window installs it. They used to be environment variables in
// /etc/kobox/worker.env, which no test could see and nothing kept current.
//
// Extracted from the composition root because nothing could test that wiring:
// it once went missing for Nextcloud, whose component could then only skip.
export interface ArtifactPins {
  readonly rutorrentUrl?: string;
  readonly rutorrentSha256?: string;
  readonly nanomonUrl?: string;
  readonly nanomonSha256?: string;
  readonly speedtestUrl?: string;
  readonly speedtestSha256?: string;
  readonly nextcloudUrl?: string;
  readonly nextcloudSha256?: string;
  readonly nextcloudAdminPassword?: string;
  readonly nextcloudSsoUrl?: string;
  readonly nextcloudSsoSha256?: string;
  readonly rtorrentUrl?: string;
  readonly rtorrentSha256?: string;
}

const RELEASE = z.strictObject({
  url: z.string().regex(/^https:\/\//, 'a release is fetched over https'),
  sha256: z.string().regex(/^[0-9a-f]{64}$/, 'a sha256 is 64 hex characters'),
});

const PINS_FILE = z.strictObject({
  rutorrent: RELEASE.optional(),
  nanomon: RELEASE.optional(),
  speedtest: RELEASE.optional(),
  nextcloud: RELEASE.optional(),
  nextcloudSso: RELEASE.optional(),
  rtorrent: RELEASE.optional(),
});

export type PinsFile = z.infer<typeof PINS_FILE>;

export function parsePinsFile(text: string): PinsFile {
  const parsed = PINS_FILE.safeParse(JSON.parse(text));
  if (!parsed.success) {
    throw new Error(`invalid pins file: ${parsed.error.message}`);
  }
  return parsed.data;
}

// The portal reads the pins only to know which pages to offer: a file it
// cannot read means no pin, said once, rather than a portal that will not
// start. Installing still goes through parsePinsFile and fails loudly.
export function pinsFileOrNone(read: () => string, onProblem: (detail: string) => void): PinsFile {
  try {
    return parsePinsFile(read());
  } catch (error) {
    onProblem(error instanceof Error ? error.message : String(error));
    return {};
  }
}

// where each component's pin once lived, to tell an operator it is no longer read
// (rTorrent came from Debian then, and was never pinned)
const FORMER_VARIABLES: Readonly<Record<Exclude<keyof PinsFile, 'rtorrent'>, string>> = {
  rutorrent: 'KOBOX_RUTORRENT',
  nanomon: 'KOBOX_NANOMON',
  speedtest: 'KOBOX_SPEEDTEST',
  nextcloud: 'KOBOX_NEXTCLOUD',
  nextcloudSso: 'KOBOX_NEXTCLOUD_SSO',
};

export const RETIRED_PIN_VARIABLES: readonly string[] = Object.values(FORMER_VARIABLES).flatMap((prefix) => [
  `${prefix}_URL`,
  `${prefix}_SHA256`,
]);

export interface ResolvedPins {
  readonly pins: ArtifactPins;
  // pin variables still set in the environment, which are not read
  readonly ignored: readonly string[];
}

export function artifactPinsFrom(env: Record<string, string | undefined>, file: PinsFile): ResolvedPins {
  const pins: Record<string, string> = {};
  for (const component of PINS_FILE.keyof().options) {
    const release = file[component];
    if (release !== undefined) {
      pins[`${component}Url`] = release.url;
      pins[`${component}Sha256`] = release.sha256;
    }
  }
  // a secret, so it stays out of the shipped file
  const password = env.KOBOX_NEXTCLOUD_ADMIN_PASSWORD;
  if (password !== undefined && password !== '') {
    pins.nextcloudAdminPassword = password;
  }
  const ignored = RETIRED_PIN_VARIABLES.filter((variable) => env[variable] !== undefined && env[variable] !== '');
  return { pins, ignored };
}
