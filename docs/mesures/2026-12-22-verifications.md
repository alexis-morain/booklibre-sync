# Vérifications documentaires de S-s2 (22/12/2026)

Lues le 22/12/2026 sur la documentation officielle de Cloudflare. La date entre
parenthèses est le `dateModified` de la page au moment de la lecture.

## Cloudflare Email Service : limites

Source : <https://developers.cloudflare.com/email-service/platform/limits/> (2026-12-15).

- **Quota quotidien par compte**, sans chiffre publié : « New accounts start with a
  conservative daily quota and scale up over time based on your sending behavior,
  deliverability rates, and account standing. » Au quota, le binding lève
  `E_DAILY_LIMIT_EXCEEDED` ; une hausse se demande dans le tableau de bord
  (Settings > Limits > Request increase). Le chiffre réel du compte d'Alexis n'est
  lisible qu'après l'onboarding du domaine (geste Y61) ; s'il est sous 3 000 par jour,
  c'est lui, pas `PLAFONDS.emailsGlobalJour`, qui borne les envois.
- **Destinataires** : avec un domaine onboardé, n'importe qui sur Workers Paid
  (Alexis l'a depuis le 28/10) ; seulement les adresses vérifiées sur Workers Free.
- 50 destinataires par e-mail, sujet de 998 caractères, 25 Mio par message, 16 Ko
  d'en-têtes ; 30 domaines par zone.
- Les envois vers des adresses de destination vérifiées ne comptent pas dans le quota
  quotidien. Déduction, non écrite dans la page : `alerts@booklibre.app` est une adresse
  de routage, pas une destination vérifiée ; les alertes compteraient donc.
- Des limites de débit et de rafale **par zone** s'appliquent à tous les destinataires,
  vérifiés compris, et peuvent rendre des erreurs de débit sous forte rafale (chiffres
  non publiés).

Source : <https://developers.cloudflare.com/email-service/api/send-emails/workers-api/> (2026-11-30).

- Erreurs du binding utiles au Worker : `E_SENDER_NOT_VERIFIED` (expéditeur hors
  `allowed_sender_addresses`), `E_SENDER_DOMAIN_NOT_AVAILABLE` (domaine non onboardé),
  `E_EMAIL_SENDING_NOT_READY` (onboarding en cours), `E_RATE_LIMIT_EXCEEDED`,
  `E_DAILY_LIMIT_EXCEEDED`, `E_RECIPIENT_SUPPRESSED`. Le Worker ne journalise que ce code
  (`{"evt":"email_echoue","genre":…,"code":…}`).

Source : <https://developers.cloudflare.com/email-service/configuration/send-bindings/> (2026-12-17).

- `allowed_sender_addresses` restreint l'expéditeur du binding ; un envoi hors liste
  lève `E_SENDER_NOT_VERIFIED`. Le déploiement ne vérifie pas que l'expéditeur
  appartient à un domaine onboardé.

## Cloudflare Email Service : prix

Source : <https://developers.cloudflare.com/email-service/platform/pricing/> (2026-11-24).

- Workers Paid : **3 000 e-mails inclus par mois** et par compte, puis **0,35 $ les
  1 000**. Un e-mail accepté qui rebondit compte ; un envoi refusé à l'API (liste de
  suppression comprise) ne compte pas.
- Ordre de grandeur : le plafond global de 3 000 par jour, atteint chaque jour, ferait
  environ 87 000 e-mails facturés par mois, soit environ 30 $. Un mois normal de
  lancement (quelques centaines de connexions) reste dans les 3 000 inclus. Le compte
  est partagé avec le relais (alertes vers l'adresse vérifiée d'Alexis : gratuites).

## D1 : juridiction `eu`

Source : <https://developers.cloudflare.com/d1/configuration/data-location/> (2026-12-08).

- **Oui** : `wrangler d1 create <nom> --jurisdiction=eu` (ou `cf d1 create --name <nom>
  --jurisdiction eu`, ou le tableau de bord). « Jurisdictions can only be set on database
  creation and cannot be added or updated after the database exists. » La base et ses
  répliques de lecture restent dans l'UE ; le Worker y accède de partout.
- Conséquence pour le §4, point 4 de la note S-s0 : l'e-mail des comptes peut vivre dans
  l'UE, à condition de créer les deux bases avec `--jurisdiction=eu` (geste Y62). Rien à
  rattraper ensuite : une base créée sans juridiction ne s'y met plus.

## D1 : Time Travel

Source : <https://developers.cloudflare.com/d1/reference/time-travel/> (2026-12-08).

- Toujours actif, non désactivable. Restauration à la minute près sur **30 jours** en
  Workers Paid (7 jours en Free).
- Conséquence pour Y24 et la page de confidentialité (S-s5) : une ligne effacée de D1
  reste restaurable 30 jours après son effacement. Le Worker efface D1 aussitôt après
  `DELETE /v1/account` (`ctx.waitUntil`), et au plus tard au cron du jour suivant si cela
  échoue : la dernière trace D1 disparaît donc **30 à 31 jours** après la demande. La
  promesse « effacé sous 30 jours » tient pour l'effacement immédiat, pas pour le repli
  du cron.
- **Tranché le 22/12 (session principale)** : rien à coder. La page de S-s5 reprend
  cette phrase exacte :

  > effacé aussitôt de la base ; les sauvegardes automatiques s'effacent d'elles-mêmes au plus 31 jours après la demande

## Délivrabilité (Y23)

Non mesurée : elle demande un domaine onboardé (geste Y61). À faire au sandbox, avant
S-s6, vers Gmail, Outlook, iCloud et Proton, et à consigner ici.
