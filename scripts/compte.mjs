#!/usr/bin/env node
// Les gestes d'Alexis sur un compte (Y47), à la main, jamais par une route.
// Sans `--executer`, rien ne part : la commande montre le SQL et s'arrête.
//
//   node scripts/compte.mjs voir     <sandbox|reel> <adresse ou account_id> --executer
//   node scripts/compte.mjs geler    <sandbox|reel> <adresse ou account_id> "<motif>" --executer
//   node scripts/compte.mjs degeler  <sandbox|reel> <adresse ou account_id> --executer
//   node scripts/compte.mjs bloques  <sandbox|reel> --executer
//   node scripts/compte.mjs relancer <sandbox|reel> <adresse ou account_id> --executer
//
// `geler` : le compte ne sert plus et rien ne l'efface. Le motif part par
// e-mail au prochain cron (15 minutes), tel quel : l'écrire dans la langue que
// donne `voir`, sans rien qui désigne la personne qui a signalé.
// `relancer` : après un e-mail en échec ou incertain. Un e-mail incertain
// peut alors partir une seconde fois.
//
// Demande un Node qui lit le TypeScript (22.18 ou plus) et une session wrangler.

import { spawnSync } from "node:child_process";
import { SQL_BLOQUES, sqlDegeler, sqlGeler, sqlRelancer, sqlVoir } from "../src/gestion.ts";

const args = process.argv.slice(2);
const executer = args.at(-1) === "--executer";
if (executer) args.pop();
const [geste, environnement, compte, motif] = args;
const iso = new Date().toISOString();
const GESTES = {
  voir: [3, () => sqlVoir(compte)],
  geler: [4, () => sqlGeler(compte, motif, iso)],
  degeler: [3, () => sqlDegeler(compte, iso)],
  bloques: [2, () => SQL_BLOQUES],
  relancer: [3, () => sqlRelancer(compte)],
};
const choisi = Object.hasOwn(GESTES, geste ?? "") ? GESTES[geste] : null;
if (!choisi || !["sandbox", "reel"].includes(environnement) || args.length !== choisi[0]) {
  console.error('usage : node scripts/compte.mjs voir|geler|degeler|bloques|relancer <sandbox|reel> [compte] ["motif"] [--executer]');
  process.exit(2);
}
let sql;
try {
  sql = choisi[1]();
} catch (e) {
  console.error(`compte : ${e.message}`);
  process.exit(2);
}
if (!executer) {
  console.log(`${sql};\n\nRien n'est parti. Ajouter --executer pour l'appliquer au ${environnement}.`);
  process.exit(0);
}
const r = spawnSync("npx", ["wrangler", "d1", "execute", "DB", "--env", environnement, "--remote", "--json", "--command", sql], {
  encoding: "utf8",
  stdio: ["inherit", "pipe", "inherit"],
});
if (r.status !== 0) {
  console.error(`compte : wrangler a échoué (${r.status})`);
  process.exit(1);
}
const lignes = JSON.parse(r.stdout)[0]?.results ?? [];
if (lignes.length === 0) {
  console.log(geste === "bloques" ? "Aucun e-mail bloqué." : "Aucun compte touché : adresse inconnue, ou compte déjà dans cet état.");
  process.exit(geste === "bloques" ? 0 : 1);
}
console.table(lignes);
