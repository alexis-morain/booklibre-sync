# Photos vers R2, au sandbox (23/12/2026)

Worker `booklibre-sync-sandbox`, `main` à `801418a`, clé R2 limitée au bucket. Compte
jetable inséré en D1, puis effacé ; deux photos fictives (300 004 et 5 004 octets).

| Cas | Résultat |
| --- | --- |
| PUT conforme | 200 |
| PUT avec un autre `content-type` que le signé | 403 `SignatureDoesNotMatch` |
| PUT de 9 000 octets de plus que la taille signée | connexion coupée, trois essais sur trois, sans réponse HTTP |
| PUT de la bonne taille, un octet altéré | 200 par R2, puis `rejected` / `hash_mismatch` au `commit` |
| `commit` conforme, puis relecture par l'URL signée | `ready`, octets identiques |
| Quota après coup | 300 004 octets, 1 photo, rien de réservé |

Le cas de la taille dépassée n'a pas de statut : on sait que l'envoi n'aboutit pas, pas
pourquoi. Le Worker ne s'y fie pas, `commit` revérifie taille et empreinte.

Non mesuré : `scripts/mesure-presigne.mjs` (il lui faut la clé dans l'environnement, elle
n'existe que dans le Worker), une vraie photo, un gros fichier, un réseau mobile.
