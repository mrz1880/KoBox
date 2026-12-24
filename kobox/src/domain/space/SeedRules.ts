import { DomainError } from '../shared/DomainError.js';
import type { SeedRule } from './SeedRule.js';
import type { Label } from '../torrent/Label.js';

export class FolderSetApartTwiceError extends DomainError {
  constructor(label: Label) {
    super(`folder ${label.value} is set apart twice`);
  }
}

// The rule one of a member's folders answers to instead of their usual one.
export interface FolderSeedRule {
  readonly label: Label;
  readonly rule: SeedRule;
}

// Every rule a member's torrents answer to: their usual one (the box's or
// their own), and one per folder they set apart, such as a ratio for what
// they fetch by hand and days for what Sonarr and Radarr already imported.
export class SeedRules {
  private constructor(
    readonly usual: SeedRule,
    readonly folders: readonly FolderSeedRule[],
  ) {}

  static of(usual: SeedRule, folders: readonly FolderSeedRule[]): SeedRules {
    // two rules for one folder: which one would judge its torrents?
    const twice = folders.find((folder, index) =>
      folders.slice(0, index).some((earlier) => earlier.label.equals(folder.label)),
    );
    if (twice !== undefined) {
      throw new FolderSetApartTwiceError(twice.label);
    }
    return new SeedRules(usual, folders);
  }

  // A torrent without a folder, or in one not set apart, answers to the usual rule.
  forFolder(label: Label | undefined): SeedRule {
    return (
      (label === undefined ? undefined : this.folders.find((folder) => folder.label.equals(label)))
        ?.rule ?? this.usual
    );
  }

  isMetBy(
    torrent: { readonly ratio: number; readonly finishedAt: string; readonly label?: Label | undefined },
    now: string,
  ): boolean {
    return this.forFolder(torrent.label).isMetBy(torrent, now);
  }
}
