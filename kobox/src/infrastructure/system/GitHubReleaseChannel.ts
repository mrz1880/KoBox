import type { ReleaseChannelPort } from '../../application/maintenance/WeeklyMaintenancePorts.js';
import type { LatestRelease } from '../../domain/maintenance/weeklyMaintenance.js';

export type JsonFetch = (
  url: string,
  init: { headers: Record<string, string>; signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

const API = 'https://api.github.com';
// the branch a box follows: what is merged there is what it runs
const RELEASE_BRANCH = 'main';
const TIMEOUT_MS = 20_000;
// a skipped job (path filters) or a neutral one does not hold a release back
const PASSING = new Set(['success', 'skipped', 'neutral']);

interface CheckRuns {
  readonly total_count: number;
  readonly check_runs: readonly { readonly status: string; readonly conclusion: string | null }[];
}

// 'owner/name' of the GitHub repository a clone's remote points at
export function githubRepositoryOf(remote: string): string {
  const match = /github\.com[/:]([^/]+\/[^/]+?)(?:\.git)?$/.exec(remote.trim());
  if (match?.[1] === undefined) {
    throw new Error(`${remote} is not a GitHub repository`);
  }
  return match[1];
}

// The public repository's API, unauthenticated: two requests a week, far
// under GitHub's anonymous limit, and no token kept on the box.
export class GitHubReleaseChannel implements ReleaseChannelPort {
  constructor(
    private readonly fetchFn: JsonFetch,
    // 'owner/name'
    private readonly repository: string,
  ) {}

  async latest(): Promise<LatestRelease> {
    const head = (await this.get(`/repos/${this.repository}/commits/${RELEASE_BRANCH}`)) as { sha: string };
    const runs = (await this.get(
      `/repos/${this.repository}/commits/${head.sha}/check-runs?per_page=100`,
    )) as CheckRuns;
    const green =
      runs.total_count > 0 &&
      runs.check_runs.every(
        (run) => run.status === 'completed' && run.conclusion !== null && PASSING.has(run.conclusion),
      );
    return { sha: head.sha, green };
  }

  private async get(path: string): Promise<unknown> {
    const response = await this.fetchFn(`${API}${path}`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'kobox' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`GitHub answered ${String(response.status)} for ${path}`);
    }
    return response.json();
  }
}
