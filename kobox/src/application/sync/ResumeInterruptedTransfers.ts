import type { SyncTransferRepository } from '../../domain/sync/ports.js';
import type { JobQueuePort } from '../jobs/JobQueuePort.js';
import { parseJob } from '../jobs/contract.js';
import type { RequeueTransfer } from './RequeueTransfer.js';

interface Deps {
  readonly transfers: Pick<SyncTransferRepository, 'listSending'>;
  readonly requeue: RequeueTransfer;
  readonly queue: Pick<JobQueuePort, 'enqueue'>;
}

// Stopping the worker kills the copy under way, and a transfer on its way is
// one no pass picks up. Only for a worker that starts, before it takes any job:
// at any other time, what is on its way may really be.
export class ResumeInterruptedTransfers {
  constructor(private readonly deps: Deps) {}

  // how many transfers were cut
  async execute(): Promise<number> {
    const cut = await this.deps.transfers.listSending();
    const leavingNow = new Set<string>();
    for (const transfer of cut) {
      if (transfer.id === undefined) {
        continue;
      }
      if ((await this.deps.requeue.execute(transfer.username, transfer.id)) === 'straight-away') {
        leavingNow.add(transfer.username.value);
      }
    }
    for (const username of leavingNow) {
      await this.deps.queue.enqueue(parseJob('send-pending-transfers', { username }));
    }
    return cut.length;
  }
}
