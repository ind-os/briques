// Le serveur MCP d'un OS et l'OAuth qui l'ouvre : les métadonnées que le client découvre seul, l'enregistrement du
// client, l'autorisation qu'un sujet accorde dans la page de l'OS, les émetteurs de confiance dont les membres se
// passent de cette page, les jetons, et /mcp. Les chemins se servent à l'origine que l'OS donne : /mcp,
// /.well-known/…, /mcp/enregistrer, /mcp/jeton.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { ajouterEmetteur, ASSERTION, echangerAssertion, type Emetteur, emetteurs, PROFIL_D_ASSERTION, retirerEmetteur } from './assertion.ts';
import { type Base, enTransaction } from './base.ts';
import { ErreurDeMcp, RefusDeJeton } from './erreur.ts';
import {
  clientDe,
  type Connexion,
  connexionsDe,
  creerClient,
  creerCode,
  type Demande,
  echangerCode,
  type Lire,
  lireEnJson,
  nomDeClient,
  renouveler,
  retirerConnexion,
  retour,
  SECONDES_ACCES,
  sujetDuJeton,
  verifierDemande,
} from './oauth.ts';
import { creerLeProtocole, type Serveur } from './protocole.ts';

// Ce que la brique reçoit de l'OS, en plus du serveur MCP :
// - la base où vivent ses tables, et l'origine où elle sert ses chemins, en https ;
// - l'adresse de la page où un sujet accorde l'accès à un client, qui appelle `lireUneDemande` et `repondre` ;
// - `titulaireDuSujet`, ce que l'OS transmet à `appeler` pour un sujet, ou null pour couper ses jetons ;
// - `sujetDeLEmail`, le sujet d'une adresse e-mail signée par un émetteur de confiance, ou une ErreurDeMcp qui dit
//   pourquoi l'OS la refuse ;
// - `lire`, qui rend le document d'une adresse : celui d'un client qui se présente par elle, et la configuration d'un
//   émetteur.
export type Options<T> = Serveur<T> & {
  base: Base;
  origine: string;
  autorisation: string;
  titulaireDuSujet: (sujet: string) => Promise<T | null>;
  sujetDeLEmail: (email: string) => Promise<string>;
  lire?: Lire;
};

const PLAFOND_D_UN_CORPS = 64 * 1024;

// Les octets du corps, ou null au-delà du plafond.
async function lireLeCorps(req: IncomingMessage): Promise<string | null> {
  const morceaux: Buffer[] = [];
  let taille = 0;
  for await (const morceau of req as AsyncIterable<Buffer>) {
    taille += morceau.byteLength;
    if (taille > PLAFOND_D_UN_CORPS) return null;
    morceaux.push(morceau);
  }
  return Buffer.concat(morceaux).toString('utf8');
}

function envoyerJson(res: ServerResponse, statut: number, corps: unknown, entetes: Record<string, string> = {}) {
  res.writeHead(statut, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...entetes });
  res.end(JSON.stringify(corps));
}

const TROP_LOURD = { error: 'invalid_request', error_description: 'Le corps dépasse 64 Kio.' };

