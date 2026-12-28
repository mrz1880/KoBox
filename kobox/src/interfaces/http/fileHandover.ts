import type { FastifyReply } from 'fastify';
import type { Username } from '../../domain/user/Username.js';

// What a quoted header value carries as is; every other character is a stand-in
// there, and exact in the encoded name next to it.
const NOT_PLAIN = /[^\x20-\x7e]|["%\\]/gu;

// RFC 8187: what encodeURIComponent leaves and that notation does not allow
function encodedName(name: string): string {
  return encodeURIComponent(name).replace(
    /['()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function dispositionOf(kind: 'inline' | 'attachment', name: string): string {
  const plain = name.replace(NOT_PLAIN, '_');
  const header = `${kind}; filename="${plain}"`;
  return plain === name ? header : `${header}; filename*=UTF-8''${encodedName(name)}`;
}

/**
 * Hands a member's file over to nginx, whatever its name: a header holds plain
 * characters only, and nginx decodes the path it is given.
 *
 * @param reply the answer nginx takes over
 * @param owner whose home the file is in
 * @param file its path in that home, its name, and whether it opens in the page
 */
export function handOverFile(
  reply: FastifyReply,
  owner: Username,
  file: {
    readonly path: string;
    readonly name: string;
    readonly shownAs: 'inline' | 'attachment';
  },
): FastifyReply {
  const encodedPath = file.path.split('/').map(encodeURIComponent).join('/');
  return reply
    .header('x-accel-redirect', `/internal-media/${owner.value}/${encodedPath}`)
    .header('content-disposition', dispositionOf(file.shownAs, file.name));
}
