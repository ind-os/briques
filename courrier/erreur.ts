// Ce que la brique refuse de faire, ou ce que le serveur de la boîte n'a pas fait, en une phrase à dire à qui l'appelle.
// `cause` porte, quand il y en a une, l'erreur que le serveur ou la bibliothèque a rendue : l'OS l'écrit dans son
// journal, jamais à l'écran, car elle décrit le réseau rencontré. Toute autre erreur est une panne de la brique.
export class ErreurDeCourrier extends Error {
  override name = 'ErreurDeCourrier';
}
