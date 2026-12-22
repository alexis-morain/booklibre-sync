# booklibre-sync

The optional sync server for [Booklibre](https://booklibre.app), the free photo-album
app. A Cloudflare Worker with a D1 database: an account by e-mail and a six-digit
code, one session per device, account deletion from the app. Photos and albums come
in later sessions. The app works entirely without an account; only sync needs one.

Le serveur de synchronisation, optionnel, de Booklibre. Un Worker Cloudflare et une
base D1 : un compte par e-mail et code à six chiffres, une session par appareil, la
suppression du compte depuis l'app.

## Run it locally

```sh
npm ci
npm run check          # tsc, tests in workerd (local D1, no network), secret scan
node scripts/poser-secrets.mjs dev-vars   # writes a fresh CODE_PEPPER to .dev.vars (ignored by git)
npx wrangler d1 migrations apply booklibre-sync-sandbox --env sandbox --local
npm run dev            # wrangler dev --env sandbox, local D1, e-mails simulated
```

Without `--env`, `MODE` is missing and every route answers 503.

## License

GPL-3.0-or-later. See `LICENSE`.
