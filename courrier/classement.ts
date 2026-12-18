// Classer dans une boîte : marquer des e-mails, les déplacer, les mettre à la corbeille, et créer, renommer ou supprimer
// un dossier. Aucun e-mail ne s'y efface : la corbeille garde ce qu'on y met, et un dossier ne se supprime que vide. Un
// dossier que la boîte tient à son rôle, la réception ou la corbeille par exemple, ne se renomme ni ne se supprime.
import type { ImapFlow, ListResponse } from 'imapflow';
import { type Acces, avecLaBoite, exigerLeDossierDuRole, exigerLesUids, ouvrable, ouvrirLeDossier, role } from './connexion.ts';
import { ErreurDeCourrier } from './erreur.ts';
import { type Dossier, dossiersDuClient } from './lecture.ts';
import { marques as lesMarques } from './message.ts';

export type Marques = { lu?: boolean; important?: boolean; ajouter?: string[]; retirer?: string[] };

// Pose ou ôte lu (\Seen), important (\Flagged) et des mots-clés ; rend les marques que le serveur garde ensuite. Un
// dossier qui ne garde pas de mots-clés nouveaux (PERMANENTFLAGS sans \*) refuse d'en poser.
export function marquer(acces: Acces, dossier: string, uids: number[], { lu, important, ajouter = [], retirer = [] }: Marques) {
  if (lu === undefined && important === undefined && !ajouter.length && !retirer.length) {
    throw new ErreurDeCourrier('Rien à marquer : dire lu, important, ou les mots-clés à ajouter ou à retirer.');
  }
  return avecLaBoite(acces, async (client) => {
    const verrou = await ouvrirLeDossier(client, dossier, { ecriture: true });
    try {
      await exigerLesUids(client, dossier, uids);
      const permis = client.mailbox ? client.mailbox.permanentFlags : undefined;
      if (permis && !permis.has('\\*') && ajouter.some((mot) => !permis.has(mot))) {
        throw new ErreurDeCourrier("Cette boîte ne garde pas d'étiquettes : ranger l'e-mail dans un dossier.");
      }
      const plage = uids.join(',');
      const poser = [...(lu === true ? ['\\Seen'] : []), ...(important === true ? ['\\Flagged'] : []), ...ajouter];
      const oter = [...(lu === false ? ['\\Seen'] : []), ...(important === false ? ['\\Flagged'] : []), ...retirer];
      if (poser.length) await client.messageFlagsAdd(plage, poser, { uid: true });
      if (oter.length) await client.messageFlagsRemove(plage, oter, { uid: true });
      const lues = [];
      for await (const m of client.fetch(plage, { uid: true, flags: true }, { uid: true })) lues.push({ uid: m.uid, ...lesMarques(m.flags) });
      return { marques: lues.sort((a, b) => a.uid - b.uid) };
    } finally {
      verrou.release();
    }
  });
}

async function trouverLeDossier(client: ImapFlow, chemin: string): Promise<{ dossier: ListResponse; tous: ListResponse[] }> {
  const tous = await client.list();
  const dossier = tous.find((d) => d.path === chemin && ouvrable(d));
  if (!dossier) throw new ErreurDeCourrier(`Le dossier ${chemin} n'existe pas.`);
  return { dossier, tous };
}

async function deplacerDans(client: ImapFlow, dossier: string, uids: number[], vers: string) {
  if (vers === dossier) throw new ErreurDeCourrier(`Ces e-mails sont déjà dans ${vers}.`);
  await trouverLeDossier(client, vers);
  const verrou = await ouvrirLeDossier(client, dossier, { ecriture: true });
  try {
    await exigerLesUids(client, dossier, uids);
    const fait = await client.messageMove(uids.join(','), vers, { uid: true });
    if (!fait) throw new ErreurDeCourrier(`Le serveur refuse de déplacer ces e-mails vers ${vers}.`);
    return { vers, deplaces: uids.map((uid) => ({ uid, nouvel_uid: fait.uidMap?.get(uid) ?? null })) };
  } finally {
    verrou.release();
  }
}

// Déplace des e-mails d'un dossier à un autre ; rend leur nouvel uid quand le serveur le dit.
export function deplacer(acces: Acces, dossier: string, uids: number[], vers: string) {
  return avecLaBoite(acces, (client) => deplacerDans(client, dossier, uids, vers));
}

// Met des e-mails dans la corbeille de la boîte, d'où ils se reprennent.
export function mettreALaCorbeille(acces: Acces, dossier: string, uids: number[]) {
  return avecLaBoite(acces, async (client) => {
    const corbeille = await exigerLeDossierDuRole(client, '\\Trash', "rien n'y est mis.");
    if (dossier === corbeille) throw new ErreurDeCourrier("Ces e-mails sont déjà dans la corbeille : aucun e-mail ne s'efface d'ici.");
    return deplacerDans(client, dossier, uids, corbeille);
  });
}

async function leDossier(client: ImapFlow, chemin: string): Promise<Dossier> {
  return (await dossiersDuClient(client)).find((d) => d.chemin === chemin)!;
}

// Crée un dossier ; un sous-dossier s'écrit avec le séparateur des chemins de la boîte. Rend le dossier.
export function creerUnDossier(acces: Acces, chemin: string): Promise<Dossier> {
  return avecLaBoite(acces, async (client) => {
    if ((await client.list()).some((d) => d.path === chemin && !d.flags.has('\\NonExistent'))) throw new ErreurDeCourrier(`Le dossier ${chemin} existe déjà.`);
    const cree = await client.mailboxCreate(chemin);
    return leDossier(client, cree.path);
  });
}

function exigerUnDossierLibre(dossier: ListResponse, geste: string) {
  if (role(dossier) !== null) throw new ErreurDeCourrier(`${dossier.path} est un dossier de la boîte elle-même (réception, brouillons, envoyés, corbeille…) : il ne se ${geste} pas.`);
}

// Renomme ou déplace un dossier, avec ce qu'il contient. Rend le dossier.
export function renommerUnDossier(acces: Acces, chemin: string, nouveau: string): Promise<Dossier> {
  return avecLaBoite(acces, async (client) => {
    const { dossier, tous } = await trouverLeDossier(client, chemin);
    exigerUnDossierLibre(dossier, 'renomme');
    if (tous.some((d) => d.path === nouveau)) throw new ErreurDeCourrier(`Le dossier ${nouveau} existe déjà.`);
    const fait = await client.mailboxRename(chemin, nouveau);
    return leDossier(client, fait.newPath);
  });
}

// Supprime un dossier vide, sans sous-dossier.
export function supprimerUnDossier(acces: Acces, chemin: string): Promise<void> {
  return avecLaBoite(acces, async (client) => {
    const { dossier, tous } = await trouverLeDossier(client, chemin);
    exigerUnDossierLibre(dossier, 'supprime');
    if (tous.some((d) => dossier.delimiter && d.path.startsWith(`${chemin}${dossier.delimiter}`))) {
      throw new ErreurDeCourrier(`Le dossier ${chemin} a des sous-dossiers : les supprimer ou les déplacer avant.`);
    }
    const etat = await client.status(chemin, { messages: true });
    const nombre = etat ? (etat.messages ?? 0) : 0;
    if (nombre) throw new ErreurDeCourrier(`Le dossier ${chemin} n'est pas vide (${nombre} e-mail${nombre > 1 ? 's' : ''}) : déplacer ses e-mails, ou les mettre à la corbeille, avant.`);
    await client.mailboxDelete(chemin);
  });
}
