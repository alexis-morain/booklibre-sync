#!/usr/bin/env node
// Y28, à mesurer au sandbox (pas exécuté en S-s3) : ce que R2 applique d'un
// PUT présigné dont `content-length` et `content-type` sont signés, comme le
// Worker les signe (`src/stockage.ts`). Le Worker ne s'y fie pas : `commit`
// revérifie taille, empreinte et format. La mesure dit seulement ce que R2
// refuse de lui-même, pour le noter dans `docs/mesures/`.
//
//   export NODE_OPTIONS=--dns-result-order=ipv4first
//   R2_ACCOUNT_ID=c1ff7348bd271fe738eea4467e6d4d88 R2_ACCESS_KEY_ID=… R2_SECRET_ACCESS_KEY=… \
//     node scripts/mesure-presigne.mjs > docs/mesures/<date>-presigne-r2.json
//
// Bucket : `booklibre-sync-sandbox` (jamais le réel : le script refuse un
// autre nom). Clés sous `u/mesure-presigne/`, effacées à la fin, et de toute
// façon ramassées par le cron des orphelins et la règle d'un jour. N'affiche
// ni clé ni signature : seulement les cas et les statuts.

import { AwsClient } from "aws4fetch";
import { randomBytes } from "node:crypto";

const BUCKET = process.env.R2_BUCKET ?? "booklibre-sync-sandbox";
if (BUCKET !== "booklibre-sync-sandbox") {
  console.error("mesure-presigne : le sandbox seulement");
  process.exit(2);
}
const compte = process.env.R2_ACCOUNT_ID ?? "";
const id = process.env.R2_ACCESS_KEY_ID ?? "";
const secret = process.env.R2_SECRET_ACCESS_KEY ?? "";
if (!/^[0-9a-f]{32}$/.test(compte) || !/^[0-9a-f]{32}$/.test(id) || !/^[0-9a-f]{64}$/.test(secret)) {
  console.error("mesure-presigne : R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY attendus dans l'environnement");
  process.exit(2);
}

const aws = new AwsClient({ accessKeyId: id, secretAccessKey: secret, service: "s3", region: "auto" });
const origine = `https://${compte}.eu.r2.cloudflarestorage.com`;
const cle = () => `u/mesure-presigne/${randomBytes(16).toString("hex")}`;

/** L'URL présignée telle que le Worker la fabrique. */
async function presigner(k, octets, duree = 1800) {
  const u = new URL(`${origine}/${BUCKET}/${k}`);
  u.searchParams.set("X-Amz-Expires", String(duree));
  const entetes = { "content-length": String(octets), "content-type": "application/octet-stream" };
  const s = await aws.sign(new Request(u.toString(), { method: "PUT", headers: entetes }), { aws: { signQuery: true, allHeaders: true } });
  return s.url;
}

async function taille(k) {
  const r = await aws.fetch(`${origine}/${BUCKET}/${k}`, { method: "HEAD" });
  return r.status === 200 ? Number(r.headers.get("content-length")) : null;
}

const N = 4096;
const corps = (n) => randomBytes(n);
const cas = [
  { cas: "conforme", signe: N, envoye: N, type: "application/octet-stream" },
  { cas: "corps plus court que la taille signée", signe: N, envoye: N - 1, type: "application/octet-stream" },
  { cas: "corps plus long que la taille signée", signe: N, envoye: N + 1, type: "application/octet-stream" },
  { cas: "corps 1 000 fois plus gros", signe: N, envoye: N * 1000, type: "application/octet-stream" },
  { cas: "autre content-type", signe: N, envoye: N, type: "image/jpeg" },
  { cas: "sans content-type", signe: N, envoye: N, type: null },
  { cas: "URL expirée (1 s, envoyée après 3 s)", signe: N, envoye: N, type: "application/octet-stream", duree: 1, attente: 3000 },
];

const resultats = [];
const aEffacer = [];
for (const c of cas) {
  const k = cle();
  aEffacer.push(k);
  const url = await presigner(k, c.signe, c.duree);
  if (c.attente) await new Promise((r) => setTimeout(r, c.attente));
  const headers = c.type ? { "content-type": c.type } : {};
  let statut;
  try {
    // fetch pose content-length depuis le corps : c'est ce qu'un client honnête ou non enverrait.
    const r = await fetch(url, { method: "PUT", headers, body: corps(c.envoye) });
    statut = r.status;
    await r.text();
  } catch (e) {
    statut = `exception ${e?.cause?.code ?? e?.name ?? "?"}`;
  }
  resultats.push({ cas: c.cas, taille_signee: c.signe, taille_envoyee: c.envoye, statut, octets_stockes: await taille(k) });
}

for (const k of aEffacer) await aws.fetch(`${origine}/${BUCKET}/${k}`, { method: "DELETE" });

console.log(
  JSON.stringify(
    {
      date: new Date().toISOString(),
      quoi: "Y28 : ce que R2 applique d'un PUT présigné à content-length et content-type signés (bucket booklibre-sync-sandbox, juridiction eu)",
      resultats,
    },
    null,
    2,
  ),
);
