// La structure d'un e-mail, lue sans réseau : ses pièces jointes et son texte d'après sa structure (BODYSTRUCTURE), ses
// adresses, ses marques, et les mots d'une recherche.
import type { MessageAddressObject, MessageStructureObject } from 'imapflow';

// Toutes les feuilles de l'arbre de l'e-mail.
export function feuilles(noeud: MessageStructureObject): MessageStructureObject[] {
  return noeud.childNodes?.length ? noeud.childNodes.flatMap(feuilles) : [noeud];
}

export function nomDeLaPiece(noeud: MessageStructureObject): string {
  return noeud.dispositionParameters?.filename ?? noeud.parameters?.name ?? (noeud.type === 'message/rfc822' ? 'message.eml' : '');
}

function estUnePiece(noeud: MessageStructureObject): boolean {
  return (
    noeud.disposition?.toLowerCase() === 'attachment' ||
    (!noeud.type.startsWith('text/') && !noeud.type.startsWith('multipart/') && Boolean(nomDeLaPiece(noeud)))
  );
}

export function pieces(racine: MessageStructureObject): MessageStructureObject[] {
  return feuilles(racine).filter(estUnePiece);
}

// Une image que le texte cite par son Content-ID, comme un logo de signature, que l'expéditeur n'a pas jointe.
export function estDansLeTexte(piece: MessageStructureObject): boolean {
  return Boolean(piece.id) && piece.disposition?.toLowerCase() !== 'attachment';
}

// La taille d'une pièce une fois décodée : en base64, les trois quarts de ce qui transite, à peu près.
export function tailleEstimee(piece: MessageStructureObject): number {
  const taille = piece.size ?? 0;
  return Math.round(piece.encoding?.toLowerCase() === 'base64' ? (taille * 57) / 78 : taille);
}

// La première partie de ce type qui n'est pas une pièce jointe.
export function partieDeType(racine: MessageStructureObject, type: string): MessageStructureObject | undefined {
  return feuilles(racine).find((noeud) => noeud.type === type && !estUnePiece(noeud));
}

// Le texte de l'e-mail : le premier texte brut qui n'est pas une pièce jointe, sinon le premier HTML.
export function partieDuTexte(racine: MessageStructureObject): MessageStructureObject | undefined {
  return partieDeType(racine, 'text/plain') ?? partieDeType(racine, 'text/html');
}

// Les adresses d'une enveloppe, chacune en « adresse » ou « Nom <adresse> ».
export function adresses(liste: MessageAddressObject[] | undefined): string[] {
  return (liste ?? []).map((a) => (a.name ? `${a.name} <${a.address ?? ''}>` : (a.address ?? ''))).filter(Boolean);
}

// Les marques d'un e-mail : lu (\Seen), important (\Flagged), et ses mots-clés, les marques qui ne sont pas celles du
// serveur, qui font les étiquettes.
export function marques(flags: Set<string> | undefined) {
  const toutes = [...(flags ?? [])];
  return { lu: toutes.includes('\\Seen'), important: toutes.includes('\\Flagged'), mots_cles: toutes.filter((f) => !f.startsWith('\\')).sort() };
}

// Les mots d'un texte cherché qui ont trois lettres ou plus : certains serveurs écartent une suite de mots qui en
// contient un plus court. Un texte fait de mots tous courts se cherche tel quel.
export function motsCherches(texte: string): string[] {
  const mots = texte.split(/[\s.,;:!?'’"«»()[\]{}<>/\\|]+/u).filter((mot) => [...mot].length >= 3);
  return mots.length ? mots : [texte];
}

// Les identifiants d'un en-tête References, lus dans les en-têtes bruts.
export function identifiants(entetes: Buffer | undefined): string[] {
  const texte = (entetes?.toString('utf8') ?? '').replace(/\r?\n[ \t]+/g, ' ');
  const ligne = /^references:(.*)$/im.exec(texte)?.[1] ?? '';
  return ligne.match(/<[^<>\s]+>/g) ?? [];
}
