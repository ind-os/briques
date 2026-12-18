// Un e-mail composé sans réseau : ses adresses, son message MIME, sa copie cachée ôtée à l'envoi, et ce qu'une réponse
// ou un transfert tirent de l'e-mail d'origine (« Re: », « Fwd: », destinataires, citation).
import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import { ErreurDeCourrier } from './erreur.ts';

// Le poids de toutes les pièces d'un e-mail, au plus : encodées, elles restent sous les 25 Mo que la plupart des
// serveurs d'envoi acceptent.
export const POIDS_MAXIMAL = 15_000_000;

export type Piece = { nom: string; type: string; octets: Buffer };

// Qui écrit : l'adresse de la boîte, et le nom qu'elle montre.
export type Expediteur = { adresse: string; nom?: string };

// Un e-mail à écrire : les adresses en « adresse » ou « Nom <adresse> », le texte brut et, s'il y en a, le même en HTML.
// en_reponse_a : l'e-mail auquel il répond, dont il rejoint la conversation.
export type EmailAEcrire = {
  de: Expediteur;
  a: string[];
  copie?: string[];
  copie_cachee?: string[];
  sujet: string;
  texte: string;
  html?: string;
  pieces?: Piece[];
  en_reponse_a?: { dossier: string; uid: number };
};

type Adresse = { nom: string; adresse: string };

