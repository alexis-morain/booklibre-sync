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
  /** Le bucket des photos, juridiction `eu` (Y25). */
  PHOTOS?: R2Bucket;
  /** Le compte Cloudflare et le bucket, pour l'API S3 des URL présignées. */
  R2_ACCOUNT_ID?: unknown;
  R2_BUCKET?: unknown;
  /** Le jeton R2 limité au bucket de l'environnement (secrets). */
  R2_ACCESS_KEY_ID?: unknown;
  R2_SECRET_ACCESS_KEY?: unknown;
  /** "true" ou "false" : coupe tout effacement du cycle à six mois (Y46). */
  PURGE_ENABLED?: unknown;
  /** Les e-mails par jour UTC : ceux que l'on demande (codes, nouvel
   *  appareil), et ceux du cycle de vie. */
  EMAILS_PAR_JOUR?: unknown;
  RAPPELS_PAR_JOUR?: unknown;
  /** L'origine publique du Worker, pour le lien « Garder ma copie » (Y64). */
  ADRESSE_PUBLIQUE?: unknown;
}

export type Mode = "sandbox" | "reel";

export interface Config {
  mode: Mode;
  poivre: string;
  conditionsVersion: string;
  expediteur: string;
  alerteDestinataire: string | null;
  email: SendEmail;
  photos: R2Bucket;
  r2: ConfigR2;
  purgeActive: boolean;
  emailsParJour: number;
  rappelsParJour: number;
  adressePublique: string;
}

export interface ConfigR2 {
  accountId: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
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
  /** Échecs de vérification par e-mail et par heure. */
  echecsParEmailHeure: 10,
  /** Vérifications par IP et par heure. */
  verificationsParIpHeure: 30,
  /** Créations de compte. */
  comptesParIpJour: 3,
  comptesGlobalJour: 200,
} as const;

/** Le quota du compte Cloudflare : 200 e-mails par jour, partagés avec le
 *  relais et entre sandbox et réel. Un environnement qui en demanderait plus
 *  de 170 à lui seul ne démarre pas. */
export const EMAILS_TOTAL_MAX = 170;

