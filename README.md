# booklibre-sync

The optional sync server for [Booklibre](https://booklibre.app), the free photo-album
app. A Cloudflare Worker with a D1 database: an account by e-mail and a six-digit
code, one session per device, account deletion from the app. Photos and albums come
later. The app, and PDF export, work entirely without an account; only sync needs one.

Le serveur de synchronisation, optionnel, de Booklibre. Un Worker Cloudflare et une
base D1 : un compte par e-mail et code à six chiffres, une session par appareil, la
suppression du compte depuis l'app. L'app et l'export marchent sans compte.

## API

All bodies are JSON (`application/json`, 4 KB at most, closed schemas). Sessions use
`Authorization: Bearer bls1_…` and nothing else. No CORS.

| Route | Auth | Body | Answer |
|---|---|---|---|
| `POST /v1/auth/start` | – | `email`, `lang?` (`fr`, `en`) | `202 {challenge_id}`, whether the account exists or not |
| `POST /v1/auth/verify` | old token, optional: revoked | `challenge_id`, `code`, `device_name`, `platform` (`macos`, `windows`, `ios`), `accept_terms`, `lang?` | `200 {token, new_account}` |
| `GET /v1/sessions` | yes | – | `200 {sessions: [{device_name, platform, created_at, last_used_at, current}]}` |
| `DELETE /v1/session` | yes | – | `204`, this session only |
| `DELETE /v1/sessions` | yes | – | `204`, every session of the account |
| `POST /v1/account/delete/start` | yes | `lang?` | `202 {challenge_id}`, a deletion code to the account's address |
| `DELETE /v1/account` | yes | `challenge_id`, `code` | `202 {state: "deletion_requested"}`, sessions end at once |
| `POST /v1/sync/touch` | yes | `{}` | `200 {last_sync_at}` |

Codes: six digits, ten minutes, five tries, one valid code per address, single use.
Errors: `400 invalid_code` (wrong, unknown, expired or used: the same bytes),
`400 invalid_request`, `400 terms_not_accepted`, `401 unauthenticated`, `404 not_found`,
`413`, `415`, `429 too_many_requests`, `503 unavailable`.

## Run it locally

```sh
npm ci
npm run check          # tsc, tests in workerd (local D1, no network), secret scan
node scripts/poser-secrets.mjs dev-vars   # a fresh CODE_PEPPER in .dev.vars (ignored by git)
npx wrangler d1 migrations apply booklibre-sync-sandbox --env sandbox --local
npm run dev            # wrangler dev --env sandbox, local D1, e-mails simulated
```

Without `--env`, `MODE` is missing and every route answers 503. Locally, e-mails are
not sent: wrangler writes each text to `.wrangler/tmp/email/`.

## License

GPL-3.0-or-later. See `LICENSE`.
