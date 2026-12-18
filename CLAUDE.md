# Briques

Le code que les OS d'Indos ont en commun, un dossier par brique, que chaque OS copie chez lui. Le [README](README.md) dit la règle d'une brique, le geste de copie et la liste des briques : à lire d'abord.

- **`npm run build`** vérifie les types, **`npm test`** joue les essais de chaque brique et la forme du dépôt (`architecture.test.ts`). Les deux passent avant chaque push.
- **Une brique se copie seule** : elle n'importe que ses fichiers, Node et des paquets npm, et ne nomme rien de ce qu'un OS fait autour d'elle. Son README dit ce qu'elle reçoit, ce que l'OS écrit autour, sur l'exemple d'un vrai OS, et les paquets à ajouter à l'OS.
- **Une brique qui garde un état** a ses tables et leurs migrations, nommées par elle (`<brique>-<numéro>-<objet>.sql`) ; le README dit comment l'OS les joue, et ses essais créent leur base jetable sur le Postgres du poste.
- **Une brique naît du deuxième OS qui en a besoin**, jamais avant. Une candidate s'écrit dans la section « Candidates » du README.
- **Un cas qu'un vrai serveur apprend à un OS** entre dans la brique avec son essai, et son README le nomme.
- **Changer une brique** se fait par une PR ; chaque OS la reprend ensuite au nouveau commit, comme le dit le README.
- Commits préfixés 🤖, au présent, qui disent ce que le dépôt fait après eux. La doc ne décrit que l'état présent.
