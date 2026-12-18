# Mcp

Le serveur MCP d'un OS et l'OAuth qui l'ouvre à un client comme Claude : les métadonnées que le client découvre seul, l'enregistrement du client ou le document qui le présente, l'autorisation qu'un sujet accorde dans une page de l'OS, le code avec PKCE, les jetons d'accès et de renouvellement, les émetteurs de confiance dont les membres se passent de cette page, et `/mcp`, qui liste les outils de l'OS et les appelle. La brique garde ses tables, `mcp_*`, que `migrations/` crée. `index.ts` est la seule porte.

## Ce qu'elle reçoit et rend

`creerMcp(options)` reçoit :

- **`base`** : un pool de connexions à la base de l'OS, où vivent ses tables ; un `pg.Pool` convient tel quel.
- **`origine`** : l'origine où elle sert ses chemins, en https ; **`autorisation`** : l'adresse de la page de l'OS où un sujet accorde l'accès.
- **`nom`**, **`instructions()`** : le nom du serveur MCP et le texte que le client lit avant les outils.
- **`outils()`** : chaque outil, `{ nom, titre, description, schema, sorte }`, la sorte valant `lecture`, `ecriture` ou `irreversible`, d'où viennent les annotations.
- **`appeler(nom, args, titulaire)`** : rend `{ valeur }`, une chaîne rendue telle quelle et toute autre valeur en JSON, `{ document: { nom, type, octets } }`, ou `{ refus }`, une phrase. Une panne s'écrit sur la sortie d'erreur et rend « *nom* a échoué. ».
- **`titulaireDuSujet(sujet)`** : ce que l'OS veut recevoir dans `appeler` pour ce sujet, ou `null`, qui coupe ses jetons à l'appel suivant. Le sujet est un texte que la brique garde sans le lire : l'OS y met l'identifiant de qui accorde l'accès.
- **`sujetDeLEmail(email)`** : le sujet de l'adresse e-mail qu'un émetteur de confiance signe, ou une `ErreurDeMcp` qui dit pourquoi l'OS la refuse ; le client reçoit alors `access_denied` et cette phrase.
- **`lire(adresse)`**, facultatif : le document JSON d'une adresse, celui d'un client qui se présente par elle et la configuration d'un émetteur ; `lireEnJson` par défaut.

Elle rend :

- **`traiter(req, res, chemin)`** : sert `/mcp`, `/.well-known/oauth-protected-resource(/mcp)`, `/.well-known/oauth-authorization-server`, `/mcp/enregistrer` et `/mcp/jeton`, et rend faux pour tout autre chemin.
- **La page d'autorisation** : `lireUneDemande(demande)` rend `{ client, hote }`, le nom du client et l'hôte qui recevra l'accès ; `repondre(demande, sujet)` rend l'adresse de retour au client, avec un code quand le sujet accorde l'accès, avec `error=access_denied` quand `sujet` vaut `null`. La demande porte les six paramètres que le client met dans l'adresse de la page.
- **Les connexions** : `connexions(sujet)`, chacune avec le nom de son client, l'émetteur qui l'a ouverte et ses instants ; `retirerUneConnexion(sujet, id)`.
- **Les émetteurs de confiance** : `emetteurs()`, chacun avec le nombre de sujets qu'il a connectés ; `ajouterUnEmetteur(adresse)`, `retirerUnEmetteur(adresse)`.
- **`titulaireDuJeton(jeton)`** : le titulaire d'un jeton d'accès, ou `null`.
- **`contenuDUnDocument(document)`** : la forme qu'un client MCP lit d'un document, que `/mcp` rend.
- **Les refus** sont des `ErreurDeMcp`, une phrase en français qui se dit telle quelle.

## Ce que les vrais clients lui ont appris

- **Claude se présente par l'adresse de son document** (Client ID Metadata Document) : la brique le lit sans suivre de redirection, en cinq secondes et 64 Ko au plus, vérifie qu'il se nomme par cette adresse, en garde le nom et les adresses de retour, et le relit après un jour. Un document qui ne se lit plus laisse valoir ce qu'elle en a gardé. L'identifiant que la base donne à ce client ne le présente pas.
- **Un logiciel sur l'ordinateur lui-même ouvre un port au hasard** : son adresse de retour en `http://localhost` vaut à tout port (RFC 8252). Toute autre adresse de retour s'écrit en https, sans fragment.
- **PKCE S256 est exigé**, et un code sert une fois, pour le client et l'adresse de retour de sa demande. Un jeton de renouvellement sert une fois aussi.
- **Une ressource s'écrit avec ou sans barre finale, l'hôte en toute casse et avec son port par défaut** : la brique les compare sous une seule forme.
- **Une assertion d'émetteur** (MCP Enterprise-Managed Authorization) se vérifie dans l'ordre : émetteur de confiance, signature contre ses clés, relues après une heure, type `oauth-id-jag+jwt`, destinataire seul, client qui la présente, échéance à soixante secondes près, ressource, usage unique. Elle rend un jeton d'accès seul ; chaque client a une seule connexion par sujet et par émetteur, retirée avec lui. Son refus s'écrit sur la sortie d'erreur, avec le client qui l'a présentée.
- **Un code et un jeton ne sont gardés que par leur empreinte**, le sha256 de leur texte.

## Ce que l'OS écrit autour

Qui est derrière un sujet, et s'il a encore accès ; les outils qu'il décrit et leurs instructions ; la page d'autorisation et l'écran des connexions et des émetteurs ; les fonctions qui les servent, avec leurs droits.

Dans Boulimos, `serveur/claude/index.ts` crée la brique avec l'identifiant de la personne pour sujet, et ses fonctions décrites appellent la brique et disent en refus ce qu'elle refuse :

```ts
const mcp = creerMcp<Appelant>({
  base,
  origine,
  autorisation: `${origine}/claude/autoriser`,
  ...serveurMcp(appel, nomDeLOS), // le nom, les instructions, les outils et leur appel (serveur/claude/mcp.ts)
  // La personne derrière un sujet, tant qu'elle a accès à l'OS : retirer son accès coupe ses jetons à l'appel suivant.
  async titulaireDuSujet(sujet) {
    const r = await base.query<Appelant>(`select id, prenom || ' ' || nom as nom, email, 'equipe' as niveau from personne where id = $1 and acces_os`, [sujet]);
    return r.rows[0] ?? null;
  },
  async sujetDeLEmail(email) { … }, // l'identifiant de la personne, ou une ErreurDeMcp
  lire,
});

// La fonction « retirer » :
async executer({ id }, appelant) {
  await enRefus(mcp.retirerUneConnexion(appelant.id, String(id)));
  return null;
},
```

## Dans l'OS

- **Paquets** : `@modelcontextprotocol/node` 2.1.2, `@modelcontextprotocol/server` 2.5.0 et `jose` 6.3.1 en dépendances ; `pg` pour les essais.
- **Migrations** : `migrations/mcp-*.sql`, que l'OS joue après les siennes, chacune une fois, sous son nom.
- **Essais** : `mcp.test.ts` joue la brique contre une base jetable sur le Postgres du poste, avec un OS d'essai dont les sujets sont des textes opaques ; sans Postgres, ils sont passés.
