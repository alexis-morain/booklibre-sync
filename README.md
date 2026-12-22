# booklibre-sync

The optional sync server for [Booklibre](https://booklibre.app), the free photo-album
app. A Cloudflare Worker with a D1 database: an account by e-mail and a six-digit
code, one session per device, account deletion from the app, and the original photos
of an account in a private R2 bucket (EU jurisdiction). Albums come later. The app, and
PDF export, work entirely without an account; only sync needs one.

Le serveur de synchronisation, optionnel, de Booklibre. Un Worker Cloudflare et une
base D1 : un compte par e-mail et code à six chiffres, une session par appareil, la
suppression du compte depuis l'app, et les photos originales du compte dans un bucket R2
privé (juridiction UE). L'app et l'export marchent sans compte.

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
| `POST /v1/photos/begin` | yes | `photos: [{sha256, size}]`, 1 to 100 | `200 {photos: [{sha256, state: "present"} \| {sha256, state: "upload", upload_id, url, headers, expires_at}], quota}` |
| `POST /v1/photos/commit` | yes | `upload_ids`, 1 to 100 | `200 {results: [{upload_id, state, reason?, sha256?}], quota}` |
| `POST /v1/photos/urls` | yes | `sha256`, 1 to 50 | `200 {urls: [{sha256, url}], missing, expires_at}` |
| `GET /v1/quota` | yes | – | `200 {used_bytes, reserved_bytes, limit_bytes, photos}` |

### Photos

A photo is named by the SHA-256 of its bytes. `begin` reserves the sizes against the
account's 5 GB (one D1 statement, the whole batch or nothing: `507 quota_exceeded` with
`available_bytes`; `503` when the 500 GB global cap is reached) and returns one presigned
`PUT` per new photo, valid 30 minutes, with `content-length` and `content-type:
application/octet-stream` signed: send `headers` as given. A photo already in the account
is `present`; an upload still open for the same photo is resumed (same `upload_id`, fresh
URL). `commit` reads each upload back: exact size, SHA-256 recomputed, file signature on
the engine's list (JPEG, PNG, HEIF, and the RAW containers: TIFF-based, CR3, ORF, RW2,
RAF, CRW), then a server-side copy to the account's key. States: `ready`, `rejected`
(`size_mismatch`, `hash_mismatch`, `unsupported_format`; the object is deleted at once),
`not_uploaded`, `retry`, `deferred` (beyond 500 MB per request: send again), `unknown`
(unknown, expired, already done, or another account's: the same answer). `urls` signs a
15-minute `GET` per photo of the account. 100 MB per photo (`413 photo_too_large`), 600
photos announced and 2,000 download URLs per hour and account (`429`). A reservation lives
2 hours; every photo call counts as a sync. There is no deduplication between accounts.

Codes: six digits, ten minutes, five tries, one valid code per address, single use.
Errors: `400 invalid_code` (wrong, unknown, expired or used: the same bytes),
`400 invalid_request`, `400 terms_not_accepted`, `401 unauthenticated`, `404 not_found`,
`413`, `415`, `429 too_many_requests`, `503 unavailable`, `507 quota_exceeded`.

## Run it locally

```sh
npm ci
npm run check          # tsc, tests in workerd (local D1, no network), secret scan
node scripts/poser-secrets.mjs dev-vars   # a fresh CODE_PEPPER in .dev.vars (ignored by git)
npx wrangler d1 migrations apply booklibre-sync-sandbox --env sandbox --local
npm run dev            # wrangler dev --env sandbox, local D1, e-mails simulated
```

Without `--env`, `MODE` is missing and every route answers 503. Locally, e-mails are
not sent: wrangler writes each text to `.wrangler/tmp/email/`. The photo routes need the
R2 key pair in `.dev.vars`, and their presigned URLs point at the real R2 endpoint: the
local photo journey runs in the tests (`test/parcours-photos.test.ts`), where the bucket
is miniflare's and the S3 copy is simulated.

## Configuration

Variables in `wrangler.toml`, per environment: `MODE`, `CONDITIONS_VERSION`,
`EXPEDITEUR`, `ALERTE_DESTINATAIRE`, `R2_ACCOUNT_ID`, `R2_BUCKET` (must be
`booklibre-sync-<MODE>`). Secrets, never in a file: `CODE_PEPPER` (drawn fresh),
`R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` (an R2 API token limited to that
environment's bucket, Object Read & Write), set by:

```sh
node scripts/poser-secrets.mjs sandbox                                          # CODE_PEPPER, drawn fresh
R2_ACCESS_KEY_ID=… R2_SECRET_ACCESS_KEY=… node scripts/poser-secrets.mjs sandbox --r2   # the R2 pair; same with reel
```

Any missing or malformed value: every route answers 503.

## The buckets

`booklibre-sync-sandbox` and `booklibre-sync-reel`, EU jurisdiction, private: no r2.dev
URL, no custom domain, no CORS, no versioning, no replication (Y25, checked 22/12 with
`wrangler r2 bucket dev-url get|cors list|domain list … -J eu`). Keys: `a/<account>/p/<sha256>`
for photos, `u/<account>/<upload_id>` while uploading. Uploads older than a day go by a
lifecycle rule, a net under the 15-minute cron (Y32), to set once per bucket:

```sh
export NODE_OPTIONS=--dns-result-order=ipv4first CLOUDFLARE_ACCOUNT_ID=c1ff7348bd271fe738eea4467e6d4d88
npx wrangler r2 bucket lifecycle add booklibre-sync-sandbox provisoires-un-jour u/ --expire-days 1 --jurisdiction eu
npx wrangler r2 bucket lifecycle add booklibre-sync-reel provisoires-un-jour u/ --expire-days 1 --jurisdiction eu
```

What R2 enforces of a signed `content-length` on a presigned `PUT` is measured by
`scripts/mesure-presigne.mjs` against the sandbox bucket (Y28); the server never relies on
it, `commit` checks everything again.

## Crons

Every 15 minutes: expired reservations released and their uploads deleted, orphans of
`u/` older than 3 hours deleted, pending account deletions advanced. Every day at 03:00
UTC: D1 purges, pending deletions, and the reconciliation (quota counters against the sum
of rows, `a/` against the `photos` table), which alerts on any gap and fixes only two things:
the objects of an account that no longer exists, and a reservation larger than the
account's open uploads after two hours without a sync.

## E-mails

Every e-mail leaves as text and HTML. The text part is the reference (plain-text
readers, screen readers); the HTML part carries the Booklibre look: tables and inline
styles, 560 px, the system font, a dark mode through `color-scheme`, no image, no
script, no remote resource, no tracking. The brand mark is drawn with table cells, so
nothing is fetched when a message is opened. Code e-mails hold no link at all. Every
variable value (device name, album title) is escaped, and invisible or bidi characters
become U+FFFD. Templates live in `src/courriels.ts` and `src/courriels/`; the six-month
reminders (`rappel_j30`, `rappel_j7`, `copie_effacee`) are ready but not sent yet.

```sh
npm run apercu-courriels   # every e-mail, FR and EN, as .html and .txt in apercus/ (ignored)
```

## License

GPL-3.0-or-later. See `LICENSE`.
