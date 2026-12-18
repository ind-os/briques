// La connexion sans page d'autorisation (l'extension MCP Enterprise-Managed Authorization) : un émetteur de confiance
// signe l'identité d'un membre de son organisation, le client présente cette assertion à /mcp/jeton, et la brique rend
// un jeton d'accès au sujet que l'OS donne pour son adresse e-mail. Ici : les émetteurs de confiance, et l'échange.
import { createRemoteJWKSet, decodeJwt, type JWTPayload, jwtVerify } from 'jose';
import type { Requetes } from './base.ts';
import { ErreurDeMcp, RefusDeJeton } from './erreur.ts';
import { adresseValable, type ClientConnu, emettreLAcces, type Lire } from './oauth.ts';

// Le grant_type d'une assertion, et le profil que les métadonnées annoncent.
export const ASSERTION = 'urn:ietf:params:oauth:grant-type:jwt-bearer';
export const PROFIL_D_ASSERTION = 'urn:ietf:params:oauth:grant-profile:id-jag';

// L'écart d'horloge toléré avec l'émetteur.
const SECONDES_D_ECART = 60;

// Ce que l'émetteur publie à <émetteur>/.well-known/openid-configuration : il s'y nomme lui-même, et dit où lire ses
// clés publiques. Rend l'adresse des clés, ou null quand la configuration ne se lit pas ou nomme un autre émetteur.
async function adresseDesCles(emetteur: string, lire: Lire): Promise<string | null> {
  const configuration = (await lire(`${emetteur.replace(/\/$/, '')}/.well-known/openid-configuration`).catch(() => null)) as Record<string, unknown> | null;
  return configuration?.issuer === emetteur && adresseValable(configuration.jwks_uri) ? (configuration.jwks_uri as string) : null;
}

// Les clés publiques de chaque émetteur, relues de sa configuration après une heure.
const cles = new Map<string, { lire: ReturnType<typeof createRemoteJWKSet>; jusqua: number }>();
async function clesDe(emetteur: string, lire: Lire) {
  const gardees = cles.get(emetteur);
  if (gardees && gardees.jusqua > Date.now()) return gardees.lire;
  const adresse = await adresseDesCles(emetteur, lire);
  if (!adresse) throw new RefusDeJeton(`La configuration de l'émetteur ${emetteur} ne se lit pas.`);
  const lues = createRemoteJWKSet(new URL(adresse), { timeoutDuration: 5000 });
  cles.set(emetteur, { lire: lues, jusqua: Date.now() + 3600 * 1000 });
  return lues;
}

// Une ressource, pour la comparer : l'hôte en minuscules et sans port par défaut, le chemin sans barre finale.
function ressourceComparable(adresse: unknown) {
  const lue = typeof adresse === 'string' ? URL.parse(adresse) : null;
  return lue && !lue.search && !lue.hash ? `${lue.origin}${lue.pathname.replace(/\/$/, '')}` : null;
}