/** Le cycle de vie d'une copie serveur (Y46, Y52), en jours. */
export const CYCLE = {
  /** Sans synchronisation : l'effacement, le rappel 30 jours avant, le dernier
   *  7 jours avant. */
  effacementJ: 180,
  avantJ30: 30,
  avantJ7: 7,
  /** Un compte vidé et sans connexion est supprimé après. */
  compteVideJ: 30,
  /** Comptes traités par passage, pour chaque geste. */
  comptesParPassage: 50,
  /** Un premier envoi, puis trois jours de réessais, puis l'alerte. */
  essaisEnvoi: 4,
  /** Entre deux essais : un par jour, quel que soit le cron. */
  entreEssaisS: 20 * 3600,
  /** Le bail d'un effacement : plus que les 15 minutes d'un cron. */
  bailPurgeS: 20 * 60,
  /** Les albums nommés dans un rappel, le reste sur la dernière ligne. */
  albumsParRappel: 20,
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

/** Les photos (§2 de la note S-s0, Y29 à Y36). Octets en puissances de dix,
 *  comme on les annonce : 5 Go, 100 Mo, 500 Go. */
export const PHOTOS = {
  /** Le quota d'un compte : utilisé + réservé. */
  quotaCompte: 5_000_000_000,
  /** Le plafond global au lancement (Y33) : 503 au-delà, alerte à 80 %. */
  plafondGlobal: 500_000_000_000,
  /** Une photo (Y36). */
  tailleMax: 100_000_000,
  /** Un lot de `begin` et de `commit`. */
  lotBegin: 100,
  lotCommit: 100,
  /** Un lot de `urls`. */
  lotUrls: 50,
  /** Photos annoncées par heure et par compte (Y34). */
  annonceesHeure: 600,
  /** URL GET signées par heure et par compte (Y34). */
  urlsHeure: 2000,
  /** La réservation d'un envoi (Y32). */
  reservationS: 2 * 3600,
  /** Le bail d'un `commit` sur un envoi : bien plus que la vérification de
   *  100 Mo, et il ne rallonge jamais une réservation de plus que lui. */
  bailCommitS: 15 * 60,
  /** L'URL PUT (Y28) et les URL GET (§2). */
  urlPutS: 30 * 60,
  urlGetS: 15 * 60,
  /** Ce qu'un `commit` relit au plus en une requête : le reste du lot est
   *  rendu `deferred`, à renvoyer. Borne le temps et le CPU d'une requête. */
  octetsParCommit: 500_000_000,
  /** Un objet provisoire plus vieux est un orphelin (Y32). */
  orphelinS: 3 * 3600,
  /** Les opérations R2 (listes et suppressions) d'un passage de cron : sous
   *  la limite de sous-requêtes d'une invocation, le reste au passage suivant. */
  operationsR2ParPassage: 300,
  /** Les pages de 1 000 clés que la réconciliation du jour lit au plus. */
  pagesReconciliation: 100,
  /** Les envois expirés relâchés par passage du cron. */
  expiresParPassage: 200,
} as const;

/** Les albums (§2 de la note S-s0, Y37 à Y44). */
export const ALBUMS = {
  /** Les schémas d'`album.json` acceptés, bornes comprises. Le 7 n'a été porté
   *  par aucune version publiée de l'app. À chaque montée côté app
   *  (`model::SCHEMA`) : relever `schemaMax` et déployer **avant** la version de
   *  l'app qui l'écrit, et garder `schemaMin` tant que des appareils l'écrivent. */
  schemaMin: 8,
  schemaMax: 8,
  /** Le corps d'un envoi d'album (Y37) ; sa taille compte dans les 5 Go. */
  octetsMax: 8_000_000,
  refsMax: 2000,
  /** Albums vivants par compte (Y43). */
  parCompte: 200,
  /** Écritures (PUT, écart, suppression) par heure et par compte (Y43). */
  ecrituresHeure: 60,
  /** Versions gardées par album, la courante comprise (Y41). */
  versionsGardees: 100,
  /** Une version remplacée ou écartée vit 30 jours (Y41, Y42) ; une photo
   *  que plus rien ne cite, 30 jours aussi (Y44). */
  gardeJ: 30,
  /** Le titre recopié dans la liste ; le titre entier reste dans l'album. */
  titreListe: 300,
  /** Versions purgées et photos ramassées par passage du cron du jour. */
  purgesParPassage: 500,
  ramassagesParPassage: 1000,
  /** Un objet d'album sans ligne (l'écriture qui a perdu, Y39) se ramasse
   *  après ce délai : une écriture en vol dépose avant d'écrire sa ligne. */
  orphelinS: 3600,
} as const;

const EMAIL_DU_DOMAINE = /^[a-z0-9.-]{1,64}@booklibre\.app$/;

/** Où un lien d'e-mail peut mener : au réel, le domaine de Booklibre seul. */
const ADRESSES: Record<Mode, RegExp> = {
  sandbox: /^https:\/\/booklibre-sync-sandbox\.[a-z0-9-]+\.workers\.dev$/,
  reel: /^https:\/\/(?:[a-z0-9-]+\.)?booklibre\.app$/,
};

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
  const photos = env.PHOTOS && typeof env.PHOTOS.get === "function" ? env.PHOTOS : null;
  const r2 = lireR2(env);
  const purgeActive = env.PURGE_ENABLED === "true" ? true : env.PURGE_ENABLED === "false" ? false : null;
  const parJour = (v: unknown) => (typeof v === "string" && /^[1-9][0-9]{0,3}$/.test(v) ? Number(v) : null);
  const emailsParJour = parJour(env.EMAILS_PAR_JOUR);
  const rappelsParJour = parJour(env.RAPPELS_PAR_JOUR);
  const adressePublique = typeof env.ADRESSE_PUBLIQUE === "string" && ADRESSES[mode ?? "reel"].test(env.ADRESSE_PUBLIQUE) ? env.ADRESSE_PUBLIQUE : null;
  if (purgeActive === null || !emailsParJour || !rappelsParJour || emailsParJour + rappelsParJour > EMAILS_TOTAL_MAX || !adressePublique) return null;
  if (!mode || !poivre || !conditionsVersion || !expediteur || alerteDestinataire === undefined || !email || !env.DB || !photos || !r2) return null;
  // Le bucket nommé suit l'environnement : le sandbox ne signe jamais vers le réel (Y20).
  if (r2.bucket !== `booklibre-sync-${mode}`) return null;
  return { mode, poivre, conditionsVersion, expediteur, alerteDestinataire, email, photos, r2, purgeActive, emailsParJour, rappelsParJour, adressePublique };
}

function lireR2(env: Env): ConfigR2 | null {
  const chaine = (v: unknown, motif: RegExp) => (typeof v === "string" && motif.test(v) ? v : null);
  const accountId = chaine(env.R2_ACCOUNT_ID, /^[0-9a-f]{32}$/);
  const bucket = chaine(env.R2_BUCKET, /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/);
  const accessKeyId = chaine(env.R2_ACCESS_KEY_ID, /^[0-9a-f]{32}$/);
  const secretAccessKey = chaine(env.R2_SECRET_ACCESS_KEY, /^[0-9a-f]{64}$/);
  return accountId && bucket && accessKeyId && secretAccessKey ? { accountId, bucket, accessKeyId, secretAccessKey } : null;
}
