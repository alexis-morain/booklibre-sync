// Les champs que le client envoie, lus strictement (Y13). Rien de ce qu'il
// envoie n'est cru : chaque champ a sa forme, et tout le reste est refusé.

/** Caractères de contrôle et de format (dont les marques bidi et les
 *  caractères de largeur nulle), moitiés de paire de substitution isolées,
 *  séparateurs de ligne et de paragraphe. */
const INTERDITS = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;

const encodeur = new TextEncoder();

/**
 * L'e-mail normalisé : NFC, espaces de bord retirés, minuscules, 254 octets
 * UTF-8 au plus, sans contrôle ni bidi ni espace intérieur, une seule `@`,
 * une partie locale de 64 octets au plus et un domaine à au moins deux
 * étiquettes. Null sinon.
 */
export function normaliserEmail(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 1024) return null;
  const e = v.normalize("NFC").trim().toLowerCase();
  if (e === "" || encodeur.encode(e).length > 254 || INTERDITS.test(e) || /\s/u.test(e)) return null;
  const parties = e.split("@");
  if (parties.length !== 2) return null;
  const [local, domaine] = parties as [string, string];
  if (local === "" || encodeur.encode(local).length > 64 || /[<>()[\]\\,;:"]/.test(local)) return null;
  if (local.startsWith(".") || local.endsWith(".") || local.includes("..")) return null;
  const etiquettes = domaine.split(".");
  if (etiquettes.length < 2) return null;
  if (!etiquettes.every((t) => /^[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,61}[\p{L}\p{N}])?$/u.test(t))) return null;
  if (!/^\p{L}{2,}$/u.test(etiquettes.at(-1)!) && !/^xn--[a-z0-9-]+$/.test(etiquettes.at(-1)!)) return null;
  return e;
}

/** Le nom d'appareil : NFC, bords retirés, 1 à 64 caractères, sans contrôle
 *  ni bidi. Il entre dans un e-mail en texte brut (Y17), jamais en HTML. */
export function lireAppareil(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 256) return null;
  const n = v.normalize("NFC").trim();
  const longueur = [...n].length;
  return longueur >= 1 && longueur <= 64 && !INTERDITS.test(n) ? n : null;
}

export type Plateforme = "macos" | "windows" | "ios";
export function lirePlateforme(v: unknown): Plateforme | null {
  return v === "macos" || v === "windows" || v === "ios" ? v : null;
}

export type Langue = "fr" | "en";
/** La langue des e-mails : donnée par le client, le français par défaut.
 *  Une valeur inconnue est refusée (null), l'absence vaut `fr`. */
export function lireLangue(v: unknown): Langue | null {
  if (v === undefined) return "fr";
  return v === "fr" || v === "en" ? v : null;
}
