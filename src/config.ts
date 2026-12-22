// La configuration du Worker et ses constantes. Une variable absente ou mal
// formée ne se remplace jamais par un défaut : le Worker rend 503 (Y20).

export interface Env {
  DB: D1Database;
  MODE?: unknown;
  CONDITIONS_VERSION?: unknown;
  EXPEDITEUR?: unknown;
  ALERTE_DESTINATAIRE?: unknown;
  /** Le seul secret, posé par `wrangler secret put` (Y11, Y21). */
  CODE_PEPPER?: unknown;
  /** Le binding `send_email` propre au Worker sync (Y22). */
  EMAIL?: SendEmail;
}

export type Mode = "sandbox" | "reel";

export interface Config {
  mode: Mode;
  poivre: string;
  conditionsVersion: string;
  expediteur: string;
  alerteDestinataire: string | null;
  email: SendEmail;
}

/** Les plafonds de départ du §2 de la note S-s0 : des valeurs de départ, pas
 *  des mesures (§4, point 10). */
export const PLAFONDS = {
  /** `start` par e-mail : une par minute, cinq par heure, dix par jour. */
  startParEmailSecondes: 60,
  startParEmailHeure: 5,
  startParEmailJour: 10,
  /** `start` par IP hachée (/64 en IPv6). */
  startParIpHeure: 10,
  startParIpJour: 30,
  /** Tous les e-mails envoyés (codes et nouveaux appareils), par jour UTC. */
  emailsGlobalJour: 3000,
  /** Échecs de vérification par e-mail et par heure. */
  echecsParEmailHeure: 10,
  /** Vérifications par IP et par heure. */
  verificationsParIpHeure: 30,
  /** Créations de compte. */
  comptesParIpJour: 3,
  comptesGlobalJour: 200,
} as const;

/** Le seuil d'alerte d'un plafond global (Y9). */
export const SEUIL_ALERTE = 0.8;

export const CODE_DUREE_S = 10 * 60;
export const CODE_ESSAIS = 5;
export const SESSION_GLISSANTE_J = 90;
export const SESSION_ABSOLUE_J = 365;
/** Au-delà, la plus ancienne session du compte tombe. */
export const SESSIONS_PAR_COMPTE = 20;
export const COMPTEURS_GARDES_H = 48;
/** Un défi expiré s'efface au cron suivant : l'e-mail en clair d'une
 *  adresse sans compte ne reste pas plus d'un jour après son expiration. */
export const DEFIS_GARDES_H = 0;
export const SUPPRESSIONS_GARDEES_J = 365;
/** Comptes effacés par passage du cron. */
export const EFFACEMENTS_PAR_PASSAGE = 50;

const EMAIL_DU_DOMAINE = /^[a-z0-9.-]{1,64}@booklibre\.app$/;

/** Lit et vérifie toute la configuration, ou rend null. */
export function lireConfig(env: Env): Config | null {
  const mode = env.MODE === "sandbox" || env.MODE === "reel" ? env.MODE : null;
  const poivre = typeof env.CODE_PEPPER === "string" && /^[A-Za-z0-9_-]{32,}$/.test(env.CODE_PEPPER) ? env.CODE_PEPPER : null;
  const conditionsVersion =
    typeof env.CONDITIONS_VERSION === "string" && /^\d{4}-\d{2}-\d{2}$/.test(env.CONDITIONS_VERSION) ? env.CONDITIONS_VERSION : null;
  const expediteur = typeof env.EXPEDITEUR === "string" && EMAIL_DU_DOMAINE.test(env.EXPEDITEUR) ? env.EXPEDITEUR : null;
  const alerte = env.ALERTE_DESTINATAIRE;
  const alerteDestinataire = alerte === undefined ? null : typeof alerte === "string" && EMAIL_DU_DOMAINE.test(alerte) ? alerte : undefined;
  const email = env.EMAIL && typeof env.EMAIL.send === "function" ? env.EMAIL : null;
  if (!mode || !poivre || !conditionsVersion || !expediteur || alerteDestinataire === undefined || !email || !env.DB) return null;
  return { mode, poivre, conditionsVersion, expediteur, alerteDestinataire, email };
}
