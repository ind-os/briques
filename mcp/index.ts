// La brique mcp : le serveur MCP d'un OS et l'OAuth qui l'ouvre, avec ses propres tables (migrations/). L'OS lui donne
// ses outils, l'appel d'un outil, et qui est derrière chaque sujet ; elle sert les chemins, garde clients, connexions,
// codes, jetons et émetteurs de confiance. La seule porte de la brique.
export { ASSERTION } from './assertion.ts';
export type { Emetteur } from './assertion.ts';
export type { Base } from './base.ts';
export { ErreurDeMcp } from './erreur.ts';
export { creerMcp, type Mcp, type Options } from './mcp.ts';
export { type Connexion, type Demande, type Lire, lireEnJson } from './oauth.ts';
export { contenuDUnDocument, type DocumentALire, LONGUEUR_D_UN_TEXTE, type Outil, type Reponse, type Sorte } from './protocole.ts';