// Une adresse e-mail : un nom local, une arobase, un domaine qui a un point.
const ADRESSE_EMAIL = /^[^\s@<>()[\],;:"]+@[^\s@<>()[\],;:"]+\.[^\s@<>()[\],;:"]+$/;

// Une adresse saisie : « jeanne@example.org » ou « Jeanne Dupont <jeanne@example.org> ».
export function lireUneAdresse(saisie: string): Adresse {
  const texte = saisie.trim();
  const avecNom = /^(.*?)\s*<([^<>]+)>$/.exec(texte);
  const nom = (avecNom?.[1] ?? '').replace(/^"(.*)"$/, '$1').trim();
  const adresse = (avecNom?.[2] ?? texte).trim().toLowerCase();
  if (!ADRESSE_EMAIL.test(adresse) || /[\r\n,;]/.test(texte)) throw new ErreurDeCourrier(`Cette adresse e-mail ne va pas : ${texte}.`);
  return { nom, adresse };
}

const ecrire = (a: Adresse) => (a.nom ? `${a.nom} <${a.adresse}>` : a.adresse);
const pourNodemailer = (saisies: string[] | undefined) => (saisies ?? []).map(lireUneAdresse).map((a) => ({ name: a.nom, address: a.adresse }));

// Toutes les adresses à qui l'e-mail part, chacune une fois : à, copie et copie cachée.
export function destinataires(email: Pick<EmailAEcrire, 'a' | 'copie' | 'copie_cachee'>): string[] {
  return [...new Set([...email.a, ...(email.copie ?? []), ...(email.copie_cachee ?? [])].map((s) => lireUneAdresse(s).adresse))];
}

// Les pièces d'un e-mail, sous le poids maximal ; au-delà, le refus nomme la pièce de trop.
export function exigerLePoids(pieces: Piece[]) {
  let poids = 0;
  for (const p of pieces) {
    poids += p.octets.byteLength;
    if (poids > POIDS_MAXIMAL) {
      throw new ErreurDeCourrier(`Avec « ${p.nom} », les pièces jointes dépassent ${POIDS_MAXIMAL / 1_000_000} Mo, la limite d'un e-mail : rien ne part ni ne se dépose. En joindre moins, ou de plus légères.`);
    }
  }
}

export type Fil = { enReponseA?: string; references: string[] };

// Un e-mail prêt à partir : le message MIME, copie cachée comprise, son Message-ID, tous ses destinataires, et le
// Message-ID de l'e-mail auquel il répond.
export type Message = { brut: Buffer; messageId: string; destinataires: string[]; enReponseA?: string };

// Le message MIME, avec sa copie cachée : la boîte la garde dans le brouillon et dans les envoyés, et l'envoi l'ôte
// (sansCopieCachee).
export async function composer(email: EmailAEcrire, fil: Fil): Promise<Message> {
  const pieces = email.pieces ?? [];
  exigerLePoids(pieces);
  const de = lireUneAdresse(email.de.adresse);
  const noeud = new MailComposer({
    from: { name: email.de.nom ?? '', address: de.adresse },
    to: pourNodemailer(email.a),
    cc: pourNodemailer(email.copie),
    bcc: pourNodemailer(email.copie_cachee),
    subject: email.sujet,
    text: email.texte,
    ...(email.html ? { html: email.html } : {}),
    ...(fil.enReponseA ? { inReplyTo: fil.enReponseA } : {}),
    ...(fil.references.length ? { references: fil.references } : {}),
    attachments: pieces.map((p) => ({ filename: p.nom, contentType: p.type, content: p.octets })),
  }).compile();
  noeud.keepBcc = true;
  return { brut: await noeud.build(), messageId: noeud.messageId(), destinataires: destinataires(email), enReponseA: fil.enReponseA };
}

// Le message sans son en-tête Bcc, ni ses lignes de suite : ce qui part chez les destinataires.
export function sansCopieCachee(brut: Buffer): Buffer {
  const texte = brut.toString('latin1');
  const fin = texte.search(/\r?\n\r?\n/);
  if (fin < 0) return brut;
  const gardees: string[] = [];
  let dansBcc = false;
  for (const ligne of texte.slice(0, fin).split(/\r?\n/)) {
    if (/^[ \t]/.test(ligne)) {
      if (!dansBcc) gardees.push(ligne);
      continue;
    }
    dansBcc = /^bcc:/i.test(ligne);
    if (!dansBcc) gardees.push(ligne);
  }
  return Buffer.from(gardees.join('\r\n') + texte.slice(fin), 'latin1');
}

// Le fil d'une réponse : In-Reply-To, le Message-ID d'origine, et References, ceux de l'origine suivis de lui.
export function filDeLaReponse(origine: { messageId?: string; references: string[] }): Fil {
  if (!origine.messageId) return { references: origine.references };
  return { enReponseA: origine.messageId, references: [...origine.references.filter((r) => r !== origine.messageId), origine.messageId] };
}

// « Re: » devant un sujet qui ne l'a pas déjà.
export function sujetDeReponse(sujet: string): string {
  return /^\s*re\s*:/i.test(sujet) ? sujet : `Re: ${sujet}`;
}

// « Fwd: » devant un sujet qui n'est pas déjà un transfert.
export function sujetDeTransfert(sujet: string): string {
  return /^\s*(fwd?|tr)\s*:/i.test(sujet) ? sujet : `Fwd: ${sujet}`;
}

// Ce que l'e-mail d'origine dit de lui, pour y répondre ou le transférer, les adresses en « adresse » ou « Nom <adresse> ».
export type Origine = {
  messageId?: string;
  references: string[];
  date: Date | null;
  de: string[];
  a: string[];
  copie: string[];
  repondre_a: string[];
  sujet: string;
  texte: string;
};

function dateLisible(date: Date | null): string {
  return date ? new Intl.DateTimeFormat('fr-CH', { dateStyle: 'full', timeStyle: 'short', timeZone: 'Europe/Zurich' }).format(date) : 'une date inconnue';
}

// Les destinataires d'une réponse : celui à qui l'e-mail demande de répondre, sinon l'expéditeur ; à tous, aussi les
// autres destinataires, en copie. L'adresse de la boîte et les doublons s'ôtent. Une réponse à un e-mail que la boîte a
// envoyé repart à ses destinataires.
export function destinatairesDeLaReponse(origine: Origine, boite: string, aTous: boolean): { a: string[]; copie: string[] } {
  const lues = (liste: string[]) => liste.map(lireUneAdresseLue).filter((x): x is Adresse => x !== null);
  const vues = new Set([boite.toLowerCase()]);
  const uniques = (liste: Adresse[]) => liste.filter((x) => !vues.has(x.adresse) && vues.add(x.adresse));
  const premier = lues(origine.repondre_a.length ? origine.repondre_a : origine.de);
  const a = uniques(premier.some((x) => x.adresse === boite.toLowerCase()) ? lues(origine.a) : premier);
  const copie = aTous ? uniques(lues([...origine.a, ...origine.copie])) : [];
  return { a: a.map(ecrire), copie: copie.map(ecrire) };
}

// Une adresse lue dans un e-mail reçu, ou null quand elle ne se lit pas : on n'y répond pas.
function lireUneAdresseLue(texte: string): Adresse | null {
  try {
    return lireUneAdresse(texte);
  } catch {
    return null;
  }
}

function echapper(texte: string): string {
  return texte.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function blocHtml(texte: string): string {
  return echapper(texte.trimEnd()).replace(/\n/g, '<br>');
}

// Le texte d'une réponse, suivi du message cité ; son HTML, s'il en a un, avec la citation en bloc.
export function texteDeLaReponse(origine: Origine, texte: string, html?: string): { texte: string; html?: string } {
  const entete = `Le ${dateLisible(origine.date)}, ${origine.de.join(', ') || 'quelqu’un'} a écrit :`;
  const cite = origine.texte.trimEnd().split('\n').map((ligne) => (ligne ? `> ${ligne}` : '>')).join('\n');
  return {
    texte: `${texte.trimEnd()}\n\n${entete}\n${cite}\n`,
    ...(html ? { html: `${html}<br><p>${echapper(entete)}</p><blockquote style="margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex">${blocHtml(origine.texte)}</blockquote>` } : {}),
  };
}

// Le texte d'un transfert, suivi des en-têtes et du texte de l'e-mail d'origine.
export function texteDuTransfert(origine: Origine, texte: string, html?: string): { texte: string; html?: string } {
  const entetes = [
    '---------- Message transféré ----------',
    `De : ${origine.de.join(', ')}`,
    `Date : ${dateLisible(origine.date)}`,
    `Sujet : ${origine.sujet}`,
    `À : ${origine.a.join(', ')}`,
    ...(origine.copie.length ? [`Cc : ${origine.copie.join(', ')}`] : []),
  ];
  return {
    texte: `${texte.trimEnd()}\n\n${entetes.join('\n')}\n\n${origine.texte.trimEnd()}\n`,
    ...(html ? { html: `${html}<br><p>${entetes.map(echapper).join('<br>')}</p>${blocHtml(origine.texte)}` } : {}),
  };
}
