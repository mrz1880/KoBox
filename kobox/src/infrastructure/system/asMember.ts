import type { Username } from '../../domain/user/Username.js';
import type { CommandRequest } from './CommandRunner.js';

// A command on a path inside a member's home runs as that member: they own the
// folders, so any of them can be a link by the time the command reaches it,
// and only the kernel can refuse what the member could not do themselves.
export function asMember(
  username: Username,
  command: string,
  args: readonly string[],
): CommandRequest {
  return { command: 'runuser', args: ['-u', username.value, '--', command, ...args] };
}
