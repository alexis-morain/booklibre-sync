// Y31, Y32, Y24 (R2) : les crons des photos et l'effacement d'un compte.

import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { PHOTOS } from "../src/config";
import { reconcilier } from "../src/crons";
import { creerCtx } from "../src/contexte";
import { lireConfig } from "../src/config";
import { annoncer, avancer, banc, compteAvecPhotos, deposer, empreinte, monter, octets, porteur, viderBase, type Annonce, type Banc } from "./aide";
import readme from "../README.md?raw";

beforeEach(viderBase);

const compter = async (t: string) => (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${t}`).first<number>("n"))!;
const cles = async (prefix: string) => (await env.PHOTOS!.list({ prefix })).objects.map((o) => o.key);
const reserve = async (id: string) => (await env.DB.prepare("SELECT octets_reserves AS r FROM accounts WHERE account_id = ?").bind(id).first<number>("r"))!;
const dernier = (b: Banc, cron: string) => JSON.parse([...b.journal].reverse().find((l) => l.includes(`"cron":"${cron}"`))!) as Record<string, unknown>;

describe("Y32 : les réservations et les orphelins", () => {
  it("une réservation vit 2 h : au passage suivant, rendue, son objet provisoire supprimé", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    const photo = octets(3000, 1);
    const r = (await (await annoncer(b, a.jeton, [{ sha256: await empreinte(photo), size: 3000 }])).json()) as { photos: Annonce[] };
    const cle = await deposer(r.photos[0]!, photo);
    avancer(b, 2 * 3600 - 60);
    await b.quart();
    expect(await reserve(a.id)).toBe(3000);
    avancer(b, 61);
    await b.quart();
    expect(await reserve(a.id)).toBe(0);
    expect(await compter("envois")).toBe(0);
    expect(await cles(cle)).toEqual([]);
    expect(dernier(b, "*/15 * * * *")).toMatchObject({ expires: 1 });
    // Le commit qui arrive après : inconnu.
    const c = (await (await b.appel("POST", "/v1/photos/commit", { upload_ids: [r.photos[0]!.upload_id] }, porteur(a.jeton))).json()) as { results: { state: string }[] };
    expect(c.results[0]!.state).toBe("unknown");
  });

  it("une reprise rallonge la réservation au lieu d'en prendre une seconde", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    const photo = octets(3000, 2);
    const item = [{ sha256: await empreinte(photo), size: 3000 }];
    const r1 = (await (await annoncer(b, a.jeton, item)).json()) as { photos: Annonce[] };
    avancer(b, 3600);
    const r2 = (await (await annoncer(b, a.jeton, item)).json()) as { photos: Annonce[] };
    expect(r2.photos[0]!.upload_id).toBe(r1.photos[0]!.upload_id);
    expect(await reserve(a.id)).toBe(3000);
    avancer(b, 3600 + 60);
    await b.quart();
    expect(await reserve(a.id)).toBe(3000);
  });

  it("un objet de u/ de plus de 3 h sans envoi vivant s'efface ; un plus jeune, ou vivant, reste", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    const photo = octets(3000, 3);
    const r = (await (await annoncer(b, a.jeton, [{ sha256: await empreinte(photo), size: 3000 }])).json()) as { photos: Annonce[] };
    const vivant = await deposer(r.photos[0]!, photo);
    // Un orphelin (PUT après la fin de son envoi), et une clé hors motif.
    await env.PHOTOS!.put(`u/${a.id}/${"b".repeat(32)}`, octets(10, 4));
    await env.PHOTOS!.put(`u/n-importe-quoi`, octets(10, 5));
    // La date de dépôt est celle de miniflare : l'horloge du cron avance de 3 h et plus.
    avancer(b, 0);
    await b.quart();
    expect((await cles("u/")).length).toBe(3);
    // Une reprise garde l'envoi vivant au-delà de 3 h ; l'objet vivant reste.
    b.horloge.maintenant = new Date(Date.now() + PHOTOS.orphelinS * 1000 + 60_000);
    await env.DB.prepare("UPDATE envois SET expire_le = ?").bind(new Date(Date.now() + 10 * 3600_000).toISOString()).run();
    await b.quart();
    expect(await cles("u/")).toEqual([vivant]);
    expect(dernier(b, "*/15 * * * *")).toMatchObject({ orphelins: 2 });
  });

  it("README : la règle de cycle de vie d'un jour sur u/ est écrite, pour les deux buckets", () => {
    for (const bucket of ["booklibre-sync-sandbox", "booklibre-sync-reel"]) {
      expect(readme).toContain(`wrangler r2 bucket lifecycle add ${bucket} provisoires-un-jour u/ --expire-days 1 --jurisdiction eu`);
    }
  });
});

describe("Y31 : la réconciliation du jour", () => {
  async function ctx(b: Banc) {
    return creerCtx(lireConfig(b.env)!, env.DB, { maintenant: () => new Date(b.horloge.maintenant), journal: () => {}, attendre: () => {}, transportR2: b.s3.transport });
  }

  it("tout concorde : zéro écart, aucune alerte", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    await monter(b, a.jeton, [octets(1000, 1), octets(2000, 2)]);
    b.horloge.maintenant = new Date(Date.now() + 2 * 3600_000);
    await b.cron();
    expect(dernier(b, "0 3 * * *").reconciliation).toEqual({ compteurs: 0, objets: 0, effaces: 0, albumsOrphelins: 0, references: 0, reserves: 0, complete: true });
    expect(b.email.envoyes.filter((m) => m.to === "alerts@booklibre.app")).toEqual([]);
  });

  it("compteur faux, objet sans ligne, ligne sans objet, taille différente : comptés, alerte, rien corrigé", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    const [p1, p2, p3] = [octets(1000, 1), octets(2000, 2), octets(3000, 3)];
    await monter(b, a.jeton, [p1, p2, p3]);
    await env.DB.prepare("UPDATE accounts SET octets_utilises = octets_utilises + 1").run();
    await env.PHOTOS!.delete(`a/${a.id}/p/${await empreinte(p1)}`);
    await env.PHOTOS!.put(`a/${a.id}/p/${await empreinte(p2)}`, octets(1999, 9));
    await env.PHOTOS!.put(`a/${a.id}/p/${"c".repeat(64)}`, octets(10, 9));
    await env.PHOTOS!.put(`a/hors-motif`, octets(10, 9));
    b.horloge.maintenant = new Date(Date.now() + 2 * 3600_000);
    await b.cron();
    expect(dernier(b, "0 3 * * *").reconciliation).toEqual({ compteurs: 1, objets: 4, effaces: 0, albumsOrphelins: 0, references: 0, reserves: 0, complete: true });
    const alerte = b.email.envoyes.find((m) => m.to === "alerts@booklibre.app");
    expect(alerte!.subject).toContain("ecart_stockage");
    expect((await env.PHOTOS!.list({ prefix: "a/" })).objects.length).toBe(4);
  });

  it("une réservation sans envoi, sans begin depuis 2 h, revient à la somme des envois vivants", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    const photo = octets(1000, 1);
    await annoncer(b, a.jeton, [{ sha256: await empreinte(photo), size: 1000 }]);
    // L'isolat tué entre la réservation et l'insertion des envois : 5 000 de trop.
    await env.DB.prepare("UPDATE accounts SET octets_reserves = octets_reserves + 5000").run();
    // Moins de 2 h après le dernier begin : rien n'est touché.
    avancer(b, 3600);
    expect((await reconcilier(await ctx(b), 10)).reserves).toBe(0);
    expect(await reserve(a.id)).toBe(6000);
    avancer(b, 3600);
    expect((await reconcilier(await ctx(b), 10)).reserves).toBe(1);
    expect(await reserve(a.id)).toBe(1000);
  });

  it("un objet de moins d'une heure n'est pas jugé (un commit copie avant d'écrire sa ligne)", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    await env.PHOTOS!.put(`a/${a.id}/p/${"d".repeat(64)}`, octets(10, 9));
    b.horloge.maintenant = new Date(Date.now());
    const r = await reconcilier(await ctx(b), 10);
    expect(r.objets).toBe(0);
  });

  it("les objets d'un compte qui n'existe plus s'effacent", async () => {
    const b = banc();
    const fantome = "9".repeat(32);
    await env.PHOTOS!.put(`a/${fantome}/p/${"e".repeat(64)}`, octets(10, 9));
    b.horloge.maintenant = new Date(Date.now() + 2 * 3600_000);
    const r = await reconcilier(await ctx(b), 10);
    expect(r).toMatchObject({ effaces: 1, objets: 0, complete: true });
    expect(await cles("a/")).toEqual([]);
  });

  it("une liste qui ne finit pas dans son budget le dit", { timeout: 60_000 }, async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    const lot = Array.from({ length: 1001 }, (_, i) => i);
    for (let i = 0; i < lot.length; i += 100) {
      await Promise.all(lot.slice(i, i + 100).map((k) => env.PHOTOS!.put(`a/${a.id}/p/${k.toString(16).padStart(64, "0")}`, octets(10, k))));
    }
    b.horloge.maintenant = new Date(Date.now() + 2 * 3600_000);
    const r = await reconcilier(await ctx(b), 1);
    expect(r.complete).toBe(false);
  });
});

describe("Y24 et S-s3 : l'effacement du compte efface ses photos", () => {
  async function supprimer(b: Banc, jeton: string, a: string) {
    avancer(b, 61);
    const s = await b.appel("POST", "/v1/account/delete/start", {}, porteur(jeton));
    const { challenge_id } = (await s.json()) as { challenge_id: string };
    return b.appel("DELETE", "/v1/account", { challenge_id, code: b.dernierCode(a) }, porteur(jeton));
  }

  it("a/<id>/ et u/<id>/ vidés, lignes effacées ; l'autre compte intact", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b, "a@exemple.fr");
    await monter(b, a.jeton, [octets(1000, 1), octets(2000, 2)]);
    const photo = octets(3000, 3);
    const r = (await (await annoncer(b, a.jeton, [{ sha256: await empreinte(photo), size: 3000 }])).json()) as { photos: Annonce[] };
    await deposer(r.photos[0]!, photo);
    avancer(b, 61);
    const bob = await compteAvecPhotos(b, "b@exemple.fr", "198.51.100.9");
    await monter(b, bob.jeton, [octets(1000, 1)]);
    expect((await supprimer(b, a.jeton, "a@exemple.fr")).status).toBe(202);
    expect(await cles(`a/${a.id}/`)).toEqual([]);
    expect(await cles(`u/${a.id}/`)).toEqual([]);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM photos WHERE account_id = ?").bind(a.id).first<number>("n")).toBe(0);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM envois WHERE account_id = ?").bind(a.id).first<number>("n")).toBe(0);
    expect(await cles(`a/${bob.id}/`)).toHaveLength(1);
    expect(await compter("accounts")).toBe(1);
  });

  it("par lots : un compte de 1 100 objets s'efface en deux passages, repris par le cron", { timeout: 60_000 }, async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    const n = 1100;
    for (let i = 0; i < n; i += 250) {
      await Promise.all(
        Array.from({ length: Math.min(250, n - i) }, (_, k) => env.PHOTOS!.put(`a/${a.id}/p/${(i + k).toString(16).padStart(64, "0")}`, octets(4, i + k))),
      );
    }
    // Un budget de deux opérations : une page de 1 000 listée et effacée par passage.
    const avant = PHOTOS.operationsR2ParPassage;
    (PHOTOS as { operationsR2ParPassage: number }).operationsR2ParPassage = 2;
    try {
      expect((await supprimer(b, a.jeton, "a@exemple.fr")).status).toBe(202);
      expect(b.journal).toContain(JSON.stringify({ evt: "effacement_reporte" }));
      expect((await cles(`a/${a.id}/`)).length).toBe(100);
      expect(await env.DB.prepare("SELECT state FROM accounts").first<string>("state")).toBe("suppression_demandee");
      (PHOTOS as { operationsR2ParPassage: number }).operationsR2ParPassage = avant;
      await b.quart();
      expect(await cles(`a/${a.id}/`)).toEqual([]);
      expect(await compter("accounts")).toBe(0);
    } finally {
      (PHOTOS as { operationsR2ParPassage: number }).operationsR2ParPassage = avant;
    }
  });
});
