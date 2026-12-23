// Le parcours des albums (S-s4) en HTTP contre `wrangler dev`, en local seulement.
// Deux photos « prêtes » sont posées dans la D1 locale (le pipeline des photos,
// presigné vers R2, ne tourne pas sous wrangler dev : voir les tests de S-s3).
// N'affiche que des statuts et des numéros, jamais un code ni un jeton.
//
//   npx wrangler d1 migrations apply booklibre-sync-sandbox --env sandbox --local
//   npx wrangler dev --env sandbox --port 8799 --var R2_ACCESS_KEY_ID:$(printf '0%.0s' {1..32}) --var R2_SECRET_ACCESS_KEY:$(printf '0%.0s' {1..64})
//   node scripts/parcours-albums-local.mjs "$PWD" http://localhost:8799 "$TMPDIR"

import { execSync } from "node:child_process";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const [depot, base] = process.argv.slice(2);
const ID = "6f1c2b3a-1d2e-4f5a-8b6c-7d8e9f0a1b2c";
const EMAIL = `parcours-${Date.now()}@exemple.fr`;
const fichiers = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? fichiers(p) : [p]; });
const dernierCode = () => {
  const fs = fichiers(join(depot, ".wrangler/tmp")).filter((f) => /email-text/.test(f)).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  for (const f of fs.slice(0, 1)) { const m = readFileSync(f, "utf8").match(/\b(\d{6})\b/); if (m) return m[1]; }
  throw new Error("pas de code");
};
const appel = async (m, p, corps, h = {}) => {
  const r = await fetch(base + p, { method: m, headers: { ...(corps !== undefined ? { "content-type": "application/json" } : {}), ...h }, body: corps === undefined ? undefined : JSON.stringify(corps) });
  const t = await r.text();
  return { s: r.status, etag: r.headers.get("etag"), j: t ? JSON.parse(t) : null };
};
const connecter = async (nom, plateforme, ip) => {
  const s = await appel("POST", "/v1/auth/start", { email: EMAIL }, { "cf-connecting-ip": ip });
  await new Promise((ok) => setTimeout(ok, 500));
  const v = await appel("POST", "/v1/auth/verify", { challenge_id: s.j.challenge_id, code: dernierCode(), device_name: nom, platform: plateforme, accept_terms: "2026-12-22", lang: "fr" }, { "cf-connecting-ip": ip });
  if (v.s !== 200) throw new Error("verify " + v.s);
  return { authorization: `Bearer ${v.j.token}` };
};
const env = (refs, titre) => ({ schema: 7, refs, album: { version: 7, album_id: ID, title: titre, trim_mm: { w: 210, h: 210 }, bleed_mm: 3, spreads: [], photos: Object.fromEntries(refs.map((r, i) => [`p${i}.jpg`, r])) } });
const ligne = (etape, r, extra = "") => console.log(`${etape.padEnd(48)} ${r.s}${r.etag ? " etag " + r.etag : ""}${extra ? " " + extra : ""}`);

const mac = await connecter("Mac d'essai", "macos", "203.0.113.50");
const sha = ["a", "b"].map((c) => c.repeat(64));
// Deux photos « prêtes » posées en base locale (le pipeline des photos est couvert par S-s3).
const sql = join(process.argv[4], "photos.sql");
writeFileSync(sql, sha.map((h) => `INSERT INTO photos (account_id, sha256, taille, cree_le) SELECT account_id, '${h}', 1000, '2026-12-22T00:00:00Z' FROM accounts WHERE email = '${EMAIL}';`).join("\n"));
execSync(`npx wrangler d1 execute booklibre-sync-sandbox --env sandbox --local --file ${sql}`, { cwd: depot, stdio: "ignore" });
await new Promise((ok) => setTimeout(ok, 61_000)); // start : une demande par minute et par adresse
const tel = await connecter("iPhone d'essai", "ios", "198.51.100.50");

ligne("PUT sans précondition", await appel("PUT", `/v1/albums/${ID}`, env(sha, "Corse"), mac));
ligne("PUT photo manquante", await appel("PUT", `/v1/albums/${ID}`, env(["c".repeat(64)], "Corse"), { ...mac, "if-none-match": "*" }));
ligne("PUT root refusé", await appel("PUT", `/v1/albums/${ID}`, { ...env(sha, "x"), album: { ...env(sha, "x").album, root: "/Users/a" } }, { ...mac, "if-none-match": "*" }));
ligne("1. Mac crée (If-None-Match: *)", await appel("PUT", `/v1/albums/${ID}`, env(sha, "Corse"), { ...mac, "if-none-match": "*" }));
const l = await appel("GET", "/v1/albums", undefined, tel);
ligne("2. iPhone liste", l, `albums=${l.j.albums.length} version=${l.j.albums[0].version} appareil=${l.j.albums[0].device_name}`);
ligne("3. iPhone modifie (If-Match 1)", await appel("PUT", `/v1/albums/${ID}`, env(sha, "Corse iPhone"), { ...tel, "if-match": '"1"' }));
const c = await appel("PUT", `/v1/albums/${ID}`, env(sha.slice(0, 1), "Corse Mac"), { ...mac, "if-match": '"1"' });
ligne("4. Mac modifie (If-Match 1, périmé)", c, `current=${c.j.current.version} ${c.j.current.device_name} ${c.j.current.platform}`);
ligne("5. choix : garder le serveur, local écarté", await appel("POST", `/v1/albums/${ID}/ecarter`, { envelope: env(sha.slice(0, 1), "Corse Mac") }, { ...mac, "if-match": '"2"' }));
const e = await appel("GET", `/v1/albums/${ID}?version=3`, undefined, tel);
ligne("6. version écartée relue", e, `state=${e.j.state} titre=${e.j.envelope.album.title}`);
const v = await appel("GET", `/v1/albums/${ID}/versions`, undefined, mac);
ligne("7. versions", v, v.j.versions.map((x) => `${x.version}:${x.state}`).join(","));
const [x, y] = await Promise.all([
  appel("PUT", `/v1/albums/${ID}`, env(sha, "course Mac"), { ...mac, "if-match": '"2"' }),
  appel("PUT", `/v1/albums/${ID}`, env(sha, "course iPhone"), { ...tel, "if-match": '"2"' }),
]);
console.log(`8. deux écritures simultanées sur la 2           ${[x.s, y.s].sort().join(" / ")}`);
const cur = 4; // le gagnant de la course, quel qu'il soit, a écrit la 4
ligne("9. suppression sans If-Match", await appel("DELETE", `/v1/albums/${ID}`, undefined, mac));
ligne("10. suppression (If-Match 4)", await appel("DELETE", `/v1/albums/${ID}`, undefined, { ...mac, "if-match": `"${cur}"` }));
const apres = await appel("GET", "/v1/albums", undefined, tel);
ligne("11. liste après suppression", apres, `albums=${apres.j.albums.length} supprimés=${apres.j.deleted.length}`);
ligne("12. lecture après suppression", await appel("GET", `/v1/albums/${ID}`, undefined, tel));
const q = await appel("GET", "/v1/quota", undefined, mac);
ligne("13. quota", q, `used_bytes=${q.j.used_bytes}`);