// Échange une assertion contre un jeton d'accès de la connexion que l'émetteur ouvre au sujet pour ce client. Vérifie,
// dans l'ordre : l'émetteur, de confiance ; la signature, contre ses clés ; le type ; le destinataire, le serveur ; le
// client, celui qui la présente ; l'échéance ; la ressource, celle du serveur ; l'usage unique. Le sujet est celui que
// `sujetDeLEmail` rend pour l'adresse e-mail de l'assertion ; ce qu'elle refuse rend access_denied.
export async function echangerAssertion(
  base: Requetes,
  e: {
    assertion: string;
    client: ClientConnu;
    presente: string;
    ressource: string | null;
    origine: string;
    lire: Lire;
    sujetDeLEmail: (email: string) => Promise<string>;
  },
): Promise<string> {
  const ressourceDuServeur = ressourceComparable(`${e.origine}/mcp`);
  if (e.ressource !== null && ressourceComparable(e.ressource) !== ressourceDuServeur) {
    throw new RefusDeJeton(`resource vaut ${e.origine}/mcp.`, 'invalid_target');
  }

  let emetteur: string;
  try {
    emetteur = decodeJwt(e.assertion).iss ?? '';
  } catch {
    throw new RefusDeJeton("L'assertion n'est pas un JWT.");
  }
  if (!(await base.query('select 1 from mcp_emetteur where adresse = $1', [emetteur])).rowCount) {
    throw new RefusDeJeton(`L'émetteur ${emetteur} n'est pas de confiance ici.`);
  }

  let lue: JWTPayload;
  try {
    lue = (
      await jwtVerify(e.assertion, await clesDe(emetteur, e.lire), {
        algorithms: ['ES256', 'RS256'],
        typ: 'oauth-id-jag+jwt',
        issuer: emetteur,
        audience: e.origine,
        clockTolerance: SECONDES_D_ECART,
        requiredClaims: ['sub', 'iat', 'exp', 'jti'],
      })
    ).payload;
  } catch (erreur) {
    if (erreur instanceof RefusDeJeton) throw erreur;
    throw new RefusDeJeton(`L'assertion ne se vérifie pas : ${(erreur as Error).message}`);
  }
  if (Array.isArray(lue.aud) && lue.aud.length !== 1) throw new RefusDeJeton(`aud vaut ${e.origine}, seul.`);
  if (lue.client_id !== e.presente) throw new RefusDeJeton("L'assertion est émise pour un autre client.");
  if (lue.iat! > Date.now() / 1000 + SECONDES_D_ECART) throw new RefusDeJeton("L'assertion est datée du futur.");
  if (typeof lue.jti !== 'string' || !lue.jti) throw new RefusDeJeton("L'assertion n'a pas de jti.");
  const ressources = lue.resource === undefined ? [] : Array.isArray(lue.resource) ? lue.resource : [lue.resource];
  if (!ressources.every((r) => ressourceComparable(r) === ressourceDuServeur)) throw new RefusDeJeton(`L'assertion vaut pour une autre ressource que ${e.origine}/mcp.`);

  await base.query('delete from mcp_assertion where expire_le < now()');
  const neuve = await base.query('insert into mcp_assertion (emetteur, jti, expire_le) values ($1, $2, to_timestamp($3)) on conflict do nothing', [
    emetteur,
    lue.jti,
    lue.exp! + SECONDES_D_ECART,
  ]);
  if (!neuve.rowCount) throw new RefusDeJeton("L'assertion a déjà servi.");

  let sujet: string;
  try {
    sujet = await e.sujetDeLEmail(typeof lue.email === 'string' ? lue.email : '');
  } catch (erreur) {
    if (erreur instanceof ErreurDeMcp) throw new RefusDeJeton(erreur.message, 'access_denied');
    throw erreur;
  }

  const connexion = (
    await base.query(
      `insert into mcp_connexion (client, sujet, emetteur) values ($1, $2, $3)
       on conflict (client, sujet, emetteur) where emetteur is not null do update set emetteur = excluded.emetteur
       returning id`,
      [e.client.id, sujet, emetteur],
    )
  ).rows[0].id;
  return emettreLAcces(base, connexion);
}

// Un émetteur de confiance : son adresse, l'instant de son ajout, et le nombre de sujets qu'il a connectés.
export type Emetteur = { adresse: string; cree_le: Date; sujets: number };

// Les émetteurs de confiance, du plus ancien au plus récent.
export async function emetteurs(base: Requetes): Promise<Emetteur[]> {
  const r = await base.query(
    `select e.adresse, e.cree_le, count(distinct x.sujet)::int as sujets
       from mcp_emetteur e left join mcp_connexion x on x.emetteur = e.adresse
      group by e.adresse order by e.cree_le, e.adresse`,
  );
  return r.rows;
}

// Ajoute un émetteur de confiance, par l'adresse sous laquelle il signe. Refuse une adresse qui ne publie pas la
// configuration d'un émetteur, et un émetteur déjà de confiance.
export async function ajouterEmetteur(base: Requetes, adresse: string, lire: Lire): Promise<void> {
  const emetteur = adresse.trim();
  if (!adresseValable(emetteur) || URL.parse(emetteur)!.search) throw new ErreurDeMcp("L'adresse d'un émetteur s'écrit en https, sans paramètre ni fragment.");
  if (!(await adresseDesCles(emetteur, lire))) throw new ErreurDeMcp("Cette adresse ne publie pas la configuration d'un émetteur : la copier telle que l'organisation la donne.");
  const r = await base.query('insert into mcp_emetteur (adresse) values ($1) on conflict do nothing', [emetteur]);
  if (!r.rowCount) throw new ErreurDeMcp('Cet émetteur est déjà de confiance.');
}

// Retire un émetteur de confiance : les connexions qu'il a ouvertes et leurs jetons cessent aussitôt de valoir.
export async function retirerEmetteur(base: Requetes, adresse: string): Promise<void> {
  const r = await base.query('delete from mcp_emetteur where adresse = $1', [adresse]);
  if (!r.rowCount) throw new ErreurDeMcp('Émetteur inconnu.');
}
