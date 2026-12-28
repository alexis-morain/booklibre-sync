# booklibre-sync

The optional sync server for [Booklibre](https://booklibre.app), the free photo-album
app. A Cloudflare Worker with a D1 database: an account by e-mail and a six-digit
code, one session per device, account deletion from the app, and the original photos
of an account in a private R2 bucket (EU jurisdiction), and its albums as immutable
versions, with conflicts refused rather than merged. The app, and PDF export, work
entirely without an account; only sync needs one.

Le serveur de synchronisation, optionnel, de Booklibre. Un Worker Cloudflare et une
base D1 : un compte par e-mail et code à six chiffres, une session par appareil, la
suppression du compte depuis l'app, les photos originales du compte dans un bucket R2
privé (juridiction UE), et ses albums en versions immuables, un conflit refusé plutôt que
fusionné. L'app et l'export marchent sans compte.

## API

All bodies are JSON (`application/json`, 4 KB at most except photo batches and albums,
closed schemas). Sessions use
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
| `GET /garder/{token}`, `GET /keep/{token}` | link | – | the "Keep my copy" page, FR or EN; reads only |
| `POST /garder/{token}`, `POST /keep/{token}` | link | – | the copy is kept six more months; replayed, nothing more |
| `POST /v1/sync/touch` | yes | `{}` | `200 {last_sync_at}` |
| `POST /v1/photos/begin` | yes | `photos: [{sha256, size}]`, 1 to 100 | `200 {photos: [{sha256, state: "present"} \| {sha256, state: "upload", upload_id, url, headers, expires_at}], quota}` |
| `POST /v1/photos/commit` | yes | `upload_ids`, 1 to 100 | `200 {results: [{upload_id, state, reason?, sha256?}], quota}` |
| `POST /v1/photos/urls` | yes | `sha256`, 1 to 50 | `200 {urls: [{sha256, url}], missing, expires_at}` |
| `GET /v1/quota` | yes | – | `200 {used_bytes, reserved_bytes, limit_bytes, photos}` |
| `GET /v1/albums` | yes | – | `200 {albums: [{album_id, title, version, device_name, platform, saved_at}], deleted: [{album_id, version, deleted_at}]}` |
| `GET /v1/albums/{id}` | yes | `?version=n`, optional | `200 {album_id, version, state, device_name, platform, saved_at, kept_until, envelope}`, `ETag: "n"` |
| `PUT /v1/albums/{id}` | yes | envelope; `If-None-Match: *` to create, `If-Match: "n"` to update | `201` or `200 {album_id, version, saved_at}`, `ETag` |
| `GET /v1/albums/{id}/versions` | yes | – | `200 {album_id, current, versions: [{version, state, title, size_bytes, device_name, platform, saved_at, ended_at, kept_until}]}` |
| `POST /v1/albums/{id}/ecarter` | yes | `{version}`, or `{envelope}` with `If-Match: "current"` | `200` or `201 {album_id, version, state: "discarded", kept_until}` |
| `DELETE /v1/albums/{id}` | yes | `If-Match: "n"` | `204` |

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

### Albums

An album is sent as a closed envelope `{schema, refs, album}`: `schema` equals the album's
own `version` and lies between `min_schema` and `max_schema` (8 and 9 today, returned with
`400 unsupported_schema`; raise the maximum here before an app that writes it ships).
`album` is the `album.json` (its `album_id`, a lowercase UUID v4, is the one in the path), `refs` the
SHA-256 of every photo it cites, 2,000 at most, each one a photo already `ready` in the
account, or `409 photos_manquantes` with the `missing` list: an album never arrives with a
photo missing. Every value of `album.photos` must be in `refs` (`400 refs_incomplete`).
Refused (`400 album_refused`): a `root` or `apercu` key, and any string, key or value,
that looks like an absolute path (starts with `/` or `\`, holds `/Users/`, `/home/` or
`:\`, or starts with a drive letter and a slash). What the person types is never read as a
path: titles, subtitle, back cover text, captions and mentions, page texts, text blocks and
renamed map places, each at its exact place in the album (`TEXTES_LIBRES` in
`src/albums.ts`). Any other field, known or not, stays checked. 8 MB per envelope (`413`), counted in
the 5 GB (`507 quota_exceeded`); 200 albums per account (`507 album_limit`); 60 writes
(`PUT`, `ecarter`, `DELETE`) per hour and account (`429`).

Every write names the version it was made from: `If-None-Match: *` to create, `If-Match:
"n"` otherwise; without one, `428 precondition_required`. A stale write is refused with
`412 version_conflict` and the current version's number, device and time; nothing is
merged and nothing is written until the user chooses. Then: to keep the local version,
`PUT` it on the current version and `ecarter` that one (`{version: n}`); to keep the
server's, send the local content to `ecarter` (`{envelope}`, `If-Match` on the current
version), where it is kept as a discarded version, never current. Replaced and discarded
versions stay 30 days (from the moment they stop being current or are discarded), 100
versions per album, the current one never removed. A deleted album leaves the list for
`deleted`; its versions stay 30 days, and creating it again continues its numbering.
Every album call counts as a sync.

Codes: six digits, ten minutes, five tries, one valid code per address, single use.
Errors: `400 invalid_code` (wrong, unknown, expired or used: the same bytes),
`400 invalid_request`, `400 terms_not_accepted`, `400 unsupported_schema`,
`400 album_refused`, `400 refs_incomplete`, `401 unauthenticated`, `403 account_suspended`, `404 not_found`,
`409 photos_manquantes`, `409 version_is_current`, `412 version_conflict`,
`413`, `415`, `428 precondition_required`, `429 too_many_requests`, `503 unavailable`,
`507 quota_exceeded`, `507 album_limit`.

## Six months without a sync

Every sync, from any device, restarts the count (`accounts.last_sync_at`; the creation
date until something has travelled). At 150 days a first e-mail, at 173 a last one, at 180
the copy is erased (R2 first, then the rows), with an e-mail saying so. 30 days later,
without a connection in between, the empty account is deleted like any other.

- No erasure unless both reminders were accepted by the mail service, the second at least
  7 days before. A skipped cron, a full quota or a failed send moves the date later, never
  earlier; the date in the e-mail is the date that applies.
- Each step re-reads its conditions in the `UPDATE` that takes it: a sync that lands in
  between wins, and it is written before the work it covers. While a copy is being erased, the account's routes answer `503`.
- A failed e-mail is tried once a day, four times in all, then an alert goes out. One that
  was taken and never confirmed (a killed isolate) is not sent twice: it raises an alert.
- `PURGE_ENABLED = "false"` (both environments today) stops every erasure of this cycle;
  the e-mails still go out. 50 accounts per pass.
- "Keep my copy": the link in the reminders opens a page with one button. `GET` changes
  nothing (mail scanners follow links), `POST` restarts the six months. The token is
  random, stored as its SHA-256, tied to one account and one sync date, never logged.

Suspending an account after a report (nothing is erased, not even old versions past their 30 days, every route answers `403
account_suspended`, the reason goes out by e-mail at the next 15-minute cron):

```sh
node scripts/compte.mjs voir reel <address or account_id> --executer
node scripts/compte.mjs geler reel <address or account_id> "<reason>" --executer   # undo: degeler
```

Without `--executer` the script prints its SQL and stops.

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
is miniflare's and the S3 copy is simulated. The album journey runs in the tests too
(`test/parcours-albums.test.ts`), and over HTTP against `wrangler dev` with
`scripts/parcours-albums-local.mjs` (instructions at its top).

## Configuration

Variables in `wrangler.toml`, per environment: `MODE`, `CONDITIONS_VERSION`,
`EXPEDITEUR`, `ALERTE_DESTINATAIRE`, `R2_ACCOUNT_ID`, `R2_BUCKET` (must be
`booklibre-sync-<MODE>`), `PURGE_ENABLED` (`"true"` or `"false"`), `EMAILS_PAR_JOUR` (codes
and new devices) and `RAPPELS_PAR_JOUR` (the six-month cycle), 170 at most together in one
environment since the Cloudflare account sends 200 e-mails a day in all, and
`ADRESSE_PUBLIQUE` (the Worker's origin, for the "Keep my copy" link). Secrets, never in a file: `CODE_PEPPER` (drawn fresh),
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
for photos, `a/<account>/alb/<album_id>/<version>-<random>.json` for album versions,
`u/<account>/<upload_id>` while uploading. Uploads older than a day go by a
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
`u/` older than 3 hours deleted, pending account deletions advanced, copies past their date
erased, erasure and suspension e-mails sent. Every day at 03:00 UTC: D1 purges, the
six-month cycle, pending deletions; album versions replaced or discarded more than 30 days
ago, deleted albums left with no version, and photos no kept version has cited for 30
days (or never cited, uploaded more than 30 days ago, with no upload open); then the
reconciliation (quota counters against the sum of photo and album rows, `a/` against the
`photos` and `album_versions` tables, each photo's reference count against the kept
versions), which alerts on any gap and fixes only three things: the objects of an account
that no longer exists, album objects with no row after an hour (a write that lost), and a
reservation larger than the account's open uploads after two hours without a sync.

## E-mails

Every e-mail leaves as text and HTML. The text part is the reference (plain-text
readers, screen readers); the HTML part carries the Booklibre look: tables and inline
styles, 560 px, the system font, a dark mode through `color-scheme`, no image, no
script, no remote resource, no tracking. The brand mark is drawn with table cells, so
nothing is fetched when a message is opened. Code e-mails hold no link at all. Every
variable value (device name, album title) is escaped, and invisible or bidi characters
become U+FFFD. Templates live in `src/courriels.ts` and `src/courriels/`; `src/cycle.ts`
sends the six-month reminders.

```sh
npm run apercu-courriels   # every e-mail, FR and EN, as .html and .txt in apercus/ (ignored)
```

## License

GPL-3.0-or-later. See `LICENSE`.
