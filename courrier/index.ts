// La brique courrier : les gestes d'une messagerie sur une boîte e-mail, par ses deux serveurs, IMAP et SMTP. Chaque
// geste reçoit l'accès de la boîte, ouvre sa connexion et la ferme. Tout se lit sans rien marquer comme lu ; aucun
// e-mail ne s'efface pour de bon. La seule porte de la brique.
export { type Acces, type Serveur, verifier } from './connexion.ts';
export { ErreurDeCourrier } from './erreur.ts';
export { type Apercu, chercher, type Criteres, type Dossier, dossiers, type EmailLu, ficheDUnePiece, LONGUEUR_DU_TEXTE, lire, lireUnePiece, type PieceAuFil, type PieceVue } from './lecture.ts';
export { type EmailAEcrire, type Expediteur, lireUneAdresse, type Piece, POIDS_MAXIMAL } from './redaction.ts';
export {
  composerUneReponse, composerUnTransfert, deposerUnBrouillon, type Envoi, envoyer, envoyerUnBrouillon, lireUnBrouillon, type Place, remplacerUnBrouillon,
  supprimerUnBrouillon,
} from './ecriture.ts';
export { creerUnDossier, deplacer, type Marques, marquer, mettreALaCorbeille, renommerUnDossier, supprimerUnDossier } from './classement.ts';
