import type { UserRepository } from '../../domain/user/ports.js';
import type { Username } from '../../domain/user/Username.js';

// Whether work done in a member's name may go on: neither suspended, nor being
// deleted, nor gone. Asked again before each step of a job that lasts, since
// the box closes accounts while it runs.
export async function isActiveMember(
  users: Pick<UserRepository, 'findByUsername'>,
  username: Username,
): Promise<boolean> {
  const user = await users.findByUsername(username);
  return user !== undefined && !user.status.isSuspended();
}
