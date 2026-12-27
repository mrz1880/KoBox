import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '../../../tools/pins/wait-for-merge.sh');

// Stands in for GitHub's CLI: `gh pr view <url>` answers the next state listed
// in the file named after the pull request (the last one repeats), and
// `gh pr comment <url>` is recorded.
const FAKE_GH = `#!/usr/bin/env bash
here="$(dirname "$0")"
pull="$(basename "$3")"
case "$2" in
  view)
    head -1 "$here/$pull"
    if [ "$(wc -l < "$here/$pull")" -gt 1 ]; then
      tail -n +2 "$here/$pull" > "$here/$pull.next" && mv "$here/$pull.next" "$here/$pull"
    fi ;;
  comment) echo "$pull" >> "$here/comments" ;;
esac
`;

describe('tools/pins/wait-for-merge.sh', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'kobox-wait-merge-'));
    writeFileSync(join(dir, 'gh'), FAKE_GH);
    chmodSync(join(dir, 'gh'), 0o755);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function run(pulls: Readonly<Record<string, readonly string[]>>): Promise<{ code: number; stdout: string }> {
    for (const [pull, states] of Object.entries(pulls)) {
      writeFileSync(join(dir, pull), `${states.join('\n')}\n`);
    }
    const urls = Object.keys(pulls).map((pull) => `https://github.com/o/r/pull/${pull}`);
    const env = {
      ...process.env,
      PATH: `${dir}${delimiter}${process.env.PATH ?? ''}`,
      POLLS: '3',
      POLL_SECONDS: '0',
    };
    return new Promise((resolve) => {
      execFile('bash', [SCRIPT, ...urls], { env }, (error, stdout) => {
        resolve({ code: error === null ? 0 : Number(error.code), stdout });
      });
    });
  }

  const comments = (): string =>
    existsSync(join(dir, 'comments')) ? readFileSync(join(dir, 'comments'), 'utf8') : '';

  it('should_succeed_once_every_pull_request_is_merged', async () => {
    const result = await run({ '1': ['OPEN', 'MERGED'], '2': ['MERGED'] });

    expect(result.code).toBe(0);
    expect(comments()).toBe('');
  });

  it('should_fail_and_comment_on_the_pull_request_still_open_at_the_end', async () => {
    const result = await run({ '1': ['OPEN'], '2': ['MERGED'] });

    expect(result.code).toBe(1);
    expect(result.stdout).toContain('::error::https://github.com/o/r/pull/1');
    expect(comments()).toBe('1\n');
  });

  it('should_leave_alone_a_pull_request_a_person_closed', async () => {
    const result = await run({ '1': ['CLOSED'] });

    expect(result.code).toBe(0);
    expect(comments()).toBe('');
  });
});
