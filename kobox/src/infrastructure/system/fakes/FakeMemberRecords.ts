import type { MemberRecordsPort } from '../../../domain/user/ports.js';
import type { Username } from '../../../domain/user/Username.js';

export class FakeMemberRecords implements MemberRecordsPort {
  readonly forgotten: string[] = [];

  forget(username: Username): Promise<void> {
    this.forgotten.push(username.value);
    return Promise.resolve();
  }
}
