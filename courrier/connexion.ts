// La connexion aux deux serveurs d'une boîte : la réception (IMAP) et l'envoi (SMTP). Chaque geste ouvre sa connexion
// et la ferme. Hors de l'ordinateur lui-même, la connexion est chiffrée : dès l'ouverture sur les ports 993 et 465, par
// STARTTLS ailleurs. Une erreur d'un serveur se dit en une phrase, jamais telle quelle.
import { type FetchMessageObject, type FetchQueryObject, ImapFlow, type ListResponse } from 'imapflow';
import { createTransport } from 'nodemailer';
import { ErreurDeCourrier } from './erreur.ts';

export type Serveur = { hote: string; port: number };

// De quoi entrer dans une boîte, le mot de passe en clair.
export type Acces = { utilisateur: string; motDePasse: string; imap: Serveur; smtp: Serveur };

// Les noms de l'ordinateur lui-même, où la connexion reste en clair : les essais.
const LOCAUX = ['localhost', '127.0.0.1', '::1'];
const DELAI = 15_000;

function ouvrirLImap({ imap, utilisateur, motDePasse }: Acces): ImapFlow {
  const chiffre = imap.port === 993;
  const local = LOCAUX.includes(imap.hote);
  return new ImapFlow({
    host: imap.hote,
    port: imap.port,
    secure: chiffre,
    doSTARTTLS: chiffre ? undefined : !local,
    tls: { rejectUnauthorized: !local },
    auth: { user: utilisateur, pass: motDePasse },
    logger: false,
    connectionTimeout: DELAI,
    greetingTimeout: DELAI,
    socketTimeout: 120_000,
  });
}

export function ouvrirLeSmtp({ smtp, utilisateur, motDePasse }: Acces) {
  const chiffre = smtp.port === 465;
  const local = LOCAUX.includes(smtp.hote);
  return createTransport({
    host: smtp.hote,
    port: smtp.port,
    secure: chiffre,
    requireTLS: !chiffre && !local,
    tls: { rejectUnauthorized: !local },
    auth: { user: utilisateur, pass: motDePasse },
    connectionTimeout: DELAI,
    greetingTimeout: DELAI,
    socketTimeout: DELAI,
  });
}

// Les codes d'erreur d'un délai dépassé, chez nodemailer, imapflow et Node.
const DELAIS = new Set(['ETIMEDOUT', 'ETIMEOUT', 'CONNECT_TIMEOUT', 'GREETING_TIMEOUT', 'UPGRADE_TIMEOUT']);

// Ce qui arrive au serveur dont la connexion échoue, en un cas fixe, reconnu au code de l'erreur. Le texte de la
// bibliothèque reste dans `cause` : il décrirait ce que la connexion a rencontré, machines du réseau interne comprises.
export function echec(erreur: unknown): string {
  const { code, authenticationFailed } = (erreur ?? {}) as { code?: string; authenticationFailed?: boolean };
  if (authenticationFailed || code === 'EAUTH') return "refuse l'identifiant ou le mot de passe";
  if (code && DELAIS.has(code)) return `ne répond pas dans les ${DELAI / 1000} secondes`;
  return 'est injoignable';
}

// L'erreur d'une fonction donnée à un geste par qui l'appelle, qui lui revient telle quelle.
export class Transmise {
  readonly origine: unknown;
  constructor(origine: unknown) {
    this.origine = origine;
  }
}

// Le temps d'un geste sur une boîte : une connexion ouverte, puis fermée quoi qu'il arrive. Une erreur du serveur
// pendant le geste se dit en une phrase, l'erreur d'origine en `cause` ; celle d'une fonction de qui l'appelle lui revient.
export async function avecLaBoite<T>(acces: Acces, geste: (client: ImapFlow) => Promise<T>): Promise<T> {
  const client = ouvrirLImap(acces);
  // Sans écoute, une erreur de la connexion ferait tomber le programme.
  client.on('error', () => {});
  try {
    await client.connect();
  } catch (erreur) {
    throw new ErreurDeCourrier(`Le serveur de réception ${echec(erreur)}.`, { cause: erreur });
  }
  try {
    return await geste(client);
  } catch (erreur) {
    if (erreur instanceof ErreurDeCourrier) throw erreur;
    if (erreur instanceof Transmise) throw erreur.origine;
    throw new ErreurDeCourrier("Le serveur de réception n'a pas fait ce geste : réessayer, ou le faire depuis la messagerie de la boîte.", { cause: erreur });
  } finally {
    await client.logout().catch(() => client.close());
  }
}

