// La forme du dépôt : une brique se copie seule dans un OS. Chacun de ses fichiers n'importe que des fichiers de son
// dossier, des modules de Node et des paquets npm ; aucun ne nomme ce qu'un OS fait autour d'elle. Chaque brique a son
// README.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { test } from 'node:test';

const RACINE = import.meta.dirname;
const BRIQUES = readdirSync(RACINE).filter((nom) => !nom.startsWith('.') && nom !== 'node_modules' && statSync(join(RACINE, nom)).isDirectory());

// Les mots d'un OS, qu'aucune brique ne dit : qui appelle, les outils qu'il décrit, son socle, sa base, son métier.
const MOTS_D_UN_OS = ['appelant', 'socle', 'claude', 'mcp', 'postgres', 'kdrive', 'théâtre', 'theatre', 'formation', 'participant', 'personne'];

function fichiers(dossier: string): string[] {
  return readdirSync(dossier, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? fichiers(join(dossier, e.name)) : e.name.endsWith('.ts') ? [join(dossier, e.name)] : []));
}

const imports = (source: string) => [...source.matchAll(/(?:^|\n)\s*(?:import|export)[^'"]*?from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]!);

test('chaque brique a son README', () => {
  assert.ok(BRIQUES.length > 0);
  for (const brique of BRIQUES) assert.ok(existsSync(join(RACINE, brique, 'README.md')), `${brique}/README.md`);
});

test('une brique n’importe que ses fichiers, Node et des paquets npm', () => {
  for (const brique of BRIQUES) {
    for (const fichier of fichiers(join(RACINE, brique))) {
      for (const chemin of imports(readFileSync(fichier, 'utf8'))) {
        if (!chemin.startsWith('.')) continue;
        const cible = relative(join(RACINE, brique), resolve(dirname(fichier), chemin));
        assert.ok(!cible.startsWith('..'), `${relative(RACINE, fichier)} importe ${chemin}, hors de ${brique}/`);
      }
    }
  }
});

test('une brique ne nomme rien de ce qu’un OS fait autour d’elle', () => {
  for (const brique of BRIQUES) {
    for (const fichier of fichiers(join(RACINE, brique))) {
      const texte = readFileSync(fichier, 'utf8').toLowerCase();
      for (const mot of MOTS_D_UN_OS) assert.ok(!new RegExp(`\\b${mot}`, 'u').test(texte), `${relative(RACINE, fichier)} dit « ${mot} »`);
    }
  }
});
