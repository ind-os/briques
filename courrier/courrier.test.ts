// La brique contre des boîtes d'essai en mémoire : le compte s'essaie sur ses deux serveurs ; dossiers, recherche,
// e-mail et pièce se lisent sans rien marquer comme lu ; un brouillon se dépose, se relit, se remplace et s'envoie, de
// l'adresse de la boîte, sans sa copie cachée, et se range dans les envoyés ; une réponse garde le fil et cite
// l'origine, un transfert garde ses pièces ; le poids des pièces a sa limite ; marquer, déplacer, la corbeille et les
// dossiers ne suppriment aucun e-mail. Une boîte sans SPECIAL-USE ni UIDPLUS trouve ses dossiers par leur nom et ses
// uids par le Message-ID ; sans dossier Envoyés, rien ne part.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { lancerUneBoiteDEssai, MOT_DE_PASSE_D_ESSAI } from './boite-d-essai.ts';
import {
  type Acces, chercher, composerUneReponse, composerUnTransfert, creerUnDossier, deplacer, deposerUnBrouillon, dossiers, envoyer, envoyerUnBrouillon,
  ErreurDeCourrier, ficheDUnePiece, lire, lireUnBrouillon, lireUnePiece, marquer, mettreALaCorbeille, POIDS_MAXIMAL, remplacerUnBrouillon,
  renommerUnDossier, supprimerUnBrouillon, supprimerUnDossier, verifier,
} from './index.ts';

const ADRESSE = 'info@example.org';
const DE = { adresse: ADRESSE, nom: 'Camille Rochat' };
const PDF = Buffer.from('%PDF-1.4\n% faux pdf pour les essais\n'.repeat(200));

const AVEC_PIECE = [
  'From: Fournisseur <compta@example.org>',
  `To: ${ADRESSE}`,
  'Subject: Facture de la salle',
  'Message-ID: <m1@example.org>',
  'Date: Mon, 07 Dec 2026 10:00:00 +0100',
  'MIME-Version: 1.0',
  'Content-Type: multipart/mixed; boundary="frontiere"',
  '',
  '--frontiere',
  'Content-Type: text/plain; charset=utf-8',
  'Content-Transfer-Encoding: 8bit',
  '',
  'Bonjour, voici la facture de décembre.',
  '--frontiere',
  'Content-Type: application/pdf; name="facture.pdf"',
  'Content-Disposition: attachment; filename="facture.pdf"',
  'Content-Transfer-Encoding: base64',
  '',
  PDF.toString('base64').replace(/.{76}/g, '$&\r\n'),
  '--frontiere--',
  '',
].join('\r\n');

// Une demande, dans une conversation déjà commencée, à la boîte et à deux autres adresses.
const DEMANDE = [
  'From: Jeanne <jeanne@example.org>',
  `To: ${ADRESSE}, Paul <paul@example.org>`,
  'Cc: secretariat@example.org',
  'Subject: Inscription au stage',
  'Message-ID: <rdv@example.org>',
  'References: <debut@example.org>',
  'Date: Tue, 08 Dec 2026 09:00:00 +0100',
  '',
  "Je souhaite m'inscrire.",
  '',
].join('\r\n');

let boite: Awaited<ReturnType<typeof lancerUneBoiteDEssai>>;
let acces: Acces;
let facture = 0;
let demande = 0;
let ancien = 0;

before(async () => {
  boite = await lancerUneBoiteDEssai(ADRESSE, {
    dossiers: {
      Brouillons: { role: '\\Drafts' },
      Envoyes: { role: '\\Sent' },
      Corbeille: { role: '\\Trash' },
      Classement: {},
      // Un dossier qui ne garde aucun mot-clé nouveau.
      Ancien: { sansMotsCles: true },
    },
  });
  acces = boite.acces;
  facture = await boite.deposer('INBOX', AVEC_PIECE);
  demande = await boite.deposer('INBOX', DEMANDE);
  await boite.deposer('Classement', DEMANDE.replace('Inscription au stage', 'Classé en novembre').replace('<rdv@', '<classe@'));
  ancien = await boite.deposer('Ancien', DEMANDE.replace('<rdv@', '<ancien@'));
});

