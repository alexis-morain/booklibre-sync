#!/usr/bin/env node
// Pose les secrets du Worker (Y11, Y20, Y21). Rien n'est affiché, rien n'est
// écrit dans un fichier suivi.
//
// Le poivre, CODE_PEPPER : chaque pose en tire un neuf (32 octets d'aléa,
// base64url) ; le sandbox et le réel ne partagent jamais le même.
//
//   node scripts/poser-secrets.mjs dev-vars   # écrit .dev.vars (ignoré par git), pour wrangler dev
//   node scripts/poser-secrets.mjs sandbox    # wrangler secret put CODE_PEPPER --env sandbox
//   node scripts/poser-secrets.mjs reel       # wrangler secret put CODE_PEPPER --env reel
//
// Changer le poivre rend caducs les codes en cours (dix minutes au plus) et
// remet à zéro les compteurs du jour : aucun compte ni session n'en dépend.
//
// Le jeton R2 (S-s3), lu dans l'environnement, jamais en argument : un jeton
// d'API R2 limité au bucket de l'environnement (Object Read & Write). Le
// poivre n'est pas touché.
//
//   R2_ACCESS_KEY_ID=… R2_SECRET_ACCESS_KEY=… node scripts/poser-secrets.mjs sandbox --r2
//   R2_ACCESS_KEY_ID=… R2_SECRET_ACCESS_KEY=… node scripts/poser-secrets.mjs reel --r2
//   R2_ACCESS_KEY_ID=… R2_SECRET_ACCESS_KEY=… node scripts/poser-secrets.mjs dev-vars --r2

import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const cible = process.argv[2];
const r2 = process.argv[3] === "--r2";
if (!["dev-vars", "sandbox", "reel"].includes(cible) || (process.argv[3] !== undefined && !r2) || process.argv.length > 4) {
  console.error("usage : node scripts/poser-secrets.mjs dev-vars|sandbox|reel [--r2]");
  process.exit(2);
}

/** Les valeurs à poser, par nom. Les formes sont celles que le Worker exige
 *  (`src/config.ts`) : une valeur mal formée ne partirait que pour rendre 503. */
function valeurs() {
  if (!r2) return { CODE_PEPPER: randomBytes(32).toString("base64url") };
  const id = process.env.R2_ACCESS_KEY_ID ?? "";
  const secret = process.env.R2_SECRET_ACCESS_KEY ?? "";
  if (!/^[0-9a-f]{32}$/.test(id) || !/^[0-9a-f]{64}$/.test(secret)) {
    console.error("poser-secrets : R2_ACCESS_KEY_ID (32 hex) et R2_SECRET_ACCESS_KEY (64 hex) attendus dans l'environnement");
    process.exit(1);
  }
  return { R2_ACCESS_KEY_ID: id, R2_SECRET_ACCESS_KEY: secret };
}

const aPoser = valeurs();

if (cible === "dev-vars") {
  try {
    execFileSync("git", ["check-ignore", "-q", ".dev.vars"]);
  } catch {
    console.error("poser-secrets : .dev.vars n'est pas ignoré par git, rien n'est écrit");
    process.exit(1);
  }
  const noms = Object.keys(aPoser);
  const avant = existsSync(".dev.vars")
    ? readFileSync(".dev.vars", "utf8")
        .split("\n")
        .filter((l) => l && !noms.some((n) => l.startsWith(`${n}=`)))
    : [];
  writeFileSync(".dev.vars", [...avant, ...Object.entries(aPoser).map(([n, v]) => `${n}=${v}`), ""].join("\n"), { mode: 0o600 });
  console.log(`poser-secrets : ${noms.join(", ")} écrit(s) dans .dev.vars`);
} else {
  for (const [nom, v] of Object.entries(aPoser)) {
    const r = spawnSync("npx", ["wrangler", "secret", "put", nom, "--env", cible], {
      input: v,
      stdio: ["pipe", "inherit", "inherit"],
    });
    if (r.status !== 0) {
      console.error(`poser-secrets : wrangler secret put ${nom} a échoué (${r.status})`);
      process.exit(1);
    }
    console.log(`poser-secrets : ${nom} posé au ${cible}`);
  }
}
