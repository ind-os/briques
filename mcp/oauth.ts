// OAuth, pour un client public : son enregistrement ou le document qui le présente, la demande d'autorisation qu'un
// sujet accorde, le code avec PKCE, les jetons d'accès et de renouvellement, et les connexions qu'ils portent.
import { createHash } from 'node:crypto';
import { empreinte, nouveauJeton, type Requetes } from './base.ts';
import { ErreurDeMcp, RefusDeJeton } from './erreur.ts';

// Un code d'autorisation vaut cinq minutes ; un jeton d'accès, une heure ; un jeton de renouvellement, trente jours.
const SECONDES_CODE = 300;
export const SECONDES_ACCES = 3600;
const SECONDES_RENOUVELLEMENT = 30 * 24 * 3600;

const estUuid = (texte: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(texte);

// Une demande d'autorisation, telle que le client la met dans l'adresse de la page : ses six paramètres.
export type Demande = {
  client_id?: string;
  redirect_uri?: string;
  response_type?: string;
  code_challenge?: string;
  code_challenge_method?: string;
  state?: string;
};

// Une demande vérifiée : le client, son nom, l'adresse de retour, le défi PKCE et le state.
export type DemandeVerifiee = { client: string; nom: string; redirection: string; defi: string; etat: string | null };

export type Jetons = { acces: string; renouvellement: string };

const LOCAUX = ['localhost', '127.0.0.1', '[::1]'];

// Une adresse en https, ou en http sur l'ordinateur lui-même, sans fragment.
function adresseLue(adresse: unknown) {
  const lue = typeof adresse === 'string' && adresse.length <= 2000 ? URL.parse(adresse) : null;
  return lue && !lue.hash && (lue.protocol === 'https:' || (lue.protocol === 'http:' && LOCAUX.includes(lue.hostname))) ? lue : null;
}
export const adresseValable = (adresse: unknown) => !!adresseLue(adresse);

// Le document qu'une adresse rend en JSON, ou null : sans suivre de redirection, en cinq secondes et 64 Ko au plus.
export type Lire = (adresse: string) => Promise<unknown>;
export async function lireEnJson(adresse: string): Promise<unknown> {
  try {
    const reponse = await fetch(adresse, { redirect: 'error', signal: AbortSignal.timeout(5000), headers: { accept: 'application/json' } });
    if (!reponse.ok || !reponse.body) return null;
    const morceaux: Uint8Array[] = [];
    let taille = 0;
    for await (const morceau of reponse.body) {
      taille += morceau.length;
      if (taille > 64 * 1024) return null;
      morceaux.push(morceau);
    }
    return JSON.parse(Buffer.concat(morceaux).toString('utf8'));
  } catch {
    return null;
  }
}

// Les adresses de retour d'un client : une à dix, chacune en https, ou en http sur l'ordinateur lui-même.
function refusDesRedirections(redirections: unknown): string | null {
  if (!Array.isArray(redirections) || !redirections.length || redirections.length > 10) return 'redirect_uris est une liste de une à dix adresses.';
  if (!redirections.every(adresseValable)) return "Une adresse de retour s'écrit en https, ou en http sur l'ordinateur lui-même, sans fragment.";
  return null;
}

// Le nom qu'un client se donne, ou « Logiciel sans nom ».
export const nomDeClient = (nom: unknown) => (typeof nom === 'string' && nom.trim() ? nom.trim().slice(0, 200) : 'Logiciel sans nom');

// L'enregistrement d'un client public, sans secret (RFC 7591). Refuse une adresse de retour mal formée ; rend son
// identifiant.
export async function creerClient(base: Requetes, nom: string, redirections: unknown): Promise<string> {
  const refus = refusDesRedirections(redirections);
  if (refus) throw new ErreurDeMcp(refus);
  return (await base.query('insert into mcp_client (nom, redirections) values ($1, $2) returning id', [nom, redirections])).rows[0].id;
}

// Un client connu : son identifiant dans la base, son nom et ses adresses de retour.
export type ClientConnu = { id: string; nom: string; redirections: string[] };

// Le client qui se présente sous cet identifiant, ou null. L'identifiant est celui que l'enregistrement a rendu, ou
// l'adresse https du document du client (Client ID Metadata Document) : la brique lit ce document, qui se nomme par
// cette même adresse, en garde le nom et les adresses de retour, et le relit après un jour. Un document qui ne se lit
// pas laisse valoir ce que la brique en a gardé.
export async function clientDe(base: Requetes, identifiant: string, lire: Lire): Promise<ClientConnu | null> {
  if (estUuid(identifiant)) return (await base.query('select id, nom, redirections from mcp_client where id = $1 and adresse is null', [identifiant])).rows[0] ?? null;
  const adresse = adresseLue(identifiant);
  if (!adresse || adresse.protocol !== 'https:' || adresse.pathname === '/' || adresse.username || adresse.password) return null;
  const garde = (await base.query(`select id, nom, redirections, lu_le > now() - interval '1 day' as frais from mcp_client where adresse = $1`, [identifiant])).rows[0];
  if (garde?.frais) return garde;
  const document = (await lire(identifiant).catch(() => null)) as Record<string, unknown> | null;
  if (document?.client_id !== identifiant || refusDesRedirections(document.redirect_uris)) return garde ?? null;
  const r = await base.query(
    `insert into mcp_client (adresse, nom, redirections, lu_le) values ($1, $2, $3, now())
     on conflict (adresse) do update set nom = excluded.nom, redirections = excluded.redirections, lu_le = now()
     returning id, nom, redirections`,
    [identifiant, nomDeClient(document.client_name), document.redirect_uris],
  );
  return r.rows[0];
}

// Vrai si l'adresse de retour demandée est celle que le client a déclarée. Sur l'ordinateur lui-même, le port ne compte
// pas : le logiciel en ouvre un au hasard (RFC 8252).
function memeRetour(declaree: string, demandee: string) {
  if (declaree === demandee) return true;
  const a = adresseLue(declaree);
  const b = adresseLue(demandee);
  if (!a || !b || a.protocol !== 'http:' || b.protocol !== 'http:') return false;
  a.port = '';
  b.port = '';
  return a.href === b.href;
}

// Vérifie une demande d'autorisation : un client connu, une de ses adresses de retour, le code et PKCE S256. Refuse en
// disant ce qui manque.
export async function verifierDemande(base: Requetes, d: Demande, lire: Lire): Promise<DemandeVerifiee> {
  const client = await clientDe(base, d.client_id ?? '', lire);
  if (!client) throw new ErreurDeMcp('Client inconnu : le logiciel doit se réenregistrer.');
  const redirection = d.redirect_uri ?? '';
  if (!client.redirections.some((declaree) => memeRetour(declaree, redirection))) throw new ErreurDeMcp('Adresse de retour inconnue pour ce client.');
  if (d.response_type !== 'code') throw new ErreurDeMcp('response_type vaut code.');
  if (!d.code_challenge || d.code_challenge_method !== 'S256') throw new ErreurDeMcp('PKCE est exigé : code_challenge et code_challenge_method=S256.');
  return { client: client.id, nom: client.nom, redirection, defi: d.code_challenge, etat: d.state ?? null };
}

// L'adresse de retour au client, avec ces paramètres et le state de la demande.
export function retour(demande: DemandeVerifiee, parametres: Record<string, string>) {
  const adresse = new URL(demande.redirection);
  for (const [cle, valeur] of Object.entries(parametres)) adresse.searchParams.set(cle, valeur);
  if (demande.etat !== null) adresse.searchParams.set('state', demande.etat);
  return adresse.href;
}

// Un code d'autorisation à usage unique pour le sujet, lié au client, à l'adresse de retour et au défi PKCE.
export async function creerCode(base: Requetes, demande: DemandeVerifiee, sujet: string): Promise<string> {
  const code = nouveauJeton();
  await base.query('delete from mcp_code where expire_le < now()');
  await base.query(
    `insert into mcp_code (empreinte, client, sujet, redirection, defi, expire_le)
     values ($1, $2, $3, $4, $5, now() + make_interval(secs => $6))`,
    [empreinte(code), demande.client, sujet, demande.redirection, demande.defi, SECONDES_CODE],
  );
  return code;
}

// Émet un jeton d'accès pour la connexion ; retire ses jetons échus.
export async function emettreLAcces(base: Requetes, connexion: string): Promise<string> {
  const acces = nouveauJeton();
  await base.query('delete from mcp_jeton where connexion = $1 and expire_le < now()', [connexion]);
  await base.query(`insert into mcp_jeton (empreinte, connexion, sorte, expire_le) values ($1, $2, 'acces', now() + make_interval(secs => $3))`, [
    empreinte(acces),
    connexion,
    SECONDES_ACCES,
  ]);
  return acces;
}

// Émet un jeton d'accès et un jeton de renouvellement pour la connexion.
async function emettre(base: Requetes, connexion: string): Promise<Jetons> {
  const acces = await emettreLAcces(base, connexion);
  const renouvellement = nouveauJeton();
  await base.query(`insert into mcp_jeton (empreinte, connexion, sorte, expire_le) values ($1, $2, 'renouvellement', now() + make_interval(secs => $3))`, [
    empreinte(renouvellement),
    connexion,
    SECONDES_RENOUVELLEMENT,
  ]);
  return { acces, renouvellement };
}

// Échange un code contre les jetons d'une nouvelle connexion, après la preuve PKCE (S256). Le code sert une fois.
export async function echangerCode(base: Requetes, e: { code: string; verificateur: string; client: string; redirection: string }): Promise<Jetons> {
  const c = (
    await base.query('delete from mcp_code where empreinte = $1 and expire_le > now() returning client::text, sujet, redirection, defi', [empreinte(e.code)])
  ).rows[0];
  if (!c || c.client !== e.client || c.redirection !== e.redirection) throw new RefusDeJeton('Code inconnu, échu, déjà échangé ou émis pour un autre client.');
  if (createHash('sha256').update(e.verificateur).digest('base64url') !== c.defi) throw new RefusDeJeton('code_verifier ne correspond pas au défi.');
  const connexion = (await base.query('insert into mcp_connexion (client, sujet) values ($1, $2) returning id', [e.client, c.sujet])).rows[0].id;
  return emettre(base, connexion);
}

// Échange un jeton de renouvellement contre des jetons neufs de la même connexion : il sert une fois.
export async function renouveler(base: Requetes, jeton: string, client: string): Promise<Jetons> {
  const r = await base.query(
    `delete from mcp_jeton j using mcp_connexion x
     where j.empreinte = $1 and j.sorte = 'renouvellement' and j.expire_le > now() and x.id = j.connexion and x.client::text = $2
     returning j.connexion`,
    [empreinte(jeton), client],
  );
  if (!r.rowCount) throw new RefusDeJeton('Jeton de renouvellement inconnu, échu ou émis pour un autre client.');
  return emettre(base, r.rows[0].connexion);
}

// Le sujet d'un jeton d'accès valable et sa connexion, ou null.
export async function sujetDuJeton(base: Requetes, jeton: string): Promise<{ sujet: string; connexion: string } | null> {
  const r = await base.query(
    `select x.sujet, x.id as connexion from mcp_jeton j join mcp_connexion x on x.id = j.connexion
      where j.empreinte = $1 and j.sorte = 'acces' and j.expire_le > now()`,
    [empreinte(jeton)],
  );
  return r.rows[0] ?? null;
}

// Une connexion d'un sujet : le nom du client qui agit en son nom, l'émetteur de confiance qui l'a ouverte, et ses
// instants.
export type Connexion = { id: string; client: string; emetteur: string | null; cree_le: Date; utilisee_le: Date | null };

// Les connexions d'un sujet, la plus récente d'abord.
export async function connexionsDe(base: Requetes, sujet: string): Promise<Connexion[]> {
  const r = await base.query(
    `select x.id, c.nom as client, x.emetteur, x.cree_le, x.utilisee_le
       from mcp_connexion x join mcp_client c on c.id = x.client
      where x.sujet = $1 order by x.cree_le desc, x.id`,
    [sujet],
  );
  return r.rows;
}

// Retire une connexion du sujet, et ses jetons avec elle.
export async function retirerConnexion(base: Requetes, sujet: string, id: string): Promise<void> {
  const r = await base.query('delete from mcp_connexion where id::text = $1 and sujet = $2', [id, sujet]);
  if (!r.rowCount) throw new ErreurDeMcp('Connexion inconnue.');
}
