// Les e-mails à l'utilisateur (Y7, Y17, Y24) : texte brut, français ou
// anglais, sans lien ni pixel. Ils partent après la réponse
// (`ctx.waitUntil`) : le temps de réponse ne dépend pas de l'envoi. Un échec
// d'envoi s'écrit au journal par son code d'erreur, jamais par l'adresse.

import type { Langue } from "./entrees";
import type { Mode } from "./config";

export type Courriel =
  | { genre: "code_connexion"; code: string }
  | { genre: "code_suppression"; code: string }
  | { genre: "nouvel_appareil"; appareil: string; plateforme: string; quand: string };

const PLATEFORMES: Record<string, string> = { macos: "Mac", windows: "Windows", ios: "iPhone" };

/** Une date fixe en UTC, écrite sans dépendre des données de locale. */
function quandLisible(iso: string): string {
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

export function rediger(c: Courriel, langue: Langue): { subject: string; text: string } {
  if (langue === "en") {
    switch (c.genre) {
      case "code_connexion":
        return {
          subject: `Your Booklibre sign-in code: ${c.code}`,
          text:
            `Your code to sign in to Booklibre sync:\n\n    ${c.code}\n\n` +
            `It works once, for 10 minutes. Type it in the app; never share it.\n\n` +
            `If you did not ask for it, ignore this message: nobody can sign in without this code.\n\n` +
            `Booklibre\n`,
        };
      case "code_suppression":
        return {
          subject: `Code to delete your Booklibre account: ${c.code}`,
          text:
            `Someone signed in to your Booklibre account asked to delete it.\n\n` +
            `Your code to confirm:\n\n    ${c.code}\n\n` +
            `It works once, for 10 minutes. Once confirmed, the copy on the server is erased; ` +
            `nothing on your devices is touched.\n\n` +
            `If you did not ask for it, ignore this message and sign out all devices from the app.\n\n` +
            `Booklibre\n`,
        };
      case "nouvel_appareil":
        return {
          subject: "A new device signed in to your Booklibre account",
          text:
            `A new device signed in to your Booklibre account:\n\n` +
            `    ${c.appareil} (${PLATEFORMES[c.plateforme] ?? c.plateforme}), ${quandLisible(c.quand)}\n\n` +
            `If it was you, there is nothing to do.\n` +
            `If not, open Booklibre, Sync, and sign out all devices.\n\n` +
            `Booklibre\n`,
        };
    }
  }
  switch (c.genre) {
    case "code_connexion":
      return {
        subject: `Votre code de connexion Booklibre : ${c.code}`,
        text:
          `Votre code pour vous connecter à la synchronisation Booklibre :\n\n    ${c.code}\n\n` +
          `Il sert une fois, pendant 10 minutes. Tapez-le dans l'app ; ne le donnez à personne.\n\n` +
          `Si vous n'avez rien demandé, ignorez ce message : personne ne peut se connecter sans ce code.\n\n` +
          `Booklibre\n`,
      };
    case "code_suppression":
      return {
        subject: `Code pour supprimer votre compte Booklibre : ${c.code}`,
        text:
          `Une personne connectée à votre compte Booklibre a demandé à le supprimer.\n\n` +
          `Votre code pour confirmer :\n\n    ${c.code}\n\n` +
          `Il sert une fois, pendant 10 minutes. Une fois confirmé, la copie du serveur est effacée ; ` +
          `rien n'est touché sur vos appareils.\n\n` +
          `Si vous n'avez rien demandé, ignorez ce message et déconnectez tous les appareils depuis l'app.\n\n` +
          `Booklibre\n`,
      };
    case "nouvel_appareil":
      return {
        subject: "Un nouvel appareil s'est connecté à votre compte Booklibre",
        text:
          `Un nouvel appareil s'est connecté à votre compte Booklibre :\n\n` +
          `    ${c.appareil} (${PLATEFORMES[c.plateforme] ?? c.plateforme}), ${quandLisible(c.quand)}\n\n` +
          `Si c'était vous, il n'y a rien à faire.\n` +
          `Sinon, ouvrez Booklibre, Synchronisation, et déconnectez tous les appareils.\n\n` +
          `Booklibre\n`,
      };
  }
}

export interface Envoi {
  binding: SendEmail;
  de: string;
  mode: Mode;
  journal: (ligne: string) => void;
}

/** Envoie un e-mail ; ne lève jamais. Au sandbox, le sujet le dit. */
export async function envoyer(e: Envoi, a: string, c: Courriel, langue: Langue): Promise<void> {
  const { subject, text } = rediger(c, langue);
  try {
    await e.binding.send({ from: e.de, to: a, subject: e.mode === "sandbox" ? `[sandbox] ${subject}` : subject, text });
  } catch (err) {
    const code = typeof err === "object" && err !== null && "code" in err && typeof err.code === "string" ? err.code : "exception";
    e.journal(JSON.stringify({ evt: "email_echoue", genre: c.genre, code: /^[A-Z_]{1,64}$/.test(code) ? code : "exception" }));
  }
}

/** Les alertes qui ne sont pas un plafond (Y31). */
const ALERTES_ECART: Record<string, string> = {
  ecart_stockage:
    "La réconciliation du jour a trouvé un écart entre D1 et R2 (compteur de quota ≠ somme des lignes, objet sans ligne, ligne sans objet ou taille différente). Le journal du cron donne les nombres ; rien n'a été corrigé.\n",
  reconciliation_incomplete: "La réconciliation du jour n'a pas fini de lister le préfixe a/ dans son budget : relever PHOTOS.pagesReconciliation.\n",
};

/** L'alerte d'un plafond global à 80 % (Y9, Y33) ou d'un écart (Y31), vers
 *  l'adresse d'alerte. */
export async function envoyerAlerte(e: Envoi, a: string, genre: string): Promise<void> {
  const prefixe = `[booklibre-sync${e.mode === "sandbox" ? " sandbox" : ""}]`;
  const ecart = Object.hasOwn(ALERTES_ECART, genre) ? ALERTES_ECART[genre] : undefined;
  try {
    await e.binding.send({
      from: e.de,
      to: a,
      subject: ecart ? `${prefixe} ${genre}` : `${prefixe} plafond à 80 % : ${genre}`,
      text: ecart ?? `Le plafond global « ${genre} » a passé 80 % aujourd'hui (UTC). Au plafond, la route rend 503.\n`,
    });
  } catch {
    e.journal(JSON.stringify({ evt: "alerte_email_echouee", genre }));
  }
}
