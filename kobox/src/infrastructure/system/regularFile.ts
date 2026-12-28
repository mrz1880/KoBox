import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';

export interface RegularFile {
  readonly ownerUid: number;
  readonly content: string;
}

// What a path holds when anybody may have put something there: a link is not
// followed, a named pipe is not waited on, and the owner, the type and the size
// are those of the file really open, not of whatever the name leads to by then.
// Undefined for anything that is not a plain file of an acceptable size.
export function readRegularFile(path: string, maxBytes = Infinity): RegularFile | undefined {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    return undefined;
  }
  try {
    const facts = fstatSync(fd);
    if (!facts.isFile() || facts.size > maxBytes) {
      return undefined;
    }
    return { ownerUid: facts.uid, content: readFileSync(fd, 'utf8') };
  } finally {
    closeSync(fd);
  }
}
