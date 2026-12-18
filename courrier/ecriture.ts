// Écrire depuis une boîte : déposer, relire, remplacer et ôter un brouillon dans le dossier Brouillons ; envoyer par le
// serveur d'envoi (SMTP), puis ranger la copie, lue, dans le dossier Envoyés ; préparer une réponse ou un transfert.
// Une réponse garde le fil de la conversation (In-Reply-To, References) ; envoyée, l'e-mail auquel elle répond est
// marqué répondu. Rien de l'e-mail ne choisit à qui il part : seule l'enveloppe le dit, et la copie cachée n'en sort
// pas. Sans dossier Envoyés, rien ne part : aucun e-mail ne part sans trace dans la boîte.
import type { ImapFlow, MessageAddressObject } from 'imapflow';
import { type Acces, avecLaBoite, dossiersDeRecherche, echec, exigerLeDossierDuRole, ouvrirLeDossier, ouvrirLeSmtp, unEmail } from './connexion.ts';
import { ErreurDeCourrier } from './erreur.ts';
import { octetsDe, texteDe } from './lecture.ts';
import { adresses, estDansLeTexte, identifiants, nomDeLaPiece, partieDeType, partieDuTexte, pieces } from './message.ts';
import {
  composer, destinatairesDeLaReponse, type EmailAEcrire, type Expediteur, type Fil, filDeLaReponse, lireUneAdresse, type Message, type Origine,
  type Piece, sansCopieCachee, sujetDeReponse, sujetDeTransfert, texteDeLaReponse, texteDuTransfert,
} from './redaction.ts';

// La place d'un e-mail dans la boîte : son dossier et son uid, que le serveur ne dit pas toujours.
export type Place = { dossier: string; uid: number | null };

// Ce qu'un envoi rend : à qui l'e-mail est parti, son sujet, et la place de sa copie dans les envoyés.
export type Envoi = { a: string[]; sujet: string; copie: Place };

// Les pièces jointes d'un e-mail du dossier ouvert, avec leurs octets ; sans les images que son texte cite, comme un
// logo de signature.
async function piecesDe(client: ImapFlow, uid: number, structure: Parameters<typeof pieces>[0]): Promise<Piece[]> {
  const liste: Piece[] = [];
  for (const p of pieces(structure).filter((p) => !estDansLeTexte(p))) {
    liste.push({ nom: nomDeLaPiece(p) || 'piece', type: p.type, octets: await octetsDe(client, uid, p.part ?? '1') });
  }
  return liste;
}

// L'e-mail auquel on répond ou qu'on transfère : ses en-têtes, son texte, et, pour un transfert, ses pièces jointes.
async function lireLOrigine(client: ImapFlow, dossier: string, uid: number, { avecLesPieces = false } = {}): Promise<Origine & { pieces: Piece[] }> {
  const verrou = await ouvrirLeDossier(client, dossier);
  try {
    const m = await unEmail(client, dossier, uid, { envelope: true, bodyStructure: true, headers: ['references'] });
    const partie = m.bodyStructure && partieDuTexte(m.bodyStructure);
    const e = m.envelope;
    return {
      messageId: e?.messageId,
      references: identifiants(m.headers),
      date: e?.date ? new Date(e.date) : null,
      de: adresses(e?.from),
      a: adresses(e?.to),
      copie: adresses(e?.cc),
      repondre_a: adresses(e?.replyTo),
      sujet: e?.subject ?? '',
      texte: partie ? await texteDe(client, uid, partie) : '',
      pieces: avecLesPieces && m.bodyStructure ? await piecesDe(client, uid, m.bodyStructure) : [],
    };
  } finally {
    verrou.release();
  }
}

// Le fil d'un e-mail qui répond à celui-ci.
async function filDe(client: ImapFlow, { dossier, uid }: { dossier: string; uid: number }): Promise<Fil> {
  const verrou = await ouvrirLeDossier(client, dossier);
  try {
    const m = await unEmail(client, dossier, uid, { envelope: true, headers: ['references'] });
    return filDeLaReponse({ messageId: m.envelope?.messageId, references: identifiants(m.headers) });
  } finally {
    verrou.release();
  }
}

