import type { Language, LanguageValue } from '../../domain/portal/Language.js';
import { mailLanguageOf } from '../portal/mailLanguage.js';
import type { OutboxMailDraft } from './MailOutboxPort.js';

const LOCALE: Record<LanguageValue, string> = { fr: 'fr-FR', en: 'en-GB' };

// 'YYYY-MM-DD' as a member reads it: "mardi 29 décembre"
function spelledOut(day: string, language: LanguageValue): string {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString(LOCALE[language], {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  });
}

const TEXT: Record<
  LanguageValue,
  { readonly subject: string; readonly lines: (username: string, day: string) => readonly string[] }
> = {
  fr: {
    subject: 'La seedbox redémarre demain matin vers 5 h',
    lines: (username, day) => [
      `Bonjour ${username},`,
      '',
      `La seedbox redémarre demain, ${day}, vers 5 h, pour terminer d'installer des mises à jour.`,
      'La coupure dure quelques minutes : rTorrent, le portail et les tunnels VPN reviennent seuls.',
      '',
      'Rien à faire de ton côté.',
    ],
  },
  en: {
    subject: 'The seedbox restarts tomorrow around 5 am',
    lines: (username, day) => [
      `Hello ${username},`,
      '',
      `The seedbox restarts tomorrow, ${day}, around 5 am, to finish installing updates.`,
      'It is down for a few minutes: rTorrent, the portal and the VPN tunnels come back on their own.',
      '',
      'Nothing to do on your side.',
    ],
  },
};

export function restartMail(input: {
  readonly recipient: string;
  readonly username: string;
  readonly language: Language | undefined;
  // 'YYYY-MM-DD', the box's calendar day of the restart
  readonly day: string;
}): OutboxMailDraft {
  const language = mailLanguageOf(input.language);
  const text = TEXT[language];
  return {
    recipient: input.recipient,
    subject: text.subject,
    body: text.lines(input.username, spelledOut(input.day, language)).join('\n'),
  };
}
