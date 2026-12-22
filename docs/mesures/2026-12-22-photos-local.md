# Les photos en local (S-s3, 22/12)

`npm run check` : 134 tests verts (dont 66 du compte), scan des secrets à zéro.
`wrangler deploy --dry-run --env sandbox|reel` : 72,9 Kio, liaison `PHOTOS` sur le
bucket de l'environnement en juridiction `eu`. Rien n'est déployé.

## Le parcours (`test/parcours-photos.test.ts`)

Le bucket est celui de miniflare ; la copie S3 passe par un faux S3 qui exige une requête
signée vers `<compte>.eu.r2.cloudflarestorage.com` et applique `x-amz-copy-source-if-match`.
Un PUT présigné se simule en relisant l'URL (hôte, bucket, `X-Amz-Expires=1800`, en-têtes
signés `content-length;content-type;host`) puis en écrivant à la clé qu'elle désigne.

1. `begin` de 20 photos (JPEG et HEIC mêlés, 20 à 39 Ko) : 20 envois, la somme réservée.
2. Coupure : 12 PUT complets, un treizième tronqué, sept jamais partis. `commit` des
   treize : douze `ready`, la tronquée `rejected` (`size_mismatch`), supprimée, rendue.
3. Reprise 20 min plus tard, même lot : douze `present`, les sept mêmes `upload_id`
   (URL neuves, réservation rallongée, jamais comptée deux fois), un envoi neuf pour la
   tronquée. Huit PUT, `commit` : tout `ready`, 20 objets sous `a/<compte>/p/`, `u/` vide,
   quota utilisé = somme exacte, réservé = 0.
4. Un lot de 2 × 100 Mo au-delà du quota : `507 quota_exceeded`, place restante donnée,
   rien de réservé.
5. Redescente depuis un second appareil du même compte : 20 GET présignés de 15 min,
   octets identiques.

## Ce qui reste à mesurer ou à poser

- **Y28** : ce que R2 applique d'un `content-length` signé, par
  `scripts/mesure-presigne.mjs` contre le sandbox (écrit, pas exécuté).
- **Y32** : la règle de cycle de vie d'un jour sur `u/` (commande dans le README).
- **Y35** : l'alerte de facturation Cloudflare, avant le premier octet réel.
- **Y36** : 100 Mo par photo n'est pas confirmé contre les huit RAW de référence : ils ne
  sont plus sur ce Mac et leurs tailles une à une ne sont pas relevées (269 Mo à huit,
  `booklibre/docs/mesures/2026-09-03-le-raw.json`).
- Y25 relevé le 22/12 : r2.dev coupé, aucun domaine, aucune règle CORS, seule règle de
  cycle de vie celle des multipart par défaut, sur les deux buckets.