// Pose l'e-mail dans un dossier, avec ces marques ; rend sa place : l'uid que rend le serveur (UIDPLUS), sinon celui que
// porte son Message-ID.
async function poser(client: ImapFlow, dossier: string, message: Message, marques: string[]): Promise<Place> {
  const pose = await client.append(dossier, message.brut, marques);
  if (pose && pose.uid) return { dossier, uid: pose.uid };
  if (!message.messageId) return { dossier, uid: null };
  const verrou = await ouvrirLeDossier(client, dossier);
  try {
    const trouves = await client.search({ header: { 'message-id': message.messageId } }, { uid: true });
    return { dossier, uid: (trouves || []).at(-1) ?? null };
  } finally {
    verrou.release();
  }
}

// Ôte un e-mail de son dossier : le brouillon remplacé ou envoyé.
async function oter(client: ImapFlow, { dossier, uid }: { dossier: string; uid: number }) {
  const verrou = await ouvrirLeDossier(client, dossier, { ecriture: true });
  try {
    await client.messageDelete(String(uid), { uid: true });
  } finally {
    verrou.release();
  }
}

// Compose l'e-mail ; une réponse lit l'e-mail auquel elle répond, pour en garder le fil.
async function composerDans(client: ImapFlow, email: EmailAEcrire, fil?: Fil): Promise<Message> {
  return composer(email, email.en_reponse_a ? await filDe(client, email.en_reponse_a) : (fil ?? { references: [] }));
}

// Dépose l'e-mail dans le dossier Brouillons, lu ; rien ne part.
export function deposerUnBrouillon(acces: Acces, email: EmailAEcrire): Promise<Place> {
  return avecLaBoite(acces, async (client) => {
    const dossier = await exigerLeDossierDuRole(client, '\\Drafts', "rien n'est déposé.");
    return poser(client, dossier, await composerDans(client, email), ['\\Draft', '\\Seen']);
  });
}

const enTexte = (liste: MessageAddressObject[] | undefined) => adresses(liste);
const adressesDe = (liste: MessageAddressObject[] | undefined) => (liste ?? []).map((a) => a.address).filter((a): a is string => Boolean(a));

// Un brouillon du dossier Brouillons, tel qu'il est : l'e-mail, son fil, son message entier.
async function unBrouillon(client: ImapFlow, uid: number) {
  const dossier = await exigerLeDossierDuRole(client, '\\Drafts', "aucun brouillon ne s'y trouve.");
  const verrou = await ouvrirLeDossier(client, dossier);
  try {
    const m = await unEmail(client, dossier, uid, { envelope: true, bodyStructure: true, source: true, headers: ['references'] });
    const e = m.envelope;
    const structure = m.bodyStructure;
    const texte = structure && partieDeType(structure, 'text/plain');
    const html = structure && partieDeType(structure, 'text/html');
    const de = e?.from?.[0];
    const email: EmailAEcrire = {
      de: { adresse: de?.address ?? '', ...(de?.name ? { nom: de.name } : {}) },
      a: enTexte(e?.to),
      copie: enTexte(e?.cc),
      copie_cachee: enTexte(e?.bcc),
      sujet: e?.subject ?? '',
      texte: texte ? (await octetsDe(client, uid, texte.part ?? '1')).toString('utf8') : '',
      ...(html ? { html: (await octetsDe(client, uid, html.part ?? '1')).toString('utf8') } : {}),
      pieces: structure ? await piecesDe(client, uid, structure) : [],
    };
    const fil: Fil = { enReponseA: e?.inReplyTo || undefined, references: identifiants(m.headers) };
    const message: Message = {
      brut: m.source ?? Buffer.alloc(0),
      messageId: e?.messageId ?? '',
      destinataires: [...new Set([...adressesDe(e?.to), ...adressesDe(e?.cc), ...adressesDe(e?.bcc)].map((a) => a.toLowerCase()))],
      enReponseA: fil.enReponseA,
    };
    return { dossier, uid, email, fil, message };
  } finally {
    verrou.release();
  }
}

// Un brouillon tel qu'il partira : l'e-mail, ses pièces comprises, et sa place.
export function lireUnBrouillon(acces: Acces, uid: number): Promise<{ dossier: string; uid: number; email: EmailAEcrire }> {
  return avecLaBoite(acces, async (client) => {
    const { dossier, email } = await unBrouillon(client, uid);
    return { dossier, uid, email };
  });
}

// Remplace un brouillon par l'e-mail donné en entier : le nouveau se dépose, sous un nouvel uid, et l'ancien s'ôte. Il
// garde le fil de l'ancien, sauf quand l'e-mail dit à quoi il répond.
export function remplacerUnBrouillon(acces: Acces, uid: number, email: EmailAEcrire): Promise<Place> {
  return avecLaBoite(acces, async (client) => {
    const ancien = await unBrouillon(client, uid);
    const place = await poser(client, ancien.dossier, await composerDans(client, email, ancien.fil), ['\\Draft', '\\Seen']);
    await oter(client, ancien);
    return place;
  });
}

