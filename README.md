# Briques

Le code que les OS d'Indos ont en commun, un dossier par brique. Une brique est facultative. L'OS qui s'en sert la copie chez lui, à un commit : la copie est à lui, et il la change librement.

## La règle

1. **Une brique naît du deuxième OS qui en a besoin.** Le premier écrit son code chez lui ; le deuxième le sort ici. Jamais avant, jamais pour un client imaginé.
2. **Une brique ne connaît que sa technique** : ni la personne qui appelle, ni les outils que l'OS décrit à Claude, ni le socle d'un gabarit, ni les tables de l'OS. Elle reçoit des valeurs simples (un accès, un e-mail, des octets) et en rend. Elle a sa propre erreur, une phrase, que l'OS traduit en refus. Ses paramètres se décrivent sans un mot du métier qui l'appelle. Une brique qui garde un état a ses propres tables, et leur migration, jamais celles de l'OS.
3. **Une brique porte ce que les vrais serveurs ont appris à ses OS** : chaque cas rencontré y a son code et son essai, et son README le nomme.
4. **Ce README liste chaque brique** : ce qu'elle reçoit, ce que l'OS écrit autour, un exemple tiré d'un vrai OS. L'agent qui fait naître un OS le lit avant d'écrire un domaine.

## Copier une brique

Une brique se copie par son adresse GitHub, à un commit nommé en entier (40 caractères : GitHub ne sert pas un commit abrégé), dans le dossier `brique/` du domaine qui s'en sert, et le fichier `ORIGINE` dit d'où elle vient :

```bash
COMMIT=$(git ls-remote https://github.com/ind-os/briques main | cut -f1)
npx --yes giget@3.3.2 gh:ind-os/briques/courrier#$COMMIT serveur/courrier/brique --force-clean
echo "gh:ind-os/briques/courrier#$COMMIT" > serveur/courrier/brique/ORIGINE
```

Une brique qui garde un état porte ses migrations dans `<brique>/migrations/`, chacune nommée `<brique>-<numéro>-<objet>.sql` : l'OS les joue après les siennes, chacune une fois, sous son nom. Un OS qui tenait ces tables avant la brique écrit une migration à lui qui les amène à la forme de la brique, en gardant leurs lignes, et note comme jouée la migration de la brique qu'elle remplace.

Le même geste, à un commit plus récent, reprend la brique : `git diff` montre alors ce qui change, et ce que l'OS avait changé dans sa copie, à garder ou non. Le README de chaque brique dit les paquets npm à ajouter à l'OS.

Une copie que l'OS a changée et qui sert à d'autres revient ici par une PR, puis chaque OS la reprend au nouveau commit.

## Travailler

`npm install`, puis `npm run build` vérifie les types et `npm test` joue les essais de chaque brique et la forme du dépôt (`architecture.test.ts`) : une brique n'importe que ses fichiers, Node et des paquets npm, et ne nomme rien d'un OS. Les essais tournent sans OS ; ceux d'une brique qui garde un état créent leur base jetable sur le Postgres du poste, et sont passés sans lui.

## Les briques

### `courrier`

Les gestes d'une messagerie sur une boîte e-mail, par ses serveurs IMAP et SMTP : chercher, lire, une pièce jointe, un brouillon, envoyer, répondre, transférer, marquer, déplacer, la corbeille, les dossiers. Elle reçoit l'accès de la boîte (identifiant, mot de passe, deux serveurs) ; l'OS garde à qui est la boîte, son mot de passe chiffré, qui peut envoyer, d'où viennent et où vont les pièces, et les fonctions qu'il décrit. Son [README](courrier/README.md) le détaille, sur l'exemple de Boulimos.

### `mcp`

Le serveur MCP d'un OS et l'OAuth qui l'ouvre à un client comme Claude : l'enregistrement du client ou son document, l'autorisation, le code avec PKCE, les jetons, les émetteurs de confiance et `/mcp`. Elle garde ses tables, `mcp_*`, et reçoit les outils de l'OS, l'appel d'un outil, et qui est derrière chaque sujet ; l'OS garde ses personnes, la page d'autorisation, l'écran des connexions et ses fonctions décrites. Son [README](mcp/README.md) le détaille, sur l'exemple de Boulimos.

## Candidates

Du code qu'un seul OS porte aujourd'hui, et qui deviendra une brique au deuxième OS qui en a besoin :

- la facture QR suisse : `medados/serveur/association/qr-facture.ts` ;
- le kDrive d'Infomaniak : `medados/serveur/kdrive/api.ts` ;
- les flux iCalendar : `boulimos/serveur/socle/icalendar.ts`.
