import { execFile } from 'node:child_process';

export interface CommandRequest {
  readonly command: string;
  readonly args: readonly string[];
  readonly stdin?: string;
  readonly timeoutMs?: number; // default 60 s; network probes want much less
  // Overlay merged over the child's environment (apt wants DEBIAN_FRONTEND,
  // easy-rsa its EASYRSA_* family). Still argv-only: no shell is ever involved.
  readonly env?: Readonly<Record<string, string>>;
  // working directory of the child; the parent's when absent
  readonly cwd?: string;
}

export interface CommandResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

// Argv-only by type: there is no API to pass a shell string, which removes the
// legacy `bash -c "... ${var} ..."` injection class wholesale.
export interface CommandRunner {
  run(request: CommandRequest): Promise<CommandResult>;
}

export class CommandFailedError extends Error {
  constructor(request: CommandRequest, result: CommandResult) {
    // argv is safe to include: callers pass VO-validated values, never secrets
    // (secrets travel via stdin, which is deliberately not echoed here).
    super(
      `${request.command} ${request.args.join(' ')} failed with exit ${String(result.exitCode)}: ${result.stderr.trim()}`,
    );
    this.name = 'CommandFailedError';
  }
}

export async function runOrThrow(
  runner: CommandRunner,
  request: CommandRequest,
): Promise<CommandResult> {
  const result = await runner.run(request);
  if (result.exitCode !== 0) {
    throw new CommandFailedError(request, result);
  }
  return result;
}

// For commands whose non-zero exit can mean the state we want already holds
// (groupdel on a group already gone, a reload of a unit that is not installed).
export async function runAllowing(
  runner: CommandRunner,
  request: CommandRequest,
  okExitCodes: readonly number[],
): Promise<CommandResult> {
  const result = await runner.run(request);
  if (result.exitCode !== 0 && !okExitCodes.includes(result.exitCode)) {
    throw new CommandFailedError(request, result);
  }
  return result;
}

// The worker's own environment holds its secrets (worker.env, which only root
// may read). A command that changes account starts from nothing but where to
// find programs; runuser itself sets HOME, USER and SHELL.
function environmentOf(request: CommandRequest): NodeJS.ProcessEnv {
  const inherited =
    request.command === 'runuser'
      ? { PATH: process.env.PATH, LANG: process.env.LANG }
      : process.env;
  return { ...inherited, ...request.env };
}

export class ExecFileRunner implements CommandRunner {
  run(request: CommandRequest): Promise<CommandResult> {
    const timeoutMs = request.timeoutMs ?? 60_000;
    return new Promise((resolve, reject) => {
      const child = execFile(
        request.command,
        [...request.args],
        {
          encoding: 'utf8',
          timeout: timeoutMs,
          env: environmentOf(request),
          ...(request.cwd !== undefined && { cwd: request.cwd }),
        },
        (error, stdout, stderr) => {
          if (error?.killed === true) {
            // node only says "Command failed", which reads as the command's own failure
            reject(
              new Error(`${request.command} ${request.args.join(' ')} timed out after ${String(timeoutMs)} ms`),
            );
            return;
          }
          if (error && typeof error.code !== 'number') {
            // spawn failure (ENOENT, timeout kill) — not a command exit code
            reject(error instanceof Error ? error : new Error('spawn failed'));
            return;
          }
          resolve({ stdout, stderr, exitCode: error && typeof error.code === 'number' ? error.code : 0 });
        },
      );
      if (request.stdin !== undefined) {
        // EPIPE from a child that died before reading stdin must not crash us;
        // the exit-code path already reports the failure
        child.stdin?.on('error', () => undefined);
        child.stdin?.write(request.stdin);
        child.stdin?.end();
      }
    });
  }
}