// Remet le message au serveur d'envoi, de l'adresse `de` à chaque adresse de `a`. Un refus se dit en une phrase, avec
// son code ; ce que le serveur en dit reste en `cause`.
async function parLeSmtp(acces: Acces, enveloppe: { de: string; a: string[] }, brut: Buffer) {
  const transport = ouvrirLeSmtp(acces);
  try {
    await transport.sendMail({ envelope: { from: enveloppe.de, to: enveloppe.a }, raw: brut });
  } catch (erreur) {
    const { code, responseCode, rejected } = (erreur ?? {}) as { code?: string; responseCode?: number; rejected?: string[] };
    if (rejected?.length) throw new ErreurDeCourrier(`Le serveur d'envoi refuse ${rejected.join(', ')} : rien n'est parti.`, { cause: erreur });
    if (responseCode && code !== 'EAUTH') throw new ErreurDeCourrier(`Le serveur d'envoi refuse l'e-mail (code ${responseCode}) : rien n'est parti.`, { cause: erreur });
    throw new ErreurDeCourrier(`Le serveur d'envoi ${echec(erreur)} : rien n'est parti.`, { cause: erreur });
  } finally {
    transport.close();
  }
}

// Marque répondu l'e-mail qui porte ce Message-ID, dans chaque dossier de la boîte où il est.
async function marquerReponduParSonId(client: ImapFlow, messageId: string) {
  for (const dossier of await dossiersDeRecherche(client)) {
    const verrou = await ouvrirLeDossier(client, dossier, { ecriture: true });
    try {
      const uids = await client.search({ header: { 'message-id': messageId } }, { uid: true });
      if (uids && uids.length) await client.messageFlagsAdd(uids, ['\\Answered'], { uid: true });
    } finally {
      verrou.release();
    }
  }
}

async function marquerRepondu(client: ImapFlow, { dossier, uid }: { dossier: string; uid: number }) {
  const verrou = await ouvrirLeDossier(client, dossier, { ecriture: true });
  try {
    await client.messageFlagsAdd(String(uid), ['\\Answered'], { uid: true });
  } finally {
    verrou.release();
  }
}

// Envoie le message de l'adresse de la boîte, sans sa copie cachée, puis fait `ensuite` : ranger la copie, ôter le
// brouillon, marquer répondu. Parti, l'e-mail ne se reprend pas : ce qui échoue ensuite le dit, pour qu'il ne reparte pas.
async function partir(client: ImapFlow, acces: Acces, de: string, message: Message, ensuite: (envoyes: string) => Promise<Place>): Promise<Place> {
  const envoyes = await exigerLeDossierDuRole(client, '\\Sent', 'rien ne part.');
  if (!message.destinataires.length) throw new ErreurDeCourrier('Aucun destinataire : rien ne part.');
  await parLeSmtp(acces, { de, a: message.destinataires }, sansCopieCachee(message.brut));
  try {
    return await ensuite(envoyes);
  } catch (erreur) {
    throw new ErreurDeCourrier("L'e-mail est parti, mais la boîte n'a pas fini de le ranger : vérifier les envoyés et les brouillons depuis la messagerie de la boîte. Ne pas le renvoyer.", { cause: erreur });
  }
}

// Envoie l'e-mail par le serveur d'envoi de la boîte, de l'adresse de l'expéditeur à ses destinataires ; range sa copie,
// lue, dans les envoyés ; marque répondu l'e-mail auquel il répond.
export function envoyer(acces: Acces, email: EmailAEcrire): Promise<Envoi> {
  return avecLaBoite(acces, async (client) => {
    const message = await composerDans(client, email);
    const copie = await partir(client, acces, lireUneAdresse(email.de.adresse).adresse, message, async (envoyes) => {
      const place = await poser(client, envoyes, message, ['\\Seen']);
      if (email.en_reponse_a) await marquerRepondu(client, email.en_reponse_a);
      return place;
    });
    return { a: message.destinataires, sujet: email.sujet, copie };
  });
}

