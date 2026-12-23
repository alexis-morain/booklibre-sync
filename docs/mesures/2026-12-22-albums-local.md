# Les albums en local (S-s4, 22/12)

`npm run check` : 187 tests verts (25 des albums, un parcours), scan des secrets à zéro.
`wrangler deploy --dry-run --env sandbox|reel` : 122,5 Kio (31,6 Kio gzip). Rien n'est
déployé ; la migration `0003_albums.sql` n'est appliquée qu'à la D1 locale.

## Les tests (`test/albums.test.ts`, `test/parcours-albums.test.ts`)

Un test par condition, Y37 à Y44, plus Y19 (l'album d'un autre compte), la suppression
d'un album, l'effacement du compte et le journal. Deux écritures simultanées : en
`Promise.all` (cinq tours, puis deux créations), et sous une barrière posée sur le dépôt
R2 qui force les deux à passer tous les contrôles et à déposer leur objet avant le batch :
un seul `UPDATE … WHERE version = ?` gagne, l'autre rend 412 avec l'appareil et l'heure du
gagnant, son objet s'efface. Retirer la condition `version` du `UPDATE` fait tomber ces
deux tests (essayé). Délais : version remplacée gardée au 30e jour moins une minute,
purgée passé ; photo jamais citée ramassée au 30e jour, photo citée par une version
purgée ramassée 30 jours après la purge, photo de la courante jamais ; objet d'une
écriture perdante ramassé par le cron du jour passé une heure.

## Le parcours HTTP contre `wrangler dev` (`scripts/parcours-albums-local.mjs`)

D1 locale migrée (0001 à 0003), deux photos posées en base (le pipeline présigné ne tourne
pas sous `wrangler dev`), deux sessions du même compte (Mac, iPhone). Sortie :

```
PUT sans précondition                            428
PUT photo manquante                              409
PUT root refusé                                  400
1. Mac crée (If-None-Match: *)                   201 etag "1"
2. iPhone liste                                  200 albums=1 version=1 appareil=Mac d'essai
3. iPhone modifie (If-Match 1)                   200 etag "2"
4. Mac modifie (If-Match 1, périmé)              412 current=2 iPhone d'essai ios
5. choix : garder le serveur, local écarté       201
6. version écartée relue                         200 etag "3" state=discarded titre=Corse Mac
7. versions                                      200 3:discarded,2:current,1:replaced
8. deux écritures simultanées sur la 2           200 / 412
9. suppression sans If-Match                     428
10. suppression (If-Match 4)                     204
11. liste après suppression                      200 albums=0 supprimés=1
12. lecture après suppression                    404
13. quota                                        200 used_bytes=1713
```
