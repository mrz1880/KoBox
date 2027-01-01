#!/usr/bin/env node
import { messageOf } from '../../domain/shared/errorMessage.js';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseJob } from '../../application/jobs/contract.js';
import { ensureSpoolDir } from '../../infrastructure/spool/TorrentEventSpool.js';
import { runMemberPacedLane } from './memberPacedLane.js';
import { buildContainer, spoolDir, type Container } from '../composition.js';

// Converts spooled rtorrent events (owner-authenticated files) into typed
// jobs; anything the contract rejects is logged and dropped, never fatal.
async function sweepSpool(c: Container): Promise<void> {
  for (const event of await c.spoolSweeper.sweep()) {
    try {
      await c.queue.enqueue(parseJob('torrent-event', event.payload));
    } catch (error) {
      c.logger.warn(
        { username: event.username, error: messageOf(error) },
        'invalid torrent event dropped',
      );
    }
  }
}

async function runBoxLane(
  c: Container,
  isStopping: () => boolean,
  pause: () => Promise<void>,
): Promise<void> {
  while (!isStopping()) {
    await sweepSpool(c);
    const processed = await c.worker.processNext('box');
    if (!processed) {
      await pause();
    }
  }
}

// The root worker: the only process that both reads the queue and touches
// infrastructure/system. Runs as a systemd service in production; --once
// sweeps the event spool, drains the queue and exits (tests, cron setups).
async function main(): Promise<void> {
  const once = process.argv.includes('--once');
  const c = buildContainer('kobox-worker');
  const signal = { stopping: false };
  const stop = (name: string) => {
    c.logger.info({ signal: name }, 'stopping after current job');
    signal.stopping = true;
  };
  process.on('SIGTERM', () => { stop('SIGTERM'); });
  process.on('SIGINT', () => { stop('SIGINT'); });
  c.logger.info({ once }, 'kobox worker started');
  try {
    ensureSpoolDir(spoolDir());
    const recovered = await c.queue.recoverStale();
    if (recovered > 0) {
      c.logger.warn({ recovered }, 'stale running jobs marked failed');
    }
    if (once) {
      await sweepSpool(c);
      const count = await c.worker.drain();
      c.logger.info({ count }, 'queue drained');
      return;
    }
    // Daemon mode = systemd service = every boot: the oneshot restores the
    // filter table from the persisted file, but the nat masquerade lives
    // outside the ruleset (shared table) — reconverge it here.
    await c.queue.enqueue(parseJob('apply-firewall', {}));
    // the service alone, never --once: a command of the admin's can drain the
    // queue while the service is really sending
    const resumed = await c.syncUseCases.resumeInterrupted.execute();
    if (resumed > 0) {
      c.logger.warn({ resumed }, 'transfers cut by the last stop put back in the queue');
    }
    const pause = () => sleep(1000);
    await Promise.all([
      runBoxLane(c, () => signal.stopping, pause),
      runMemberPacedLane(c.worker, { isStopping: () => signal.stopping, pause }),
    ]);
  } finally {
    c.db.close();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${messageOf(error)}\n`);
  // at once: a transfer under way would keep a worker that no longer works alive
  // for hours, and systemd starts a new one
  process.exit(1);
});