// Envoie un brouillon tel qu'il est, de l'adresse de l'expéditeur, qui doit être celle du brouillon ; range sa copie dans
// les envoyés, l'ôte des brouillons, et marque répondu l'e-mail auquel il répond.
export function envoyerUnBrouillon(acces: Acces, uid: number, de: Expediteur): Promise<Envoi> {
  return avecLaBoite(acces, async (client) => {
    const brouillon = await unBrouillon(client, uid);
    const adresse = lireUneAdresse(de.adresse).adresse;
    if (brouillon.email.de.adresse.toLowerCase() !== adresse) {
      throw new ErreurDeCourrier(`Ce brouillon part de ${brouillon.email.de.adresse || 'une adresse inconnue'}, pas de ${adresse} : le modifier avant de l'envoyer.`);
    }
    const copie = await partir(client, acces, adresse, brouillon.message, async (envoyes) => {
      const place = await poser(client, envoyes, brouillon.message, ['\\Seen']);
      await oter(client, brouillon);
      if (brouillon.message.enReponseA) await marquerReponduParSonId(client, brouillon.message.enReponseA);
      return place;
    });
    return { a: brouillon.message.destinataires, sujet: brouillon.email.sujet, copie };
  });
}

// Met un brouillon à la corbeille, d'où il se reprend.
export function supprimerUnBrouillon(acces: Acces, uid: number): Promise<Place> {
  return avecLaBoite(acces, async (client) => {
    const brouillons = await exigerLeDossierDuRole(client, '\\Drafts', "aucun brouillon ne s'y trouve.");
    const corbeille = await exigerLeDossierDuRole(client, '\\Trash', "le brouillon y reste.");
    const verrou = await ouvrirLeDossier(client, brouillons, { ecriture: true });
    try {
      await unEmail(client, brouillons, uid, {});
      const fait = await client.messageMove(String(uid), corbeille, { uid: true });
      if (!fait) throw new ErreurDeCourrier(`Le serveur refuse de mettre ce brouillon dans ${corbeille}.`);
      return { dossier: corbeille, uid: fait.uidMap?.get(uid) ?? null };
    } finally {
      verrou.release();
    }
  });
}

// Une réponse prête à déposer ou à envoyer : à qui l'e-mail demande de répondre, sinon à l'expéditeur ; à tous, aussi
// aux autres destinataires, en copie ; sous « Re: », le texte donné puis l'e-mail cité, dans sa conversation.
export function composerUneReponse(
  acces: Acces,
  origine: { dossier: string; uid: number },
  reponse: { de: Expediteur; texte: string; html?: string; a_tous?: boolean; copie?: string[]; copie_cachee?: string[]; pieces?: Piece[] },
): Promise<EmailAEcrire> {
  return avecLaBoite(acces, async (client) => {
    const lue = await lireLOrigine(client, origine.dossier, origine.uid);
    const { a, copie } = destinatairesDeLaReponse(lue, reponse.de.adresse, reponse.a_tous === true);
    if (!a.length) throw new ErreurDeCourrier('Cet e-mail ne dit à qui répondre : écrire un nouvel e-mail, en nommant le destinataire.');
    return {
      de: reponse.de,
      a,
      copie: [...copie, ...(reponse.copie ?? [])],
      copie_cachee: reponse.copie_cachee ?? [],
      sujet: sujetDeReponse(lue.sujet),
      ...texteDeLaReponse(lue, reponse.texte, reponse.html),
      pieces: reponse.pieces ?? [],
      en_reponse_a: origine,
    };
  });
}

// Un transfert prêt à déposer ou à envoyer : sous « Fwd: », le texte donné, puis les en-têtes et le texte de l'e-mail
// d'origine, avec ses pièces jointes, suivies de celles données.
export function composerUnTransfert(
  acces: Acces,
  origine: { dossier: string; uid: number },
  transfert: { de: Expediteur; a: string[]; texte?: string; html?: string; copie?: string[]; copie_cachee?: string[]; pieces?: Piece[] },
): Promise<EmailAEcrire> {
  return avecLaBoite(acces, async (client) => {
    const lue = await lireLOrigine(client, origine.dossier, origine.uid, { avecLesPieces: true });
    return {
      de: transfert.de,
      a: transfert.a,
      copie: transfert.copie ?? [],
      copie_cachee: transfert.copie_cachee ?? [],
      sujet: sujetDeTransfert(lue.sujet),
      ...texteDuTransfert(lue, transfert.texte ?? '', transfert.html),
      pieces: [...lue.pieces, ...(transfert.pieces ?? [])],
    };
  });
}
