// Lire une boîte : ses dossiers, une recherche, un e-mail et ses pièces jointes. Tout se lit sans rien marquer comme lu.
import { Readable } from 'node:stream';
import { convert } from 'html-to-text';
import type { ImapFlow, MessageStructureObject } from 'imapflow';
import { type Acces, avecLaBoite, Transmise, dossiersDeRecherche, ouvrable, ouvrirLeDossier, role, unEmail } from './connexion.ts';
import { ErreurDeCourrier } from './erreur.ts';
import { adresses, estDansLeTexte, marques, motsCherches, nomDeLaPiece, partieDuTexte, pieces, tailleEstimee } from './message.ts';

// Une date de l'enveloppe, que le serveur dit en texte ou en date.
const enDate = (d: string | Date | undefined | null) => (d ? new Date(d) : null);

// Ce que `lire` rend au plus du texte d'un e-mail, en caractères.
export const LONGUEUR_DU_TEXTE = 20_000;

export type Dossier = { chemin: string; nom: string; role: string | null; messages: number | null; non_lus: number | null };

export async function dossiersDuClient(client: ImapFlow): Promise<Dossier[]> {
  const liste = await client.list({ statusQuery: { messages: true, unseen: true } });
  return liste.filter(ouvrable).map((d) => ({ chemin: d.path, nom: d.name, role: role(d), messages: d.status?.messages ?? null, non_lus: d.status?.unseen ?? null }));
}

// Les dossiers de la boîte, chacun avec son rôle et ses nombres d'e-mails.
export function dossiers(acces: Acces): Promise<Dossier[]> {
  return avecLaBoite(acces, dossiersDuClient);
}

export type Criteres = {
  dossier: string; // un chemin, ou * pour toute la boîte hors corbeille et indésirables
  texte?: string;
  de?: string;
  a?: string;
  sujet?: string;
  depuis?: string; // AAAA-MM-JJ
  jusqu_a?: string; // AAAA-MM-JJ, inclus
  non_lus?: boolean;
  important?: boolean;
  mot_cle?: string;
  limite: number;
};

export type Apercu = {
  dossier: string;
  uid: number;
  date: Date | null;
  de: string[];
  a: string[];
  sujet: string;
  lu: boolean;
  important: boolean;
  mots_cles: string[];
  avec_pieces: boolean;
};

// Chaque mot devient un critère, tous requis : imapflow ne répète pas une clé, les mots s'emboîtent par des groupes
// d'un seul terme, qu'il écrit entre parenthèses.
function tousLesMots(criteres: Record<string, string>[]): Record<string, unknown> {
  return criteres.reduceRight<Record<string, unknown>>((suite, critere) => (Object.keys(suite).length ? { ...critere, or: [suite] } : critere), {});
}

function recherche(criteres: Criteres): Record<string, unknown> {
  const r: Record<string, unknown> = tousLesMots([
    ...(criteres.texte ? motsCherches(criteres.texte).map((mot) => ({ text: mot })) : []),
    ...(criteres.sujet ? motsCherches(criteres.sujet).map((mot) => ({ subject: mot })) : []),
  ]);
  if (criteres.de) r.from = criteres.de;
  if (criteres.a) r.to = criteres.a;
  if (criteres.depuis) r.since = new Date(`${criteres.depuis}T00:00:00Z`);
  if (criteres.jusqu_a) r.before = new Date(new Date(`${criteres.jusqu_a}T00:00:00Z`).getTime() + 86_400_000);
  if (criteres.non_lus) r.seen = false;
  if (criteres.important !== undefined) r.flagged = criteres.important;
  if (criteres.mot_cle) r.keyword = criteres.mot_cle;
  if (Object.keys(r).length === 0) r.all = true;
  return r;
}

async function chercherDans(client: ImapFlow, dossier: string, criteres: Criteres) {
  const verrou = await ouvrirLeDossier(client, dossier);
  try {
    const trouves = await client.search(recherche(criteres), { uid: true });
    if (trouves === false) throw new ErreurDeCourrier('Le serveur refuse cette recherche : la reformuler avec des mots entiers, ou chercher par expéditeur, sujet ou date.');
    const uids = (trouves ?? []).sort((a, b) => b - a).slice(0, criteres.limite);
    const messages: Apercu[] = [];
    if (uids.length) {
      for await (const m of client.fetch(uids, { uid: true, envelope: true, flags: true, bodyStructure: true, internalDate: true }, { uid: true })) {
        messages.push({
          dossier,
          uid: m.uid,
          date: enDate(m.envelope?.date ?? m.internalDate),
          de: adresses(m.envelope?.from),
          a: adresses(m.envelope?.to),
          sujet: m.envelope?.subject ?? '',
          ...marques(m.flags),
          avec_pieces: m.bodyStructure ? pieces(m.bodyStructure).length > 0 : false,
        });
      }
    }
    messages.sort((a, b) => b.uid - a.uid);
    return { messages, total: (trouves ?? []).length };
  } finally {
    verrou.release();
  }
}

// Les e-mails qui répondent aux critères, du plus récent au plus ancien, `limite` au plus. encore : il y en a d'autres.
export function chercher(acces: Acces, criteres: Criteres): Promise<{ messages: Apercu[]; encore: boolean }> {
  return avecLaBoite(acces, async (client) => {
    if (criteres.dossier !== '*') {
      const { messages, total } = await chercherDans(client, criteres.dossier, criteres);
      return { messages, encore: total > messages.length };
    }
    const tous: Apercu[] = [];
    let encore = false;
    for (const dossier of await dossiersDeRecherche(client)) {
      const { messages, total } = await chercherDans(client, dossier, criteres);
      tous.push(...messages);
      encore ||= total > messages.length;
    }
    tous.sort((a, b) => (b.date?.getTime() ?? 0) - (a.date?.getTime() ?? 0));
    return { messages: tous.slice(0, criteres.limite), encore: encore || tous.length > criteres.limite };
  });
}

