// Une boîte d'essai, IMAP et SMTP en mémoire (imapkit, qui note chaque envoi SMTP dans son journal), pour les essais de
// la brique et ceux de l'OS qui s'en sert : la lancer, y déposer un e-mail, lire un dossier, lire ce qui est parti, et
// l'arrêter. Ses dossiers : la réception, Brouillons, Envoyes, Corbeille et Classement, d'autres au besoin. Elle ne sert
// qu'aux essais : imapkit et smtp-server sont des dépendances de développement.
import type { AddressInfo } from 'node:net';
import imapkit from 'imapkit';
import { type Acces, avecLaBoite } from './connexion.ts';

export type OptionsDeLaBoite = {
  // Les extensions que le serveur annonce : SPECIAL-USE (le rôle des dossiers), UIDPLUS (l'uid d'un dépôt), MOVE.
  extensions?: ('SPECIAL-USE' | 'UIDPLUS' | 'MOVE')[];
  // Les dossiers, en plus de la réception, chacun avec son rôle s'il en a un.
  dossiers?: Record<string, { role?: '\\Drafts' | '\\Sent' | '\\Trash' | '\\Junk' | '\\Archive'; sansMotsCles?: boolean }>;
  // Les comptes de la boîte, par identifiant : tous ont le même mot de passe.
  comptes?: string[];
};

export const MOT_DE_PASSE_D_ESSAI = 'le-mot-de-passe-de-la-boite';

const DOSSIERS: NonNullable<OptionsDeLaBoite['dossiers']> = {
  Brouillons: { role: '\\Drafts' },
  Envoyes: { role: '\\Sent' },
  Corbeille: { role: '\\Trash' },
  Classement: {},
};

export type EmailDuDossier = { uid: number; flags: string[]; source: string };
export type EmailParti = { de: string; a: string[]; texte: string };

export async function lancerUneBoiteDEssai(adresse: string, options: OptionsDeLaBoite = {}) {
  const dossiers = options.dossiers ?? DOSSIERS;
  const serveur = imapkit({
    plugins: options.extensions ?? ['SPECIAL-USE', 'UIDPLUS', 'MOVE'],
    journal: true,
    users: Object.fromEntries([adresse, ...(options.comptes ?? [])].map((compte) => [compte, { password: MOT_DE_PASSE_D_ESSAI }])),
    storage: {
      INBOX: {},
      '': {
        separator: '/',
        folders: Object.fromEntries(
          Object.entries(dossiers).map(([nom, d]) => [nom, { ...(d.role ? { 'special-use': d.role } : {}), ...(d.sansMotsCles ? { allowPermanentFlags: false } : {}) }]),
        ),
      },
    },
    smtp: { port: 0, host: '127.0.0.1' },
  });
  const imap = { hote: '127.0.0.1', port: await serveur.start(0, '127.0.0.1') };
  const smtp = { hote: '127.0.0.1', port: (serveur.smtpServer!.server.address() as AddressInfo).port };
  const acces: Acces = { utilisateur: adresse, motDePasse: MOT_DE_PASSE_D_ESSAI, imap, smtp };
  let lus = 0;

  return {
    acces,

    // Dépose un e-mail, en source MIME, dans un dossier ; rend son uid.
    async deposer(dossier: string, source: string): Promise<number> {
      return avecLaBoite(acces, async (client) => {
        const pose = await client.append(dossier, source);
        if (pose && pose.uid) return pose.uid;
        const verrou = await client.getMailboxLock(dossier, { readOnly: true });
        try {
          return client.mailbox ? client.mailbox.uidNext - 1 : 0;
        } finally {
          verrou.release();
        }
      });
    },

    // Les e-mails d'un dossier : uid, marques et source.
    async contenu(dossier: string): Promise<EmailDuDossier[]> {
      return avecLaBoite(acces, async (client) => {
        const verrou = await client.getMailboxLock(dossier, { readOnly: true });
        try {
          const liste: EmailDuDossier[] = [];
          if (client.mailbox && client.mailbox.exists) {
            for await (const m of client.fetch('1:*', { uid: true, flags: true, source: true })) liste.push({ uid: m.uid, flags: [...(m.flags ?? [])], source: m.source!.toString('utf8') });
          }
          return liste;
        } finally {
          verrou.release();
        }
      });
    },

    // Les e-mails partis par SMTP depuis le dernier appel : leur enveloppe et leur message.
    partis(): EmailParti[] {
      const entrees = serveur.control.journal({ type: 'smtp', since: lus }) as { seq: number; mailFrom: string; rcptTo: string[]; message: string }[];
      lus = entrees.at(-1)?.seq ?? lus;
      return entrees.map((e) => ({ de: e.mailFrom, a: [...e.rcptTo].sort(), texte: Buffer.from(e.message, 'base64').toString('utf8') }));
    },

    arreter: () => serveur.stop(),
  };
}
