import { parseJob } from '../../application/jobs/contract.js';
import type { JobQueuePort } from '../../application/jobs/JobQueuePort.js';
import type { FinishedScriptArgs, FinishedScriptsPort } from '../../domain/torrent/ports.js';
import type { Username } from '../../domain/user/Username.js';

// A member's scripts take the time they take: they get a job of their own, in
// the member-paced lane, and the event is over without them.
export class EnqueueFinishedScripts implements FinishedScriptsPort {
  constructor(private readonly queue: Pick<JobQueuePort, 'enqueue'>) {}

  async runFinishedScripts(username: Username, args: FinishedScriptArgs): Promise<void> {
    await this.queue.enqueue(
      parseJob('run-finished-scripts', { username: username.value, ...args }),
    );
  }
}
