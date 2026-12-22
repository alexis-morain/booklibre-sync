#!/usr/bin/env node
// Le scan de Y21, dernier pas du gate : l'arbre suivi par git ne contient
// aucun jeton de session, aucune valeur d'un secret du Worker, aucune clé du
// `.env` de gestion. `.dev.vars` doit être ignoré par git. N'affiche jamais
// une valeur : seulement le fichier et ce qui a été trouvé.
//
// Les valeurs à chercher se lisent, sans les afficher, dans `.dev.vars` (s'il
// existe) et dans le `.env` de gestion (`BOOKLIBRE_ENV`, par défaut
// ~/Documents/08_IA/02_Outputs/Booklibre/.env, s'il existe). Sans eux, seuls
// les motifs sont cherchés, et le scan le dit.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// Écrits en morceaux, pour que ce fichier, suivi lui aussi, ne se dénonce pas.
const MOTIFS = [
  // Un jeton de session entier : le préfixe et ses 43 caractères.
  new RegExp(["bls1", "[A-Za-z0-9_-]{43}"].join("_")),
  // Les clés Stripe et secrets de webhook du relais, au cas où l'un passerait par ici.
  ...[["sk", "live"], ["sk", "test"], ["rk", "live"], ["rk", "test"], ["whsec", ""]].map((m) => new RegExp(m.join("_"))),
  // Une clé privée PEM.
  new RegExp(["-----BEGIN", "PRIVATE KEY"].join(" ")),
];

function lireVariables(chemin) {
  const out = new Map();
  if (!existsSync(chemin)) return out;
  for (const ligne of readFileSync(chemin, "utf8").split("\n")) {
    const m = ligne.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (v) out.set(m[1], v);
  }
  return out;
}

// `.dev.vars` doit être ignoré : un `git add .` ne l'emporterait pas.
try {
  execFileSync("git", ["check-ignore", "-q", ".dev.vars"]);
} catch {
  console.error("scan-secrets : .dev.vars n'est pas ignoré par git");
  process.exit(1);
}

const devVars = lireVariables(".dev.vars");
const cheminEnv = process.env.BOOKLIBRE_ENV ?? join(homedir(), "Documents/08_IA/02_Outputs/Booklibre/.env");
const gestion = lireVariables(cheminEnv);

// Toutes les valeurs de `.dev.vars` sont des secrets ; du `.env` de gestion,
// celles dont le nom dit que c'en est une.
const valeurs = new Map();
for (const [nom, v] of devVars) if (v.length >= 12) valeurs.set(nom, v);
for (const [nom, v] of gestion) if (/KEY|SECRET|TOKEN|PASSWORD|PEPPER/.test(nom) && v.length >= 12) valeurs.set(nom, v);

const suivis = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0").filter(Boolean);
const trouves = [];
for (const f of suivis) {
  if (!existsSync(f)) continue;
  const t = readFileSync(f, "utf8");
  for (const m of MOTIFS) if (m.test(t)) trouves.push(`${f} : motif ${m.source}`);
  for (const [nom, v] of valeurs) if (t.includes(v)) trouves.push(`${f} : la valeur de ${nom}`);
}

if (trouves.length) {
  console.error(`scan-secrets : ${trouves.length} occurrence(s) dans l'arbre suivi`);
  for (const t of trouves) console.error(`  ${t}`);
  process.exit(1);
}
console.log(
  `scan-secrets : ${suivis.length} fichiers suivis, ${MOTIFS.length} motifs, ${valeurs.size} valeurs cherchées` +
    (valeurs.size === 0 ? " (ni .dev.vars ni .env de gestion : motifs seulement)" : "") +
    ", zéro occurrence",
);
