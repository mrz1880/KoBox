import { describe, expect, it } from 'vitest';
import {
  GitHubReleaseChannel,
  githubRepositoryOf,
} from '../../../../src/infrastructure/system/GitHubReleaseChannel.js';

const SHA = 'b'.repeat(40);

// answers like api.github.com, from a table of path to body
function github(routes: Record<string, unknown>) {
  const asked: string[] = [];
  const fetchFn = (url: string) => {
    asked.push(url);
    const body = routes[new URL(url).pathname];
    return Promise.resolve({
      ok: body !== undefined,
      status: body === undefined ? 404 : 200,
      json: () => Promise.resolve(body),
    });
  };
  return { asked, fetchFn };
}

function checks(...runs: { status: string; conclusion: string | null }[]) {
  return { total_count: runs.length, check_runs: runs };
}

describe('the newest KoBox release, as GitHub knows it', () => {
  it('should_call_green_a_commit_whose_every_check_passed', async () => {
    const { fetchFn } = github({
      '/repos/acme/KoBox/commits/main': { sha: SHA },
      [`/repos/acme/KoBox/commits/${SHA}/check-runs`]: checks(
        { status: 'completed', conclusion: 'success' },
        { status: 'completed', conclusion: 'skipped' },
      ),
    });

    expect(await new GitHubReleaseChannel(fetchFn, 'acme/KoBox').latest()).toEqual({ sha: SHA, green: true });
  });

  it.each([
    ['a check failed', checks({ status: 'completed', conclusion: 'success' }, { status: 'completed', conclusion: 'failure' })],
    ['a check still runs', checks({ status: 'in_progress', conclusion: null })],
    ['no check ran at all', checks()],
  ])('should_not_call_green_a_commit_where_%s', async (_case, runs) => {
    const { fetchFn } = github({
      '/repos/acme/KoBox/commits/main': { sha: SHA },
      [`/repos/acme/KoBox/commits/${SHA}/check-runs`]: runs,
    });

    expect(await new GitHubReleaseChannel(fetchFn, 'acme/KoBox').latest()).toEqual({ sha: SHA, green: false });
  });

  it('should_fail_loudly_when_github_does_not_answer', async () => {
    const { fetchFn } = github({});

    await expect(new GitHubReleaseChannel(fetchFn, 'acme/KoBox').latest()).rejects.toThrow('GitHub answered 404');
  });
});

describe('the GitHub repository a clone follows', () => {
  it.each([
    ['https://github.com/acme/KoBox.git', 'acme/KoBox'],
    ['https://github.com/acme/KoBox', 'acme/KoBox'],
    ['git@github.com:acme/KoBox.git', 'acme/KoBox'],
  ])('should_read_%s_as_%s', (remote, repository) => {
    expect(githubRepositoryOf(remote)).toBe(repository);
  });

  it('should_refuse_a_remote_that_is_not_on_github', () => {
    expect(() => githubRepositoryOf('https://gitlab.com/acme/KoBox.git')).toThrow('not a GitHub repository');
  });
});
