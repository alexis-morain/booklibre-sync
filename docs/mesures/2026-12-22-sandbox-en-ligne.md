# Sandbox en ligne (22/12)

- D1 `booklibre-sync-sandbox` (`b7591aa0-…`) et `booklibre-sync-reel` (`3ac3333c-…`), créées en
  juridiction `eu` (`wrangler d1 info` : `jurisdiction: eu`, région EEUR). Migration 0001 appliquée au sandbox.
- Buckets R2 `booklibre-sync-sandbox` et `booklibre-sync-reel`, juridiction `eu`, vides, pour S-s3.
- Worker `booklibre-sync-sandbox` déployé sur `booklibre-sync-sandbox.alexis-c1f.workers.dev`, `CODE_PEPPER` posé.
- Email Service : sous-domaine d'envoi `booklibre.app` créé par l'API, enregistrements posés par Cloudflare
  (`cf-bounce` MX/SPF, DKIM `cf-bounce._domainkey`, `_dmarc` `p=reject`), statut `ready`, destinataires libres.
- **Quota d'envoi du compte : 200 e-mails par jour.** C'est lui qui borne les envois, bien en dessous du
  plafond global `start` de 3 000 par jour : à relever chez Cloudflare avant l'ouverture publique, ou
  baisser `PLAFONDS.startGlobalJour` sous 200.
- Premier envoi réel vérifié : `start` → 202, aucun `email_echoue` au journal, compteur d'envoi du compte à 1.
  La réception (boîte, dossier indésirable) reste à constater (Y23).
- Le réseau du Mac de développement : `wrangler` ne joint l'API qu'avec
  `NODE_OPTIONS=--dns-result-order=ipv4first` (IPv6 qui pend).
