# booklibre-sync

Serveur de synchronisation optionnel de Booklibre : un Worker Cloudflare, une base D1.
Dépôt **public** (GPL-3.0-or-later). Contrat : note de décision S-s0 (conditions `Y`),
dans la gestion (`~/Documents/08_IA/02_Outputs/Booklibre/plans/2026-12-22-note-decision-sync.md`).
Modèle de code : `~/Developer/booklibre-relais` (privé), qu'on ne modifie pas d'ici.

## Où on en est

S-s2 : le compte (e-mail + code, sessions, suppression). Rien n'est déployé ni créé
chez Cloudflare : les `database_id` de `wrangler.toml` sont à zéro jusqu'au geste Y62.
Photos (S-s3), albums (S-s4), cycle de vie à six mois et pages (S-s5) restent à faire ;
`ETAPES_EFFACEMENT` (`src/compte.ts`) attend l'effacement R2.

## Les modules

- `src/routes.ts` : les huit routes, le contrôle de cohérence (503 sans configuration
  entière), une ligne de journal par requête (route et statut, rien d'autre).
- `src/compte.ts` : défis (codes), essais, sessions, effacement d'un compte.
- `src/plafonds.ts` : compteurs D1 atomiques (UPSERT … RETURNING), rendus au refus.
- `src/ident.ts` : aléa, HMAC, jetons `bls1_`, IP comptée (/64), clés salées du jour.
- `src/entrees.ts` : e-mail normalisé, nom d'appareil, plateforme, langue.
- `src/courriels.ts` : les e-mails, FR et EN, en texte et HTML (multipart), sans lien dans
  les codes ; `src/courriels/gabarit.ts` (coquille HTML, échappement, dates),
  `src/courriels/rappels.ts` (J-30, J-7, copie effacée : prêts, pas branchés).
  Aperçu : `npm run apercu-courriels` (dossier `apercus/`, ignoré).
- `src/config.ts` : variables lues strictement, plafonds et durées en constantes.
- `src/crons.ts` : purges du jour et effacements en attente.

## Le gate

`npm run check; echo "code=$?"` : `tsc --noEmit`, Vitest (workerd, D1 locale), puis
`scripts/scan-secrets.mjs` (jetons `bls1_`, valeurs de `.dev.vars` et du `.env` de
gestion, dans `git ls-files` ; `.dev.vars` doit être ignoré). Un fichier neuf se
`git add` avant le gate. CI : `.github/workflows/check.yml`, sur chaque PR.

## Secrets

Un seul, `CODE_PEPPER`, par `node scripts/poser-secrets.mjs dev-vars|sandbox|reel` :
chaque pose en tire un neuf, jamais affiché. Les codes, les clés des compteurs et la
trace des comptes effacés en dérivent par HMAC étiqueté.

## Pièges

- `performance.now()` ne bouge qu'aux entrées-sorties dans workerd : un test de temps y
  est une borne large ; la mesure Y7 se fait en HTTP contre `wrangler dev`.
- `wrangler dev` affiche l'adresse et le sujet (donc le code) de chaque e-mail simulé :
  c'est wrangler, pas le Worker. Ne pas coller cette sortie.
- `cf-connecting-ip` passe tel quel en `wrangler dev`.
- `new Headers` retire les espaces de bord d'une valeur : `Bearer <jeton> ` passe.
- Un code qui sert sort d'abord (`used = 1`), puis la création de compte se compte :
  sinon une course de vérifications prend plusieurs places du plafond.
- Un fichier source ne porte jamais un caractère bidi ou invisible en clair : l'écrire
  en échappement `\uXXXX`.
