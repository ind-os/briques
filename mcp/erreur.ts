// Ce que la brique refuse, en une phrase à dire à qui l'appelle : une demande d'autorisation mal formée, une adresse
// refusée, une connexion ou un émetteur inconnu. L'OS la traduit en refus. Toute autre erreur est une panne de la brique.
export class ErreurDeMcp extends Error {
  override name = 'ErreurDeMcp';
}

// Le refus d'un échange à /mcp/jeton, avec l'erreur OAuth qu'il rend : invalid_target pour une ressource qui n'est pas
// celle du serveur, access_denied pour un sujet que l'OS refuse, invalid_grant pour tout le reste.
export class RefusDeJeton extends ErreurDeMcp {
  override name = 'RefusDeJeton';
  readonly erreur: 'invalid_grant' | 'invalid_target' | 'access_denied';
  constructor(message: string, erreur: RefusDeJeton['erreur'] = 'invalid_grant') {
    super(message);
    this.erreur = erreur;
  }
}
