import { DomainError } from '../shared/DomainError.js';
import { wholeDaysSeeded, type SeedRule } from './SeedRule.js';
import type { Label } from '../torrent/Label.js';

export class FolderSetApartTwiceError extends DomainError {
  constructor(label: Label) {
    super(`folder ${label.value} is set apart twice`);
  }
}

// A torrent Sonarr or Radarr never imported (a fake, a release they refused)
// would otherwise stay forever: past this many days it goes all the same.
export const AWAITED_IMPORT_AT_MOST_DAYS = 60;

// Who empties a folder: the member, by hand, or Sonarr and Radarr, which
// relabel a torrent once they imported it (see Label.marksImportOf).
export type FolderFeed = 'byHand' | 'importer';

// The rule one of a member's folders answers to instead of their usual one.
export interface FolderSeedRule {
  readonly label: Label;
  readonly rule: SeedRule;
  readonly feed?: FolderFeed; // absent: byHand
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

  // A torrent without a folder, or in one not set apart, answers to the usual
  // rule. One Sonarr or Radarr relabelled after importing it still belongs to
  // the folder it came from.
  forFolder(label: Label | undefined): SeedRule {
    return (
      (label === undefined
        ? undefined
        : this.folders.find(
            (folder) => folder.label.equals(label) || label.marksImportOf(folder.label),
          )
      )?.rule ?? this.usual
    );
  }

  isMetBy(
    torrent: { readonly ratio: number; readonly finishedAt: string; readonly label?: Label | undefined },
    now: string,
  ): boolean {
    if (this.awaitsImport(torrent.label)) {
      return wholeDaysSeeded(torrent.finishedAt, now) >= AWAITED_IMPORT_AT_MOST_DAYS;
    }
    return this.forFolder(torrent.label).isMetBy(torrent, now);
  }

  // Still in a folder Sonarr or Radarr feeds, under its own name: they have
  // not imported it yet, and its file exists nowhere else.
  private awaitsImport(label: Label | undefined): boolean {
    return (
      label !== undefined &&
      this.folders.some((folder) => folder.feed === 'importer' && folder.label.equals(label))
    );
  }
}
