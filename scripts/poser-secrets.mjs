#!/usr/bin/env node
// Pose le seul secret du Worker, CODE_PEPPER (Y11, Y20, Y21). Chaque pose en
// tire un neuf (32 octets d'aléa, base64url) : le sandbox et le réel ne
// partagent jamais le même. Rien n'est affiché, rien n'est écrit dans un
// fichier suivi.
//
//   node scripts/poser-secrets.mjs dev-vars   # écrit .dev.vars (ignoré par git), pour wrangler dev
//   node scripts/poser-secrets.mjs sandbox    # wrangler secret put CODE_PEPPER --env sandbox
//   node scripts/poser-secrets.mjs reel       # wrangler secret put CODE_PEPPER --env reel
//
// Changer le poivre rend caducs les codes en cours (dix minutes au plus) et
// remet à zéro les compteurs du jour : aucun compte ni session n'en dépend.

import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const cible = process.argv[2];
const poivre = randomBytes(32).toString("base64url");

if (cible === "dev-vars") {
  try {
    execFileSync("git", ["check-ignore", "-q", ".dev.vars"]);
  } catch {
    console.error("poser-secrets : .dev.vars n'est pas ignoré par git, rien n'est écrit");
    process.exit(1);
  }
  const avant = existsSync(".dev.vars") ? readFileSync(".dev.vars", "utf8").split("\n").filter((l) => l && !l.startsWith("CODE_PEPPER=")) : [];
  writeFileSync(".dev.vars", [...avant, `CODE_PEPPER=${poivre}`, ""].join("\n"), { mode: 0o600 });
  console.log("poser-secrets : CODE_PEPPER neuf écrit dans .dev.vars");
} else if (cible === "sandbox" || cible === "reel") {
  const r = spawnSync("npx", ["wrangler", "secret", "put", "CODE_PEPPER", "--env", cible], {
    input: poivre,
    stdio: ["pipe", "inherit", "inherit"],
  });
  if (r.status !== 0) {
    console.error(`poser-secrets : wrangler secret put a échoué (${r.status})`);
    process.exit(1);
  }
  console.log(`poser-secrets : CODE_PEPPER neuf posé au ${cible}`);
} else {
  console.error("usage : node scripts/poser-secrets.mjs dev-vars|sandbox|reel");
  process.exit(2);
}
