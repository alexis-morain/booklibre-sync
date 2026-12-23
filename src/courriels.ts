// Les e-mails à l'utilisateur (Y7, Y17, Y24) : texte et HTML (multipart),
// français ou anglais, sans pixel ni ressource à charger. Le texte sert les
// lecteurs texte et l'accessibilité ; le HTML porte la DA
// (`src/courriels/gabarit.ts`). Les e-mails de code n'ont aucun lien (Q13).
// Rendu et envoi se font après la réponse (`ctx.waitUntil`) : le temps de
// réponse n'en dépend pas. Un échec d'envoi s'écrit au journal par son code
// d'erreur, jamais par l'adresse.

import type { Langue } from "./entrees";
import type { Mode } from "./config";
import { blocCode, dateHtml, dateLongue, echapper, lignes, nettoyer, page, para } from "./courriels/gabarit";
import { redigerRappel, type Rappel } from "./courriels/rappels";

/** La suspension d'un compte sur signalement (Y47). */
export type Suspension = { genre: "suspension"; motif: string; depuis: string };

export type Courriel =
  | { genre: "code_connexion"; code: string }
  | { genre: "code_suppression"; code: string }
  | { genre: "nouvel_appareil"; appareil: string; plateforme: string; quand: string }
  | Suspension
  | Rappel;

export interface Redige {
  subject: string;
  text: string;
  html: string;
}

const PLATEFORMES: Record<string, string> = { macos: "Mac", windows: "Windows", ios: "iPhone" };