// Essaie le compte sur les deux serveurs ; refuse en disant lequel ne va pas, et pourquoi.
export async function verifier(acces: Acces): Promise<void> {
  await avecLaBoite(acces, async () => {});
  const transport = ouvrirLeSmtp(acces);
  try {
    await transport.verify();
  } catch (erreur) {
    throw new ErreurDeCourrier(`Le serveur d'envoi ${echec(erreur)}.`, { cause: erreur });
  } finally {
    transport.close();
  }
}

// Ouvre un dossier le temps d'un geste ; en lecture seule, sauf pour un geste qui y change quelque chose.
export async function ouvrirLeDossier(client: ImapFlow, dossier: string, { ecriture = false } = {}) {
  try {
    return await client.getMailboxLock(dossier, { readOnly: !ecriture });
  } catch (erreur) {
    if ((erreur as { mailboxMissing?: boolean }).mailboxMissing || (erreur as { serverResponseCode?: string }).serverResponseCode === 'NONEXISTENT') {
      throw new ErreurDeCourrier(`Le dossier ${dossier} n'existe pas.`);
    }
    throw erreur;
  }
}

// Un e-mail du dossier ouvert, par son uid, avec ce que `quoi` demande ; sans lui, le refus le dit.
export async function unEmail(client: ImapFlow, dossier: string, uid: number, quoi: FetchQueryObject): Promise<FetchMessageObject> {
  const m = await client.fetchOne(String(uid), { uid: true, ...quoi }, { uid: true });
  if (!m) throw new ErreurDeCourrier(`L'e-mail ${uid} n'existe pas dans ${dossier} : un uid ne vaut que dans son dossier.`);
  return m;
}

const ROLES: Record<string, string> = {
  '\\Inbox': 'reception',
  '\\Drafts': 'brouillons',
  '\\Sent': 'envoyes',
  '\\Trash': 'corbeille',
  '\\Junk': 'indesirables',
  '\\Archive': 'archives',
  '\\All': 'tous',
  '\\Flagged': 'importants',
};

// Le rôle d'un dossier, en un mot : reception, brouillons, envoyes, corbeille, indesirables, archives, tous, importants.
export function role(dossier: ListResponse): string | null {
  return ROLES[dossier.specialUse ?? (dossier.path.toUpperCase() === 'INBOX' ? '\\Inbox' : '')] ?? null;
}

export const ouvrable = (d: ListResponse) => !d.flags.has('\\Noselect') && !d.flags.has('\\NonExistent');

// Les dossiers qu'un rôle désigne et que l'écriture et le classement demandent. imapflow lit le rôle que le serveur
// annonce (SPECIAL-USE), à défaut celui qu'un nom courant dit (« Drafts », « Brouillons », « Sent », « Trash »…).
export type Role = '\\Drafts' | '\\Sent' | '\\Trash';
const NOMS_DES_ROLES: Record<Role, string> = { '\\Drafts': 'Brouillons', '\\Sent': 'Envoyés', '\\Trash': 'Corbeille' };

// Le chemin du dossier de ce rôle ; sans lui, le refus le nomme, et dit la suite.
export async function exigerLeDossierDuRole(client: ImapFlow, role: Role, suite: string): Promise<string> {
  const chemin = (await client.list()).find((d) => d.specialUse === role && ouvrable(d))?.path;
  if (!chemin) throw new ErreurDeCourrier(`La boîte n'a pas de dossier ${NOMS_DES_ROLES[role]} : ${suite}`);
  return chemin;
}

// Les dossiers où l'on cherche dans toute la boîte : tous, sauf la corbeille, les indésirables et le dossier qui
// répète tous les autres.
export async function dossiersDeRecherche(client: ImapFlow): Promise<string[]> {
  return (await client.list()).filter((d) => ouvrable(d) && !['\\Trash', '\\Junk', '\\All'].includes(d.specialUse ?? '')).map((d) => d.path);
}

// Les uids qui existent dans le dossier ouvert ; un uid qui manque est refusé, rien n'est fait.
export async function exigerLesUids(client: ImapFlow, dossier: string, uids: number[]) {
  const trouves = new Set((await client.search({ uid: uids.join(',') }, { uid: true })) || []);
  const manquent = uids.filter((uid) => !trouves.has(uid));
  if (manquent.length) throw new ErreurDeCourrier(`Aucun e-mail n'a l'uid ${manquent.join(', ')} dans ${dossier} : rien n'est fait.`);
}