// Les octets d'une partie de l'e-mail du dossier ouvert, décodés.
export async function octetsDe(client: ImapFlow, uid: number, partie: string, maxBytes?: number): Promise<Buffer> {
  const telecharge = await client.download(String(uid), partie, { uid: true, ...(maxBytes ? { maxBytes } : {}) });
  if (!telecharge.content) return Buffer.alloc(0);
  const morceaux: Buffer[] = [];
  for await (const morceau of telecharge.content) morceaux.push(morceau as Buffer);
  return Buffer.concat(morceaux);
}

// Le texte d'une partie du dossier ouvert : le texte brut tel quel, le HTML rendu en texte.
export async function texteDe(client: ImapFlow, uid: number, partie: MessageStructureObject): Promise<string> {
  const brut = (await octetsDe(client, uid, partie.part ?? '1', 2 * 1024 * 1024)).toString('utf8').replace(/\r\n?/g, '\n');
  return partie.type === 'text/html' ? convert(brut, { wordwrap: false, selectors: [{ selector: 'img', format: 'skip' }] }) : brut;
}

export type PieceVue = { partie: string; nom: string; type: string; octets_estimes: number; dans_le_texte: boolean };

export type EmailLu = {
  dossier: string;
  uid: number;
  date: Date | null;
  de: string[];
  a: string[];
  copie: string[];
  repondre_a: string[];
  sujet: string;
  texte: string;
  tronque: boolean;
  lu: boolean;
  important: boolean;
  mots_cles: string[];
  pieces: PieceVue[];
};

// Un e-mail : ses en-têtes, son texte (le texte brut s'il existe, sinon le HTML rendu en texte), ses marques et ses
// pièces jointes, listées sans être téléchargées.
export function lire(acces: Acces, dossier: string, uid: number): Promise<EmailLu> {
  return avecLaBoite(acces, async (client) => {
    const verrou = await ouvrirLeDossier(client, dossier);
    try {
      const m = await unEmail(client, dossier, uid, { envelope: true, flags: true, bodyStructure: true });
      const partie = m.bodyStructure && partieDuTexte(m.bodyStructure);
      const texte = partie ? await texteDe(client, uid, partie) : '';
      const e = m.envelope;
      return {
        dossier,
        uid,
        date: enDate(e?.date),
        de: adresses(e?.from),
        a: adresses(e?.to),
        copie: adresses(e?.cc),
        repondre_a: adresses(e?.replyTo),
        sujet: e?.subject ?? '',
        texte: texte.slice(0, LONGUEUR_DU_TEXTE),
        tronque: texte.length > LONGUEUR_DU_TEXTE,
        ...marques(m.flags),
        pieces: (m.bodyStructure ? pieces(m.bodyStructure) : []).map((p) => ({
          partie: p.part ?? '1',
          nom: nomDeLaPiece(p) || 'piece',
          type: p.type,
          octets_estimes: tailleEstimee(p),
          dans_le_texte: estDansLeTexte(p),
        })),
      };
    } finally {
      verrou.release();
    }
  });
}

// La pièce d'un e-mail du dossier ouvert, par sa partie ; sans elle, le refus le dit.
async function trouverLaPiece(client: ImapFlow, dossier: string, uid: number, partie: string): Promise<MessageStructureObject> {
  const m = await unEmail(client, dossier, uid, { bodyStructure: true });
  const piece = (m.bodyStructure ? pieces(m.bodyStructure) : []).find((p) => (p.part ?? '1') === partie);
  if (!piece) throw new ErreurDeCourrier(`L'e-mail ${uid} n'a pas de pièce jointe en partie ${partie}.`);
  return piece;
}

// Le nom, le type et la taille estimée d'une pièce jointe, sans la télécharger.
export function ficheDUnePiece(acces: Acces, dossier: string, uid: number, partie: string): Promise<{ nom: string; type: string; octets_estimes: number }> {
  return avecLaBoite(acces, async (client) => {
    const verrou = await ouvrirLeDossier(client, dossier);
    try {
      const piece = await trouverLaPiece(client, dossier, uid, partie);
      return { nom: nomDeLaPiece(piece) || 'piece', type: piece.type, octets_estimes: tailleEstimee(piece) };
    } finally {
      verrou.release();
    }
  });
}

export type PieceAuFil = { nom: string; type: string; flux: ReadableStream<Uint8Array> };

// Une pièce jointe, lue au fil : `utiliser` reçoit la pièce, et la connexion reste ouverte jusqu'à ce qu'il l'ait lue.
// Une erreur de `utiliser` revient telle quelle.
export function lireUnePiece<T>(acces: Acces, dossier: string, uid: number, partie: string, utiliser: (piece: PieceAuFil) => Promise<T>): Promise<T> {
  return avecLaBoite(acces, async (client) => {
    const verrou = await ouvrirLeDossier(client, dossier);
    try {
      const piece = await trouverLaPiece(client, dossier, uid, partie);
      const telecharge = await client.download(String(uid), partie, { uid: true });
      if (!telecharge.content) throw new ErreurDeCourrier('La pièce est vide.');
      const flux = Readable.toWeb(telecharge.content) as ReadableStream<Uint8Array>;
      try {
        return await utiliser({ nom: nomDeLaPiece(piece) || 'piece', type: piece.type, flux });
      } catch (erreur) {
        throw new Transmise(erreur);
      }
    } finally {
      verrou.release();
    }
  });
}
