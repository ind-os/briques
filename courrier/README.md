# Courrier

Les gestes d'une messagerie sur une boîte e-mail, par ses deux serveurs : la réception (IMAP) et l'envoi (SMTP). Chaque geste reçoit l'accès de la boîte, ouvre sa connexion et la ferme. Tout se lit sans rien marquer comme lu ; aucun e-mail ne s'efface pour de bon : la corbeille garde ce qu'on y met, et un dossier ne se supprime que vide. `index.ts` est la seule porte.

## Ce qu'elle reçoit et rend

L'accès d'une boîte, le mot de passe en clair :

```ts
const acces: Acces = { utilisateur: 'info@example.org', motDePasse, imap: { hote: 'mail.infomaniak.com', port: 993 }, smtp: { hote: 'mail.infomaniak.com', port: 465 } };
```

- **Lire** : `verifier(acces)` essaie le compte sur les deux serveurs. `dossiers`, `chercher` (par texte, expéditeur, destinataire, sujet, dates, non lus, important, mot-clé ; `*` pour toute la boîte hors corbeille et indésirables), `lire` (texte de 20 000 caractères au plus, pièces listées sans être téléchargées), `ficheDUnePiece`, `lireUnePiece` (au fil : l'appelant reçoit un flux, et la connexion reste ouverte jusqu'à ce qu'il l'ait lu).
- **Écrire** : un e-mail à écrire, `EmailAEcrire`, porte son expéditeur (`{ adresse, nom? }`), ses destinataires en « adresse » ou « Nom <adresse> », son sujet, son texte, son HTML s'il en a un, ses pièces en octets, et l'e-mail auquel il répond (`en_reponse_a: { dossier, uid }`). `deposerUnBrouillon`, `lireUnBrouillon`, `remplacerUnBrouillon`, `supprimerUnBrouillon` (à la corbeille), `envoyer`, `envoyerUnBrouillon`.
- **Répondre et transférer** préparent l'e-mail sans l'envoyer : `composerUneReponse` (à qui l'e-mail demande de répondre, sinon l'expéditeur ; `a_tous` met les autres en copie ; « Re: » et l'origine citée) et `composerUnTransfert` (« Fwd: », l'origine et ses pièces). L'OS choisit ensuite `envoyer` ou `deposerUnBrouillon`.
- **Classer** : `marquer` (lu, important, mots-clés), `deplacer`, `mettreALaCorbeille`, `creerUnDossier`, `renommerUnDossier`, `supprimerUnDossier`.
- **Les refus** sont des `ErreurDeCourrier`, une phrase en français qui se dit telle quelle ; `cause` porte, quand il y en a une, l'erreur du serveur, à écrire dans le journal de l'OS, jamais à l'écran.

## Ce que les vrais serveurs lui ont appris

- **Les dossiers de rôle** (Brouillons, Envoyés, Corbeille) se trouvent par le rôle que le serveur annonce (SPECIAL-USE), à défaut par leur nom courant (« Drafts », « Sent », « Trash »…). Un dossier de rôle ne se renomme ni ne se supprime.
- **Un e-mail déposé retrouve son uid** par la réponse du serveur (UIDPLUS), à défaut par son Message-ID.
- **La copie cachée ne part pas** : le message garde son en-tête Bcc dans le brouillon et dans les envoyés, et l'envoi l'ôte ; seule l'enveloppe dit à qui l'e-mail part.
- **Une réponse garde le fil** (In-Reply-To, References), et l'e-mail auquel elle répond est marqué répondu. Un brouillon de réponse remplacé reste dans sa conversation.
- **Sans dossier Envoyés, rien ne part** : aucun e-mail ne part sans trace dans la boîte. Parti, un e-mail qui ne se range pas le dit : il ne faut pas le renvoyer.
- **Les pièces d'un e-mail pèsent 15 Mo au plus** (`POIDS_MAXIMAL`) : encodées, elles restent sous les 25 Mo que la plupart des serveurs d'envoi acceptent.
- **Une erreur de serveur se dit en une phrase** : un identifiant refusé, un serveur injoignable ou trop lent, un destinataire refusé, avec le code de l'envoi. Le texte du serveur reste en `cause`.
- **La connexion est chiffrée** dès l'ouverture sur les ports 993 et 465, par STARTTLS ailleurs ; en clair sur l'ordinateur lui-même seulement, pour les essais.

## Ce que l'OS écrit autour

À qui est une boîte (une personne, l'entreprise, plusieurs), où vit son mot de passe et comment il se chiffre, qui peut envoyer, d'où viennent les pièces à joindre et où se range une pièce reçue, et les fonctions que l'OS décrit à son back-office et à Claude, avec leurs schémas et leurs descriptions.

Dans Boulimos, chaque personne branche ses boîtes ; `serveur/courrier/index.ts` garde la table `boite`, le mot de passe chiffré par la clé de l'OS, et ses fonctions. Une fonction ouvre la boîte de la personne, appelle la brique, et dit en refus ce que la brique refuse :

```ts
// Un geste dans la boîte nommée de l'appelant, ou sa seule boîte. Ce que la brique refuse devient un refus.
async function dans<T>(appelant: Appelant, boite: unknown, geste: (ouverte: BoiteOuverte) => Promise<T>): Promise<T> {
  const ouverte = await ouvrir(appelant, boite);
  try {
    return await geste(ouverte);
  } catch (erreur) {
    if (!(erreur instanceof ErreurDeCourrier)) throw erreur;
    if (erreur.cause) console.error('Le courrier :', erreur.cause);
    throw new Refus(erreur.message);
  }
}

// La fonction « lire » :
executer: ({ boite, dossier, uid }, appelant) => dans(appelant, boite, ({ acces }) => lire(acces, String(dossier), uid as number)),
```

## Dans l'OS

- **Paquets** : `html-to-text` 10.0.1, `imapflow` 2.12.4 et `nodemailer` 10.6.7 en dépendances ; `@types/html-to-text`, `@types/nodemailer`, `imapkit` 6.4.1 et `smtp-server` 3.21.12 en dépendances de développement, pour les essais.
- **Essais** : `courrier.test.ts` joue la brique contre des boîtes en mémoire, sans base. `boite-d-essai.ts` lance la même boîte pour les essais de l'OS : `lancerUneBoiteDEssai(adresse)` rend son accès, `deposer`, `contenu`, `partis` et `arreter`.
