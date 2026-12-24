import { messageOf } from '../../domain/shared/errorMessage.js';
import type { TorrentInstanceRepository } from '../../domain/torrent/ports.js';
import type { UserRepository } from '../../domain/user/ports.js';
import type { RenderRtorrentConfig } from './RenderRtorrentConfig.js';

interface Deps {
  readonly users: Pick<UserRepository, 'listAll'>;
  readonly instances: Pick<TorrentInstanceRepository, 'findByUsername'>;
  readonly render: Pick<RenderRtorrentConfig, 'execute'>;
}

export class MembersNotRenderedError extends Error {
  constructor(failures: readonly string[]) {
    super(`rTorrent config not rendered for ${failures.join('; ')}`);
    this.name = 'MembersNotRenderedError';
  }
}

// Every member's rTorrent rendered again, run by `kobox install` once the
// components are in place. A config written for a new rTorrent build and the
// unit that starts that build move together, so each member restarts once,
// straight onto the pair. A member that fails does not hold the others back:
// the rest are rendered, then the failure names who is left.
export class RenderEveryRtorrentConfig {
  constructor(private readonly deps: Deps) {}

  async execute(): Promise<void> {
    const failures: string[] = [];
    for (const user of await this.deps.users.listAll()) {
      if ((await this.deps.instances.findByUsername(user.username)) === undefined) {
        continue;
      }
      try {
        await this.deps.render.execute({ username: user.username });
      } catch (error) {
        failures.push(`${user.username.value}: ${messageOf(error)}`);
      }
    }
    if (failures.length > 0) {
      throw new MembersNotRenderedError(failures);
    }
  }
}