after(() => boite.arreter());

test('le compte s’essaie sur les deux serveurs, et un refus dit lequel ne va pas', async () => {
  await verifier(acces);
  await assert.rejects(verifier({ ...acces, motDePasse: 'faux' }), new ErreurDeCourrier("Le serveur de réception refuse l'identifiant ou le mot de passe."));
  await assert.rejects(verifier({ ...acces, imap: { hote: '127.0.0.1', port: 1 } }), new ErreurDeCourrier('Le serveur de réception est injoignable.'));
  await assert.rejects(verifier({ ...acces, smtp: { hote: '127.0.0.1', port: 1 } }), new ErreurDeCourrier("Le serveur d'envoi est injoignable."));
});

test('les dossiers, une recherche, un e-mail et sa pièce se lisent sans rien marquer comme lu', async () => {
  const liste = await dossiers(acces);
  assert.deepEqual(Object.fromEntries(liste.map((d) => [d.chemin, d.role])), {
    INBOX: 'reception', Brouillons: 'brouillons', Envoyes: 'envoyes', Corbeille: 'corbeille', Classement: null, Ancien: null,
  });

  const recents = await chercher(acces, { dossier: 'INBOX', limite: 20 });
  assert.deepEqual(recents.messages.map((m) => [m.sujet, m.avec_pieces, m.lu]), [['Inscription au stage', false, false], ['Facture de la salle', true, false]]);
  assert.equal(recents.encore, false);
  assert.equal((await chercher(acces, { dossier: 'INBOX', limite: 1 })).encore, true);
  assert.deepEqual((await chercher(acces, { dossier: 'INBOX', texte: 'facture', limite: 20 })).messages.map((m) => m.sujet), ['Facture de la salle']);
  assert.deepEqual((await chercher(acces, { dossier: 'INBOX', de: 'jeanne', depuis: '2026-12-01', limite: 20 })).messages.map((m) => m.sujet), ['Inscription au stage']);
  const partout = await chercher(acces, { dossier: '*', de: 'jeanne', limite: 20 });
  assert.deepEqual(partout.messages.map((m) => m.dossier).sort(), ['Ancien', 'Classement', 'INBOX']);
  await assert.rejects(chercher(acces, { dossier: 'Inexistant', limite: 20 }), /^ErreurDeCourrier: Le dossier Inexistant n'existe pas\.$/);

  const lu = await lire(acces, 'INBOX', facture);
  assert.equal(lu.texte.trim(), 'Bonjour, voici la facture de décembre.');
  assert.deepEqual([lu.de, lu.lu, lu.mots_cles, lu.tronque], [['Fournisseur <compta@example.org>'], false, [], false]);
  assert.deepEqual(lu.pieces.map((p) => [p.partie, p.nom, p.type, p.dans_le_texte]), [['2', 'facture.pdf', 'application/pdf', false]]);
  await assert.rejects(lire(acces, 'INBOX', 9999), /L'e-mail 9999 n'existe pas dans INBOX/);

  assert.deepEqual(await ficheDUnePiece(acces, 'INBOX', facture, '2'), { nom: 'facture.pdf', type: 'application/pdf', octets_estimes: lu.pieces[0]!.octets_estimes });
  const octets = await lireUnePiece(acces, 'INBOX', facture, '2', async (p) => Buffer.from(await new Response(p.flux).arrayBuffer()));
  assert.ok(octets.equals(PDF));
  await assert.rejects(lireUnePiece(acces, 'INBOX', facture, '7', async () => null), /L'e-mail \d+ n'a pas de pièce jointe en partie 7/);
  // L'erreur de qui lit la pièce lui revient telle quelle.
  const sienne = new RangeError('trop lourde pour moi');
  await assert.rejects(lireUnePiece(acces, 'INBOX', facture, '2', async () => { throw sienne; }), (e) => e === sienne);

  assert.equal((await chercher(acces, { dossier: 'INBOX', non_lus: true, limite: 20 })).messages.length, 2, 'rien n’est marqué lu');
});

test('un brouillon se dépose, se relit, se remplace et s’envoie : de la boîte, sans sa copie cachée, rangé dans les envoyés', async () => {
  boite.partis();
  const ecrit = { de: DE, a: ['Jeanne <jeanne@example.org>'], copie_cachee: ['archive@example.org'], sujet: 'Programme', pieces: [{ nom: 'facture.pdf', type: 'application/pdf', octets: PDF }] };
  const premier = await deposerUnBrouillon(acces, { ...ecrit, texte: 'Premier jet.' });
  assert.equal(premier.dossier, 'Brouillons');
  assert.deepEqual(boite.partis(), [], 'un brouillon ne part pas');
  const [depose] = await boite.contenu('Brouillons');
  assert.ok(depose!.flags.includes('\\Draft'));
  assert.match(depose!.source, /^From: "?Camille Rochat"? <info@example\.org>/m);
  assert.match(depose!.source, /^Bcc: archive@example\.org/m, 'le brouillon garde sa copie cachée');

  const relu = await lireUnBrouillon(acces, premier.uid!);
  assert.deepEqual([relu.email.a, relu.email.copie_cachee, relu.email.texte.trim(), relu.email.pieces?.map((p) => p.nom)], [['Jeanne <jeanne@example.org>'], ['archive@example.org'], 'Premier jet.', ['facture.pdf']]);
  assert.ok(relu.email.pieces![0]!.octets.equals(PDF));

  const second = await remplacerUnBrouillon(acces, premier.uid!, { ...relu.email, texte: 'Second jet.' });
  assert.notEqual(second.uid, premier.uid);
  assert.deepEqual((await boite.contenu('Brouillons')).map((m) => [m.uid, m.source.includes('Second jet.')]), [[second.uid, true]], 'le brouillon remplacé s’ôte');

  await assert.rejects(envoyerUnBrouillon(acces, second.uid!, { adresse: 'autre@example.org' }), /Ce brouillon part de info@example\.org, pas de autre@example\.org/);
  const envoi = await envoyerUnBrouillon(acces, second.uid!, DE);
  assert.deepEqual([envoi.a.sort(), envoi.sujet, envoi.copie.dossier], [['archive@example.org', 'jeanne@example.org'], 'Programme', 'Envoyes']);
  const [parti] = boite.partis();
  assert.equal(parti!.de, ADRESSE);
  assert.deepEqual(parti!.a, ['archive@example.org', 'jeanne@example.org']);
  assert.doesNotMatch(parti!.texte, /^Bcc:/im, 'la copie cachée ne part pas dans l’e-mail');
  assert.match(parti!.texte, /Second jet\./);
  assert.match(parti!.texte, /filename=facture\.pdf/);
  const envoyes = await boite.contenu('Envoyes');
  assert.deepEqual(envoyes.map((m) => [m.uid, m.flags.includes('\\Seen')]), [[envoi.copie.uid, true]], 'la copie se range, lue');
  assert.match(envoyes[0]!.source, /^Bcc: archive@example\.org/m, 'la copie rangée garde la copie cachée');
  assert.deepEqual(await boite.contenu('Brouillons'), [], 'le brouillon envoyé quitte les brouillons');
  await assert.rejects(envoyerUnBrouillon(acces, second.uid!, DE), /L'e-mail \d+ n'existe pas dans Brouillons/);
});

test('une réponse garde le fil, cite l’origine et marque répondu ; à tous, les autres en copie ; un brouillon de réponse remplacé garde son fil', async () => {
  boite.partis();
  const reponse = await composerUneReponse(acces, { dossier: 'INBOX', uid: demande }, { de: DE, texte: 'Bien reçu, merci.', a_tous: true });
  assert.deepEqual([reponse.a, reponse.copie, reponse.sujet], [['Jeanne <jeanne@example.org>'], ['Paul <paul@example.org>', 'secretariat@example.org'], 'Re: Inscription au stage']);
  assert.match(reponse.texte, /^Bien reçu, merci\.\n\nLe .+, Jeanne <jeanne@example\.org> a écrit :\n> Je souhaite m'inscrire\.\n$/);
  assert.deepEqual((await composerUneReponse(acces, { dossier: 'INBOX', uid: demande }, { de: DE, texte: 'x' })).copie, []);

  // Un brouillon de réponse, remplacé sans redire à quoi il répond, reste dans la conversation.
  const brouillon = await deposerUnBrouillon(acces, reponse);
  const remplace = await remplacerUnBrouillon(acces, brouillon.uid!, { ...reponse, en_reponse_a: undefined, texte: 'Bien reçu.' });
  const [garde] = await boite.contenu('Brouillons');
  assert.equal(garde!.uid, remplace.uid);
  assert.match(garde!.source, /^In-Reply-To: <rdv@example\.org>/m);
  await supprimerUnBrouillon(acces, remplace.uid!);
  assert.deepEqual(await boite.contenu('Brouillons'), []);

  await envoyer(acces, reponse);
  const [parti] = boite.partis();
  assert.deepEqual(parti!.a, ['jeanne@example.org', 'paul@example.org', 'secretariat@example.org']);
  assert.match(parti!.texte, /^In-Reply-To: <rdv@example\.org>/m);
  assert.match(parti!.texte, /^References: <debut@example\.org> <rdv@example\.org>/m);
  assert.ok((await boite.contenu('INBOX')).find((m) => m.uid === demande)!.flags.includes('\\Answered'));
});

test('un transfert porte l’origine et ses pièces ; le poids des pièces a sa limite, et rien ne part au-delà', async () => {
  boite.partis();
  const transfert = await composerUnTransfert(acces, { dossier: 'INBOX', uid: facture }, { de: DE, a: ['compta@example.net'], texte: 'Pour toi.' });
  assert.equal(transfert.sujet, 'Fwd: Facture de la salle');
  assert.match(transfert.texte, /^Pour toi\.\n\n---------- Message transféré ----------\nDe : Fournisseur <compta@example\.org>/);
  assert.deepEqual(transfert.pieces?.map((p) => [p.nom, p.octets.equals(PDF)]), [['facture.pdf', true]]);
  await envoyer(acces, transfert);
  assert.match(boite.partis()[0]!.texte, /filename=facture\.pdf/);

  const lourde = { nom: 'lourde.bin', type: 'application/octet-stream', octets: Buffer.alloc(POIDS_MAXIMAL + 1) };
  await assert.rejects(envoyer(acces, { de: DE, a: ['x@example.org'], sujet: 's', texte: 't', pieces: [lourde] }), /Avec « lourde\.bin », les pièces jointes dépassent 15 Mo/);
  await assert.rejects(envoyer(acces, { de: DE, a: ['pas une adresse'], sujet: 's', texte: 't' }), /Cette adresse e-mail ne va pas : pas une adresse\./);
  assert.deepEqual(boite.partis(), []);
});

test('marquer lu et important, poser un mot-clé et le chercher ; un dossier sans étiquettes le dit', async () => {
  const marque = await marquer(acces, 'INBOX', [facture], { lu: true, important: true, ajouter: ['compta'] });
  assert.deepEqual(marque.marques, [{ uid: facture, lu: true, important: true, mots_cles: ['compta'] }]);
  assert.deepEqual((await chercher(acces, { dossier: 'INBOX', mot_cle: 'compta', limite: 20 })).messages.map((m) => m.uid), [facture]);
  assert.deepEqual((await chercher(acces, { dossier: 'INBOX', important: true, limite: 20 })).messages.map((m) => m.uid), [facture]);
  const demarque = await marquer(acces, 'INBOX', [facture], { lu: false, retirer: ['compta'] });
  assert.deepEqual(demarque.marques, [{ uid: facture, lu: false, important: true, mots_cles: [] }]);
  assert.throws(() => marquer(acces, 'INBOX', [facture], {}), /Rien à marquer/);
  await assert.rejects(marquer(acces, 'Ancien', [ancien], { ajouter: ['compta'] }), new ErreurDeCourrier("Cette boîte ne garde pas d'étiquettes : ranger l'e-mail dans un dossier."));
  await assert.rejects(marquer(acces, 'INBOX', [9999], { lu: true }), /Aucun e-mail n'a l'uid 9999 dans INBOX : rien n'est fait\./);
});

test('déplacer, mettre à la corbeille, créer, renommer et supprimer un dossier, sans rien effacer', async () => {
  assert.deepEqual(await creerUnDossier(acces, 'Classement/2026'), { chemin: 'Classement/2026', nom: '2026', role: null, messages: 0, non_lus: 0 });
  await assert.rejects(creerUnDossier(acces, 'Classement/2026'), /Le dossier Classement\/2026 existe déjà/);
  const { vers, deplaces } = await deplacer(acces, 'INBOX', [facture], 'Classement/2026');
  assert.equal(vers, 'Classement/2026');
  assert.deepEqual((await chercher(acces, { dossier: 'Classement/2026', limite: 20 })).messages.map((m) => [m.uid, m.sujet]), [[deplaces[0]!.nouvel_uid, 'Facture de la salle']]);
  await assert.rejects(deplacer(acces, 'INBOX', [demande], 'Nulle part'), /Le dossier Nulle part n'existe pas/);

  await assert.rejects(supprimerUnDossier(acces, 'Classement/2026'), /Le dossier Classement\/2026 n'est pas vide \(1 e-mail\)/);
  const jete = await mettreALaCorbeille(acces, 'Classement/2026', [deplaces[0]!.nouvel_uid!]);
  assert.equal(jete.vers, 'Corbeille');
  await assert.rejects(mettreALaCorbeille(acces, 'Corbeille', [jete.deplaces[0]!.nouvel_uid!]), /déjà dans la corbeille/);

  assert.equal((await renommerUnDossier(acces, 'Classement/2026', 'Classement/Factures')).chemin, 'Classement/Factures');
  await assert.rejects(renommerUnDossier(acces, 'Corbeille', 'Poubelle'), /Corbeille est un dossier de la boîte elle-même/);
  await assert.rejects(supprimerUnDossier(acces, 'Classement'), /Le dossier Classement a des sous-dossiers/);
  await supprimerUnDossier(acces, 'Classement/Factures');
  assert.ok(!(await dossiers(acces)).some((d) => d.chemin === 'Classement/Factures'));
});

test('sans SPECIAL-USE ni UIDPLUS, les dossiers se reconnaissent à leur nom et un dépôt retrouve son uid ; sans dossier Envoyés, rien ne part', async () => {
  const simple = await lancerUneBoiteDEssai('simple@example.org', { extensions: [], dossiers: { Drafts: {}, Sent: {}, Trash: {} } });
  try {
    assert.deepEqual(Object.fromEntries((await dossiers(simple.acces)).map((d) => [d.chemin, d.role])), { INBOX: 'reception', Drafts: 'brouillons', Sent: 'envoyes', Trash: 'corbeille' });
    const place = await deposerUnBrouillon(simple.acces, { de: { adresse: 'simple@example.org' }, a: ['x@example.org'], sujet: 's', texte: 't' });
    assert.deepEqual(place, { dossier: 'Drafts', uid: (await simple.contenu('Drafts'))[0]!.uid });
    const envoi = await envoyerUnBrouillon(simple.acces, place.uid!, { adresse: 'simple@example.org' });
    assert.equal(envoi.copie.dossier, 'Sent');
    assert.equal(simple.partis().length, 1);
  } finally {
    await simple.arreter();
  }

  const sansEnvoyes = await lancerUneBoiteDEssai('nue@example.org', { dossiers: { Brouillons: { role: '\\Drafts' } } });
  try {
    await assert.rejects(envoyer(sansEnvoyes.acces, { de: { adresse: 'nue@example.org' }, a: ['x@example.org'], sujet: 's', texte: 't' }), new ErreurDeCourrier("La boîte n'a pas de dossier Envoyés : rien ne part."));
    assert.deepEqual(sansEnvoyes.partis(), []);
  } finally {
    await sansEnvoyes.arreter();
  }
  assert.ok(MOT_DE_PASSE_D_ESSAI);
});
