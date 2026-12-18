// La base où la brique garde ses tables (migrations/), telle que l'OS la lui passe : un pool de connexions qui rend des
// lignes, d'où une connexion se prend pour une transaction. Un pool de `pg` convient tel quel. Un code et un jeton ne
// s'y gardent que par leur empreinte.
import { createHash, randomBytes } from 'node:crypto';

export type Requetes = { query(texte: string, valeurs?: unknown[]): Promise<{ rows: any[]; rowCount: number | null }> };
export type Base = Requetes & { connect(): Promise<Requetes & { release(): void }> };

// Joue faire dans une transaction : tout est écrit, ou rien.
export async function enTransaction<T>(base: Base, faire: (tx: Requetes) => Promise<T>): Promise<T> {
  const tx = await base.connect();
  try {
    await tx.query('begin');
    const resultat = await faire(tx);
    await tx.query('commit');
    return resultat;
  } catch (erreur) {
    await tx.query('rollback');
    throw erreur;
  } finally {
    tx.release();
  }
}

// Un jeton tiré au hasard, et son empreinte, seule gardée par la base.
export const nouveauJeton = () => randomBytes(32).toString('base64url');
export const empreinte = (jeton: string) => createHash('sha256').update(jeton).digest('hex');
