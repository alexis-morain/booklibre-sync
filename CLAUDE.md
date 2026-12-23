# booklibre-sync

Serveur de synchronisation optionnel de Booklibre : un Worker Cloudflare, une base D1.
Dépôt **public** (GPL-3.0-or-later). Contrat : note de décision S-s0 (conditions `Y`),
dans la gestion (`~/Documents/08_IA/02_Outputs/Booklibre/plans/2026-12-22-note-decision-sync.md`).
Modèle de code : `~/Developer/booklibre-relais` (privé), qu'on ne modifie pas d'ici.

## Où on en est

S-s2 : le compte (e-mail + code, sessions, suppression), en ligne au sandbox. S-s3 : les
photos (begin → PUT présigné → commit vérifié, GET présignés, quota 5 Go, crons des
orphelins et de la réconciliation, effacement R2 du compte), testées en local, pas
déployées. D1 et buckets R2 `eu` créés le 22/12 (`docs/mesures/2026-12-22-sandbox-en-ligne.md`).
S-s4 : les albums (versions immuables en R2, métadonnées en D1, `If-Match` obligatoire,
412 avec appareil et heure, écart gardé 30 jours, photos ramassées 30 jours après la
dernière version qui les cite), testés en local, pas déployés : migration `0003_albums.sql`
à appliquer au sandbox avant le déploiement. S-s5 : le cycle à six mois
(rappels, « Garder ma copie », effacement, compte vidé, suspension), testé en local,
`PURGE_ENABLED` faux partout : migration `0004_cycle.sql`. Déploiement au réel : S-s6.

## Les modules

- `src/routes.ts` : les dix-huit routes de l'API et la page « Garder ma copie » (`{id}` d'album résolu au motif UUID v4, seule
  la lecture d'un album accepte `?version=n`), le contrôle de cohérence (503 sans configuration
  entière), une ligne de journal par requête (route et statut, rien d'autre).
- `src/compte.ts` : défis (codes), essais, sessions, effacement d'un compte.
- `src/plafonds.ts` : compteurs D1 atomiques (UPSERT … RETURNING), rendus au refus.
- `src/ident.ts` : aléa, HMAC, jetons `bls1_`, IP comptée (/64), clés salées du jour.
- `src/entrees.ts` : e-mail normalisé, nom d'appareil, plateforme, langue.
- `src/courriels.ts` : les e-mails, FR et EN, en texte et HTML (multipart), sans lien dans
  les codes ; `src/courriels/gabarit.ts` (coquille HTML, échappement, dates),
  `src/courriels/rappels.ts` (J-30, J-7, copie effacée).
  Aperçu : `npm run apercu-courriels` (dossier `apercus/`, ignoré).
- `src/config.ts` : variables lues strictement, plafonds et durées en constantes.
- `src/photos.ts` : `begin`, `commit`, `urls`, `quota` ; réservation en un UPDATE.
- `src/stockage.ts` : clés construites (Y27), URL présignées et copie S3 (`aws4fetch`).
- `src/signatures.ts` : liste blanche des formats, relevée dans le moteur (source en tête).
- `src/albums.ts` : enveloppe (Y37, Y38), écriture en un batch dont la première
  instruction porte toutes les conditions (Y39 à Y43), écart (Q17), suppression, purge
  des versions et ramassage des photos (`refs_n`, `liberee_le`, Y44).
- `src/cycle.ts` : six mois sans synchronisation (Y45, Y46, Y52, Y64). Toute écriture de
  `last_sync_at` passe par `synchronise`, qui réarme les rappels (`src/rearme.ts`).
- `src/page-garde.ts` : la page « Garder ma copie », sans script, GET sans effet.
- `src/gestion.ts` : le SQL de `scripts/compte.mjs` (voir, geler, degeler, bloques,
  relancer), aucune route ne l'appelle.
- `src/crons.ts` : 15 min (expirés, orphelins `u/`, effacements) ; 03:00 (purges,
  effacements, albums, réconciliation D1 ↔ R2 photos et albums, comptes de références).

## Le gate

`npm run check; echo "code=$?"` : `tsc --noEmit`, Vitest (workerd, D1 locale), puis
`scripts/scan-secrets.mjs` (jetons `bls1_`, valeurs de `.dev.vars` et du `.env` de
gestion, dans `git ls-files` ; `.dev.vars` doit être ignoré). Un fichier neuf se
`git add` avant le gate. CI : `.github/workflows/check.yml`, sur chaque PR.

## Secrets

`CODE_PEPPER`, par `node scripts/poser-secrets.mjs dev-vars|sandbox|reel` : chaque pose
en tire un neuf, jamais affiché. Les codes, les clés des compteurs et la trace des comptes
effacés en dérivent par HMAC étiqueté. `R2_ACCESS_KEY_ID` et `R2_SECRET_ACCESS_KEY` (jeton
R2 limité au bucket de l'environnement) par la même commande suivie de `--r2`, lus dans
l'environnement. `R2_ACCOUNT_ID` et `R2_BUCKET` sont des variables de `wrangler.toml` ;
`R2_BUCKET` doit valoir `booklibre-sync-<MODE>`, sinon 503.

## Pièges

- `performance.now()` ne bouge qu'aux entrées-sorties dans workerd : un test de temps y
  est une borne large ; la mesure Y7 se fait en HTTP contre `wrangler dev`.
- `wrangler dev` affiche l'adresse et le sujet (donc le code) de chaque e-mail simulé :
  c'est wrangler, pas le Worker. Ne pas coller cette sortie.
- `cf-connecting-ip` passe tel quel en `wrangler dev`.
- `new Headers` retire les espaces de bord d'une valeur : `Bearer <jeton> ` passe.
- Un code qui sert sort d'abord (`used = 1`), puis la création de compte se compte :
  sinon une course de vérifications prend plusieurs places du plafond.
- miniflare n'a pas d'API S3 : la copie passe par `deps.transportR2`, simulée dans
  `test/aide.ts` (`fauxS3`) ; un PUT présigné se simule en écrivant dans `env.PHOTOS`.
- La date de dépôt d'un objet R2 local est l'heure réelle, pas l'horloge du banc.
- D1 borne à 100 paramètres liés : les lots passent par `json_each(?)`.
- Un `DigestStream` abandonné rejette `digest` : la promesse se tient d'avance.
- Les instructions d'un batch d'album qui suivent la première ne savent qu'elle a gagné
  que par `albums.jeton` (l'aléa de la clé R2 de l'écriture), relu dans leur `WHERE` ;
  on ne s'appuie pas sur `changes()` d'une instruction précédente.
- L'enveloppe stockée est resérialisée (`JSON.stringify`) : une clé en double vue par
  `JSON.parse` (dernière valeur) ne doit pas atteindre un client qui garderait la première.
- Un fichier source ne porte jamais un caractère bidi ou invisible en clair : l'écrire
  en échappement `\uXXXX`.
