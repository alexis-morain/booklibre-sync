# Parcours local de S-s2 (22/12/2026)

`wrangler dev --env sandbox` (wrangler 4.139.0), D1 locale migrée par
`wrangler d1 migrations apply booklibre-sync-sandbox --env sandbox --local`, poivre
neuf dans `.dev.vars` (`node scripts/poser-secrets.mjs dev-vars`), e-mails simulés :
le simulateur écrit chaque texte dans `.wrangler/tmp/email/…/email-text/*.txt`, où le
script du parcours lit le code. Rien n'est parti chez Cloudflare.

## Le parcours

```
POST /v1/auth/start            202 {"challenge_id":"…"}
POST /v1/auth/verify           200 {"token":"bls1_…","new_account":true}      Mac
POST /v1/auth/start            202                                            (61 s plus tard)
POST /v1/auth/verify           200 {"token":"bls1_…","new_account":false}     iPhone ; e-mail « nouvel appareil »
GET  /v1/sessions              200 deux sessions, Mac courante
POST /v1/sync/touch            200 {"last_sync_at":"…"}
DELETE /v1/sessions            204                                            déconnexion globale depuis l'iPhone
GET  /v1/sessions              200 → 401 {"error":"unauthenticated"}          le Mac est déconnecté
POST /v1/auth/start + verify   202, 200                                       reconnexion du Mac
POST /v1/account/delete/start  202
DELETE /v1/account             202 {"state":"deletion_requested"}
GET  /v1/sessions              401
POST /v1/auth/verify           400 {"error":"invalid_code"}                   défi inconnu
POST /v1/auth/start            400 {"error":"invalid_request"}                e-mail invalide
OPTIONS /v1/auth/start         404 {"error":"not_found"}                      aucun CORS
GET  /v1/inconnue              404 {"error":"not_found"}
```

Après la suppression : la ligne du compte, ses sessions et ses défis sont absents de la
base locale, une ligne dans `suppressions`. Le cron, déclenché par
`/cdn-cgi/handler/scheduled?cron=0+3+*+*+*`, écrit
`{"cron":"0 3 * * *","purges":[0,0,0,0,0],"effaces":0,"reportes":0}`.

## Le journal relu (Y50 en avance)

Les 27 lignes écrites par le Worker sont toutes de la forme
`{"route":"POST /v1/auth/verify","statut":200}` ou `{"route":"inconnue","statut":404}`.
Cherchés et absents : l'adresse du parcours, le domaine `exemple.fr`, le préfixe
`bls1_`, le début de chacun des trois jetons, `127.0.0.1`, les IP passées en
`cf-connecting-ip`.

Piège : en local, **wrangler** (pas le Worker) écrit pour chaque envoi simulé
`From`, `To` et `Subject`, donc l'adresse et le code. Ce n'est pas le journal du Worker
et rien de tel n'existe en ligne ; ne pas coller une sortie de `wrangler dev` dans un
ticket.

## Y7 : temps de réponse de `start`

Trente comptes posés en base locale, puis soixante `start` alternés en HTTP (adresse d'un
compte existant, adresse inconnue), une IP différente pour chacun ; 60 réponses 202.

| Adresse | Médiane | p10 | p90 |
|---|---|---|---|
| Compte existant | 12,34 ms | 9,50 ms | 47,40 ms |
| Inconnue | 13,36 ms | 9,07 ms | 97,37 ms |

L'écart des médianes (1 ms) est dans le bruit de la machine ; c'est attendu, `start` ne
lit jamais la table `accounts` (un test le vérifie dans le code). Les p90 viennent des
écritures de la D1 locale. Dans workerd, sous Vitest, l'horloge ne bouge qu'aux
entrées-sorties : le test de temps y est une borne large, la mesure qui compte est
celle-ci.

Piège : `cf-connecting-ip` passe tel quel en `wrangler dev` (le relais notait l'inverse
en octobre) : les compteurs par IP voient l'en-tête envoyé.
