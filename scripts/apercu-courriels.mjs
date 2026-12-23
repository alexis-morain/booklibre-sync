#!/usr/bin/env node
// L'aperçu des e-mails, pour l'œil : chaque e-mail, en français et en
// anglais, écrit en `.html` dans `apercus/` (ignoré par git), avec un
// sommaire `apercus/index.html`. Données d'exemple seulement, aucun secret,
// aucun réseau. Le code TypeScript passe par esbuild (déjà là par wrangler).
//
//   npm run apercu-courriels

import { build } from "esbuild";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const racine = join(dirname(fileURLToPath(import.meta.url)), "..");
const sortie = join(racine, "apercus");
const temp = join(racine, "node_modules", ".cache", "apercu-courriels.mjs");

await build({
  entryPoints: [join(racine, "src", "courriels.ts")],
  bundle: true,
  format: "esm",
  platform: "neutral",
  outfile: temp,
  logLevel: "error",
});
const { rediger } = await import(`${pathToFileURL(temp).href}?t=${Date.now()}`);

const LIEN = "https://sync.booklibre.app/garder/exemple";
const ALBUMS = [
  { titre: "Japon, juin 2019", photos: 300, octets: 1.1e9 },
  { titre: "Kyoto, les jardins", photos: 142, octets: 7.2e8 },
];
const EXEMPLES = [
  { genre: "code_connexion", code: "042917" },
  { genre: "code_suppression", code: "042917" },
  { genre: "nouvel_appareil", appareil: "iPhone de Camille", plateforme: "ios", quand: "2026-12-22T10:01:00.000Z" },
  { genre: "rappel_j30", depuis: "2027-06-22T08:00:00.000Z", echeance: "2027-12-22T00:00:00.000Z", dernierRappel: "2027-12-15T00:00:00.000Z", lien: LIEN, albums: ALBUMS },
  { genre: "rappel_j7", echeance: "2027-12-22T00:00:00.000Z", lien: LIEN, albums: ALBUMS },
  { genre: "copie_effacee", compteSupprimeLe: "2028-01-21T00:00:00.000Z" },
  { genre: "suspension", motif: "Un album contient des photos publiées sans l'accord de leur auteur.", depuis: "2027-01-10T00:00:00.000Z" },
];

rmSync(sortie, { recursive: true, force: true });
mkdirSync(sortie, { recursive: true });
const sommaire = [];
for (const c of EXEMPLES) {
  for (const langue of ["fr", "en"]) {
    const { subject, text, html } = rediger(c, langue);
    const nom = `${c.genre}-${langue}`;
    writeFileSync(join(sortie, `${nom}.html`), html);
    writeFileSync(join(sortie, `${nom}.txt`), `Subject: ${subject}\n\n${text}`);
    sommaire.push(`<li><a href="${nom}.html">${nom}</a> (<a href="${nom}.txt">texte</a>) : ${subject.replace(/[&<>]/g, "")}</li>`);
  }
}
writeFileSync(
  join(sortie, "index.html"),
  `<!DOCTYPE html><meta charset="utf-8"><title>Aperçu des e-mails</title><ul style="font-family:system-ui;line-height:1.8">${sommaire.join("")}</ul>`,
);
rmSync(temp, { force: true });
console.log(`${EXEMPLES.length * 2} e-mails écrits dans ${sortie}`);