export function creerMcp<T>(options: Options<T>) {
  const { base, origine } = options;
  const lire = options.lire ?? lireEnJson;

  // GET /.well-known/oauth-protected-resource(/mcp) : la ressource /mcp et son serveur d'autorisation (RFC 9728).
  const ressource = { resource: `${origine}/mcp`, authorization_servers: [origine], bearer_methods_supported: ['header'] };

  // GET /.well-known/oauth-authorization-server : ce que le serveur d'autorisation accepte (RFC 8414).
  const serveurDAutorisation = {
    issuer: origine,
    authorization_endpoint: options.autorisation,
    token_endpoint: `${origine}/mcp/jeton`,
    registration_endpoint: `${origine}/mcp/enregistrer`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token', ASSERTION],
    authorization_grant_profiles_supported: [PROFIL_D_ASSERTION],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    client_id_metadata_document_supported: true,
  };

  // POST /mcp/enregistrer : un client public s'enregistre lui-même, avec ses adresses de retour.
  async function enregistrer(req: IncomingMessage, res: ServerResponse) {
    const corps = await lireLeCorps(req);
    if (corps === null) return envoyerJson(res, 413, TROP_LOURD);
    let recu: Record<string, unknown> | null = null;
    try {
      recu = JSON.parse(corps);
    } catch {
      // Un corps illisible est un enregistrement sans adresse de retour.
    }
    const nom = nomDeClient(recu?.client_name);
    let client: string;
    try {
      client = await creerClient(base, nom, recu?.redirect_uris);
    } catch (erreur) {
      if (erreur instanceof ErreurDeMcp) return envoyerJson(res, 400, { error: 'invalid_redirect_uri', error_description: erreur.message });
      throw erreur;
    }
    envoyerJson(res, 201, {
      client_id: client,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: nom,
      redirect_uris: recu?.redirect_uris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    });
  }

  // POST /mcp/jeton : le client échange un code, un jeton de renouvellement ou l'assertion d'un émetteur de confiance
  // contre ses jetons. Une assertion rend un jeton d'accès seul : le client en présente une neuve à son échéance. Son
  // refus s'écrit sur la sortie d'erreur, avec le client qui l'a présentée.
  async function jetons(req: IncomingMessage, res: ServerResponse) {
    const texte = await lireLeCorps(req);
    if (texte === null) return envoyerJson(res, 413, TROP_LOURD);
    const corps = new URLSearchParams(texte);
    const presente = corps.get('client_id') ?? '';
    const client = await clientDe(base, presente, lire);
    let rendus: { acces: string; renouvellement?: string };
    try {
      switch (corps.get('grant_type')) {
        case 'authorization_code':
          rendus = await enTransaction(base, (tx) =>
            echangerCode(tx, { code: corps.get('code') ?? '', verificateur: corps.get('code_verifier') ?? '', client: client?.id ?? '', redirection: corps.get('redirect_uri') ?? '' }),
          );
          break;
        case 'refresh_token':
          rendus = await enTransaction(base, (tx) => renouveler(tx, corps.get('refresh_token') ?? '', client?.id ?? ''));
          break;
        case ASSERTION:
          try {
            if (!client) throw new RefusDeJeton('Client inconnu : il se présente par son identifiant, ou par l’adresse https de son document.');
            rendus = {
              acces: await enTransaction(base, (tx) =>
                echangerAssertion(tx, {
                  assertion: corps.get('assertion') ?? '',
                  client,
                  presente,
                  ressource: corps.get('resource'),
                  origine,
                  lire,
                  sujetDeLEmail: options.sujetDeLEmail,
                }),
              ),
            };
          } catch (erreur) {
            if (erreur instanceof RefusDeJeton) console.error(`/mcp/jeton refuse l'assertion du client ${presente || '(sans client_id)'} : ${erreur.message}`);
            throw erreur;
          }
          break;
        default:
          return envoyerJson(res, 400, { error: 'unsupported_grant_type', error_description: `grant_type vaut authorization_code, refresh_token ou ${ASSERTION}.` });
      }
    } catch (erreur) {
      if (erreur instanceof RefusDeJeton) return envoyerJson(res, 400, { error: erreur.erreur, error_description: erreur.message });
      throw erreur;
    }
    envoyerJson(res, 200, {
      access_token: rendus.acces,
      token_type: 'Bearer',
      expires_in: SECONDES_ACCES,
      ...(rendus.renouvellement ? { refresh_token: rendus.renouvellement } : {}),
    });
  }

  // Le titulaire d'un jeton d'accès valable, tant que l'OS le donne pour son sujet ; sa connexion note l'usage. Null
  // sinon.
  async function titulaireDuJeton(jeton: string): Promise<T | null> {
    const trouve = await sujetDuJeton(base, jeton);
    const titulaire = trouve ? await options.titulaireDuSujet(trouve.sujet) : null;
    if (titulaire === null) return null;
    await base.query('update mcp_connexion set utilisee_le = now() where id = $1', [trouve!.connexion]);
    return titulaire;
  }

  const protocole = creerLeProtocole(options);

  // * /mcp : le protocole MCP, pour qui présente un jeton d'accès valable.
  async function servirMcp(req: IncomingMessage, res: ServerResponse) {
    const jeton = /^Bearer\s+(\S+)\s*$/i.exec(req.headers.authorization ?? '')?.[1];
    const titulaire = jeton ? await titulaireDuJeton(jeton) : null;
    if (titulaire === null) {
      const raison = jeton ? 'error="invalid_token", ' : '';
      return envoyerJson(res, 401, { error: 'invalid_token', error_description: 'Connexion requise.' }, {
        'www-authenticate': `Bearer ${raison}resource_metadata="${origine}/.well-known/oauth-protected-resource/mcp"`,
      });
    }
    await protocole(req, res, titulaire);
  }

  // Sert les chemins de la brique ; rend faux pour tout autre chemin.
  async function traiter(req: IncomingMessage, res: ServerResponse, chemin: string): Promise<boolean> {
    const methode = req.method ?? 'GET';
    if (chemin === '/mcp') await servirMcp(req, res);
    else if (methode === 'GET' && (chemin === '/.well-known/oauth-protected-resource' || chemin === '/.well-known/oauth-protected-resource/mcp'))
      envoyerJson(res, 200, ressource, { 'access-control-allow-origin': '*' });
    else if (methode === 'GET' && chemin === '/.well-known/oauth-authorization-server') envoyerJson(res, 200, serveurDAutorisation, { 'access-control-allow-origin': '*' });
    else if (methode === 'POST' && chemin === '/mcp/enregistrer') await enregistrer(req, res);
    else if (methode === 'POST' && chemin === '/mcp/jeton') await jetons(req, res);
    else return false;
    return true;
  }

  return {
    traiter,
    titulaireDuJeton,
    // Ce que la page d'autorisation montre d'une demande : le nom du client et l'hôte qui recevra l'accès.
    async lireUneDemande(demande: Demande): Promise<{ client: string; hote: string }> {
      const verifiee = await verifierDemande(base, demande, lire);
      return { client: verifiee.nom, hote: new URL(verifiee.redirection).host };
    },
    // La réponse du sujet à une demande : l'adresse de retour au client, avec un code d'autorisation quand le sujet
    // accorde l'accès, avec error=access_denied quand sujet vaut null.
    async repondre(demande: Demande, sujet: string | null): Promise<string> {
      const verifiee = await verifierDemande(base, demande, lire);
      if (sujet === null) return retour(verifiee, { error: 'access_denied' });
      return retour(verifiee, { code: await creerCode(base, verifiee, sujet) });
    },
    connexions: (sujet: string): Promise<Connexion[]> => connexionsDe(base, sujet),
    retirerUneConnexion: (sujet: string, id: string) => retirerConnexion(base, sujet, id),
    emetteurs: (): Promise<Emetteur[]> => emetteurs(base),
    ajouterUnEmetteur: (adresse: string) => ajouterEmetteur(base, adresse, lire),
    retirerUnEmetteur: (adresse: string) => retirerEmetteur(base, adresse),
  };
}

export type Mcp<T> = ReturnType<typeof creerMcp<T>>;