/** Une date fixe en UTC, écrite sans dépendre des données de locale. */
function quandLisible(iso: string): string {
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

/** L'heure en HTML : « 22 décembre 2026, 10:01 UTC ». */
function quandHtml(iso: string, langue: Langue): string {
  return `${dateHtml(iso, langue)}, ${iso.slice(11, 16)}\u00a0UTC`;
}

export function rediger(c: Courriel, langue: Langue): Redige {
  switch (c.genre) {
    case "rappel_j30":
    case "rappel_j7":
    case "copie_effacee":
      return redigerRappel(c, langue);
  }
  const { subject, text } = redigerTexte(c, langue);
  return { subject, text, html: redigerHtml(c, langue) };
}

type CourrielCompte = Exclude<Courriel, Rappel>;

function redigerHtml(c: CourrielCompte, langue: Langue): string {
  const plateforme = (p: string) => echapper(PLATEFORMES[p] ?? p);
  if (langue === "en") {
    switch (c.genre) {
      case "code_connexion":
        return page({
          langue,
          titre: "Your sign-in code",
          apercu: "It works once, for 10 minutes.",
          corps:
            para("To sign in to Booklibre sync, type this code in the app:", false, "0 0 8px") +
            blocCode(c.code) +
            para("It works once, for 10 minutes. Never share it.") +
            para("If you did not ask for it, ignore this message: nobody can sign in without this code.", true, "0"),
          pourquoi: "You get this message because a sign-in code was requested for this address.",
        });
      case "code_suppression":
        return page({
          langue,
          titre: "Confirm the deletion of your account",
          apercu: "It works once, for 10 minutes.",
          corps:
            para("Someone signed in to your Booklibre account asked to delete it. Your code to confirm:", false, "0 0 8px") +
            blocCode(c.code) +
            para("It works once, for 10 minutes. Once confirmed, the copy on the server is erased; nothing on your devices is touched.") +
            para("If you did not ask for it, ignore this message and sign out all devices from the app.", true, "0"),
          pourquoi: "You get this message because the deletion of your Booklibre account was requested.",
        });
      case "nouvel_appareil":
        return page({
          langue,
          titre: "A new device signed in",
          apercu: echapper(`${c.appareil} signed in to your Booklibre account.`),
          corps:
            para("A new device signed in to your Booklibre account:", false, "0 0 8px") +
            lignes([{ gauche: `<strong><bdi>${echapper(c.appareil)}</bdi></strong>`, droite: plateforme(c.plateforme) }]) +
            para(`Signed in on ${quandHtml(c.quand, langue)}.`, true) +
            para("If it was you, there is nothing to do.", false, "0 0 8px") +
            para("If not, open Booklibre, Sync, and sign out all devices.", false, "0"),
          pourquoi: "You get this message each time a new device signs in to your Booklibre account.",
        });
      case "suspension":
        return page({
          langue,
          titre: "Sync is suspended on your account",
          apercu: "Your devices keep their albums.",
          corps:
            para(`We suspended sync on your Booklibre account on ${dateHtml(c.depuis, langue)}. The reason:`) +
            para(`<strong><bdi>${echapper(c.motif)}</bdi></strong>`) +
            para("Your devices keep their albums, and the app still works without sync. The copy on our servers is not erased, but no device can reach it.") +
            para("If you think this is a mistake, write to security@booklibre.app and explain why. A person will read it.", false, "0"),
          pourquoi: "You get this message because sync was suspended on your Booklibre account.",
        });
    }
  }
  switch (c.genre) {
    case "code_connexion":
      return page({
        langue,
        titre: "Votre code de connexion",
        apercu: "Il sert une fois, pendant 10 minutes.",
        corps:
          para("Pour vous connecter à la synchronisation Booklibre, tapez ce code dans l’app&nbsp;:", false, "0 0 8px") +
          blocCode(c.code) +
          para("Il sert une fois, pendant 10 minutes. Ne le donnez à personne.") +
          para("Si vous n’avez rien demandé, ignorez ce message&nbsp;: personne ne peut se connecter sans ce code.", true, "0"),
        pourquoi: "Vous recevez ce message parce qu’un code de connexion a été demandé pour cette adresse.",
      });
    case "code_suppression":
      return page({
        langue,
        titre: "Confirmer la suppression de votre compte",
        apercu: "Il sert une fois, pendant 10 minutes.",
        corps:
          para("Une personne connectée à votre compte Booklibre a demandé à le supprimer. Votre code pour confirmer&nbsp;:", false, "0 0 8px") +
          blocCode(c.code) +
          para("Il sert une fois, pendant 10 minutes. Une fois confirmé, la copie du serveur est effacée&nbsp;; rien n’est touché sur vos appareils.") +
          para("Si vous n’avez rien demandé, ignorez ce message et déconnectez tous les appareils depuis l’app.", true, "0"),
        pourquoi: "Vous recevez ce message parce que la suppression de votre compte Booklibre a été demandée.",
      });
    case "nouvel_appareil":
      return page({
        langue,
        titre: "Un nouvel appareil s’est connecté",
        apercu: echapper(`${c.appareil} s’est connecté à votre compte Booklibre.`),
        corps:
          para("Un nouvel appareil s’est connecté à votre compte Booklibre&nbsp;:", false, "0 0 8px") +
          lignes([{ gauche: `<strong><bdi>${echapper(c.appareil)}</bdi></strong>`, droite: plateforme(c.plateforme) }]) +
          para(`Connecté le ${quandHtml(c.quand, langue)}.`, true) +
          para("Si c’était vous, il n’y a rien à faire.", false, "0 0 8px") +
          para("Sinon, ouvrez Booklibre, Synchronisation, et déconnectez tous les appareils.", false, "0"),
        pourquoi: "Vous recevez ce message à chaque nouvel appareil connecté à votre compte Booklibre.",
      });
    case "suspension":
      return page({
        langue,
        titre: "La synchronisation de votre compte est suspendue",
        apercu: "Vos appareils gardent leurs albums.",
        corps:
          para(`Nous avons suspendu la synchronisation de votre compte Booklibre le ${dateHtml(c.depuis, langue)}. Le motif&nbsp;:`) +
          para(`<strong><bdi>${echapper(c.motif)}</bdi></strong>`) +
          para("Vos appareils gardent leurs albums, et l’app marche toujours sans synchronisation. La copie de nos serveurs n’est pas effacée, mais aucun appareil ne peut l’atteindre.") +
          para("Si vous pensez que c’est une erreur, écrivez à security@booklibre.app en expliquant pourquoi. Une personne vous lira.", false, "0"),
        pourquoi: "Vous recevez ce message parce que la synchronisation de votre compte Booklibre a été suspendue.",
      });
  }
}

function redigerTexte(c: CourrielCompte, langue: Langue): { subject: string; text: string } {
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
            `    ${nettoyer(c.appareil)} (${nettoyer(PLATEFORMES[c.plateforme] ?? c.plateforme)}), ${quandLisible(c.quand)}\n\n` +
            `If it was you, there is nothing to do.\n` +
            `If not, open Booklibre, Sync, and sign out all devices.\n\n` +
            `Booklibre\n`,
        };
      case "suspension":
        return {
          subject: "Sync is suspended on your Booklibre account",
          text:
            `We suspended sync on your Booklibre account on ${dateLongue(c.depuis, langue)}. The reason:\n\n` +
            `    ${nettoyer(c.motif)}\n\n` +
            `Your devices keep their albums, and the app still works without sync. The copy on our servers is not erased, ` +
            `but no device can reach it.\n\n` +
            `If you think this is a mistake, write to security@booklibre.app and explain why. A person will read it.\n\n` +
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
          `    ${nettoyer(c.appareil)} (${nettoyer(PLATEFORMES[c.plateforme] ?? c.plateforme)}), ${quandLisible(c.quand)}\n\n` +
          `Si c'était vous, il n'y a rien à faire.\n` +
          `Sinon, ouvrez Booklibre, Synchronisation, et déconnectez tous les appareils.\n\n` +
          `Booklibre\n`,
      };
    case "suspension":
      return {
        subject: "La synchronisation de votre compte Booklibre est suspendue",
        text:
          `Nous avons suspendu la synchronisation de votre compte Booklibre le ${dateLongue(c.depuis, langue)}. Le motif :\n\n` +
          `    ${nettoyer(c.motif)}\n\n` +
          `Vos appareils gardent leurs albums, et l'app marche toujours sans synchronisation. La copie de nos serveurs ` +
          `n'est pas effacée, mais aucun appareil ne peut l'atteindre.\n\n` +
          `Si vous pensez que c'est une erreur, écrivez à security@booklibre.app en expliquant pourquoi. Une personne vous lira.\n\n` +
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

/** `code` : celui de Cloudflare (`E_…`), ou « exception ». */
export type IssueEnvoi = { ok: true } | { ok: false; code: string };

/** Envoie un e-mail en texte et HTML ; ne lève jamais, rend son issue (les
 *  rappels du cycle en dépendent, Y46). Au sandbox, le sujet
 *  le dit. Le rendu attend le tour suivant de la boucle : il se fait dans
 *  `ctx.waitUntil`, après la réponse, jamais sur son chemin (Y7). */
export async function envoyer(e: Envoi, a: string, c: Courriel, langue: Langue): Promise<IssueEnvoi> {
  try {
    await scheduler.wait(0);
    const { subject, text, html } = rediger(c, langue);
    await e.binding.send({ from: e.de, to: a, subject: e.mode === "sandbox" ? `[sandbox] ${subject}` : subject, text, html });
    return { ok: true };
  } catch (err) {
    const brut = typeof err === "object" && err !== null && "code" in err && typeof err.code === "string" ? err.code : "exception";
    const code = /^[A-Z_]{1,64}$/.test(brut) ? brut : "exception";
    e.journal(JSON.stringify({ evt: "email_echoue", genre: c.genre, code }));
    return { ok: false, code };
  }
}

/** Les alertes qui ne sont pas un plafond (Y31). */
const ALERTES_ECART: Record<string, string> = {
  ecart_stockage:
    "La réconciliation du jour a trouvé un écart entre D1 et R2 (compteur de quota ≠ somme des lignes, objet sans ligne, ligne sans objet ou taille différente). Le journal du cron donne les nombres ; rien n'a été corrigé.\n",
  rappel_en_echec:
    "Un e-mail du cycle de vie (rappel, copie effacée ou suspension) a échoué quatre jours de suite. Il ne repartira pas seul, et sans rappel parti rien ne s'efface. `node scripts/compte.mjs bloques` donne les comptes, `relancer` leur redonne des essais.\n",
  rappel_incertain:
    "Un e-mail du cycle de vie a été pris et jamais rendu : il est peut-être parti. Il ne repart pas seul. `node scripts/compte.mjs bloques` donne le compte.\n",
  quota_envoi: "Cloudflare a refusé un e-mail du cycle de vie : quota d'envoi du compte atteint. Le reste attend demain, sans avancer aucune échéance.\n",
  purge_interrompue:
    "PURGE_ENABLED est faux alors qu'un effacement de copie est commencé : le compte ne peut plus synchroniser (503) tant qu'il n'est pas fini.\n",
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
