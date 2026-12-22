// Y26 à Y30, Y33, Y34, Y19 : les photos d'un compte, côté serveur. R2 est le
// bucket local du pool vitest ; la copie S3 passe par le faux S3 de `aide.ts`.

import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { PHOTOS } from "../src/config";
import { annoncer, avancer, banc, compteAvecPhotos, deposer, empreinte, monter, octets, porteur, viderBase, type Annonce } from "./aide";

beforeEach(viderBase);

type Debut = { photos: Annonce[]; quota: { used_bytes: number; reserved_bytes: number; limit_bytes: number; photos: number } };
type Fin = { results: { upload_id: string; state: string; reason?: string; sha256?: string }[] };

const compter = async (t: string) => (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${t}`).first<number>("n"))!;
const objet = async (cle: string) => env.PHOTOS!.head(cle);
const compte = (id: string) =>
  env.DB.prepare("SELECT octets_utilises AS u, octets_reserves AS r, last_sync_at AS s FROM accounts WHERE account_id = ?")
    .bind(id)
    .first<{ u: number; r: number; s: string | null }>();

describe("Y26 : une photo par compte, aucune déduplication entre comptes", () => {
  it("oracle d'empreinte : la photo de A ne dit rien à B, ni à begin ni à urls", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b, "a@exemple.fr");
    const photo = octets(5000, 1);
    expect((await monter(b, a.jeton, [photo]))[0]!.state).toBe("ready");
    const sha = await empreinte(photo);
    expect(await objet(`a/${a.id}/p/${sha}`)).not.toBeNull();

    avancer(b, 61);
    const bob = await compteAvecPhotos(b, "b@exemple.fr", "198.51.100.9");
    const r = (await (await annoncer(b, bob.jeton, [{ sha256: sha, size: photo.byteLength }])).json()) as Debut;
    // B doit envoyer ses propres octets : « upload », comme pour une empreinte que personne n'a.
    expect(r.photos[0]!.state).toBe("upload");
    expect(r.photos[0]!.url).toContain(`/u/${bob.id}/`);
    const inconnue = "0".repeat(64);
    const u = (await (await b.appel("POST", "/v1/photos/urls", { sha256: [sha, inconnue] }, porteur(bob.jeton))).json()) as { urls: unknown[]; missing: string[] };
    expect(u.urls).toEqual([]);
    expect(u.missing).toEqual([sha, inconnue]);
    // Et B la monte sous sa propre clé : deux objets, deux lignes.
    await deposer(r.photos[0]!, photo);
    const c = (await (await b.appel("POST", "/v1/photos/commit", { upload_ids: [r.photos[0]!.upload_id] }, porteur(bob.jeton))).json()) as Fin;
    expect(c.results[0]!.state).toBe("ready");
    expect(await objet(`a/${bob.id}/p/${sha}`)).not.toBeNull();
    expect(await compter("photos")).toBe(2);
  });

  it("dans un compte, une photo déjà prête n'est ni réservée ni renvoyée", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    const photo = octets(3000, 2);
    await monter(b, a.jeton, [photo]);
    const r = (await (await annoncer(b, a.jeton, [{ sha256: await empreinte(photo), size: 3000 }])).json()) as Debut;
    expect(r.photos).toEqual([{ sha256: await empreinte(photo), state: "present" }]);
    expect(r.quota).toEqual({ used_bytes: 3000, reserved_bytes: 0, limit_bytes: 5_000_000_000, photos: 1 });
  });
});

describe("Y27 : toute clé est construite par le Worker", () => {
  it("empreintes et identifiants hors motif : 400, rien de réservé", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    const sha = "a".repeat(64);
    const mauvais: unknown[] = [
      { photos: [{ sha256: "../../a/x/p/" + "a".repeat(52), size: 10 }] },
      { photos: [{ sha256: "A".repeat(64), size: 10 }] },
      { photos: [{ sha256: "a".repeat(63), size: 10 }] },
      { photos: [{ sha256: sha, size: 10, key: "a/x" }] },
      { photos: [{ sha256: sha, size: 0 }] },
      { photos: [{ sha256: sha, size: 1.5 }] },
      { photos: [{ sha256: sha, size: "10" }] },
      { photos: [{ sha256: sha, size: 10 }, { sha256: sha, size: 10 }] },
      { photos: [] },
      { photos: Array.from({ length: 101 }, (_, i) => ({ sha256: i.toString(16).padStart(64, "0"), size: 1 })) },
      { photos: [{ sha256: sha, size: 10 }], account_id: "x" },
      { photos: {} },
    ];
    for (const corps of mauvais) expect((await b.appel("POST", "/v1/photos/begin", corps, porteur(a.jeton))).status, JSON.stringify(corps).slice(0, 80)).toBe(400);
    for (const corps of [{ upload_ids: ["../x"] }, { upload_ids: ["A".repeat(32)] }, { upload_ids: [] }, { upload_ids: ["a".repeat(32), "a".repeat(32)] }, { ids: ["a".repeat(32)] }]) {
      expect((await b.appel("POST", "/v1/photos/commit", corps, porteur(a.jeton))).status).toBe(400);
    }
    for (const corps of [{ sha256: ["x"] }, { sha256: [] }, { sha256: Array.from({ length: 51 }, (_, i) => i.toString(16).padStart(64, "0")) }]) {
      expect((await b.appel("POST", "/v1/photos/urls", corps, porteur(a.jeton))).status).toBe(400);
    }
    expect(await compter("envois")).toBe(0);
    expect((await compte(a.id))!.r).toBe(0);
  });

  it("sans session, 401 sur les quatre routes", async () => {
    const b = banc();
    for (const [m, p, c] of [
      ["POST", "/v1/photos/begin", { photos: [] }],
      ["POST", "/v1/photos/commit", { upload_ids: [] }],
      ["POST", "/v1/photos/urls", { sha256: [] }],
      ["GET", "/v1/quota", undefined],
    ] as const) {
      const r = await b.appel(m, p, c);
      expect(r.status).toBe(401);
      expect(await r.text()).toBe('{"error":"unauthenticated"}');
    }
  });
});

describe("Y28 : le PUT présigné", () => {
  it("30 min, une photo, taille et type signés, clé provisoire aléatoire, rien de gardé ni de journalisé", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    const photo = octets(4096, 3);
    const r = (await (await annoncer(b, a.jeton, [{ sha256: await empreinte(photo), size: 4096 }])).json()) as Debut;
    const p = r.photos[0]!;
    expect(p.state).toBe("upload");
    expect(p.upload_id).toMatch(/^[0-9a-f]{32}$/);
    expect(p.headers).toEqual({ "content-length": "4096", "content-type": "application/octet-stream" });
    expect(p.expires_at).toBe("2026-12-22T10:30:00.000Z");
    const u = new URL(p.url!);
    expect(u.hostname).toBe(`${env.R2_ACCOUNT_ID}.eu.r2.cloudflarestorage.com`);
    expect(u.pathname).toBe(`/booklibre-sync-sandbox/u/${a.id}/${p.upload_id}`);
    expect(u.searchParams.get("X-Amz-Expires")).toBe("1800");
    expect(u.searchParams.get("X-Amz-SignedHeaders")).toBe("content-length;content-type;host");
    expect(u.searchParams.get("X-Amz-Algorithm")).toBe("AWS4-HMAC-SHA256");
    // Ni l'URL, ni la signature, ni l'identifiant ne sont gardés ou journalisés.
    const envoi = await env.DB.prepare("SELECT * FROM envois").first<Record<string, unknown>>();
    expect(Object.keys(envoi!).sort()).toEqual(["account_id", "cree_le", "etat", "expire_le", "sha256", "taille", "upload_id"]);
    const tout = b.journal.join("\n");
    for (const x of [p.upload_id!, u.searchParams.get("X-Amz-Signature")!, a.id]) expect(tout).not.toContain(x);
    // Deux annonces de la même taille n'ont pas la même clé.
    const autre = octets(4096, 4);
    const r2 = (await (await annoncer(b, a.jeton, [{ sha256: await empreinte(autre), size: 4096 }])).json()) as Debut;
    expect(r2.photos[0]!.upload_id).not.toBe(p.upload_id);
  });
});

describe("Y29 : la réservation de quota", () => {
  it("un lot qui dépasse est refusé entier, avec la place restante ; rien n'est signé", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    await env.DB.prepare("UPDATE accounts SET octets_utilises = ? WHERE account_id = ?").bind(4_950_000_000, a.id).run();
    const lot = [
      { sha256: "1".repeat(64), size: 30_000_000 },
      { sha256: "2".repeat(64), size: 30_000_000 },
    ];
    const r = await annoncer(b, a.jeton, lot);
    expect(r.status).toBe(507);
    expect(await r.json()).toEqual({ error: "quota_exceeded", available_bytes: 50_000_000, requested_bytes: 60_000_000 });
    expect(await compter("envois")).toBe(0);
    expect((await compte(a.id))!.r).toBe(0);
    // Le lot réduit passe.
    expect((await annoncer(b, a.jeton, lot.slice(0, 1))).status).toBe(200);
    expect((await compte(a.id))!.r).toBe(30_000_000);
  });

  it("course : deux lots qui dépasseraient ensemble, un seul passe", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    await env.DB.prepare("UPDATE accounts SET octets_utilises = ? WHERE account_id = ?").bind(4_900_000_000, a.id).run();
    const lot = (c: string) => Array.from({ length: 10 }, (_, i) => ({ sha256: `${c}${i}`.padEnd(64, c), size: 6_000_000 }));
    const [x, y] = await Promise.all([annoncer(b, a.jeton, lot("a")), annoncer(b, a.jeton, lot("b"))]);
    expect([x.status, y.status].sort()).toEqual([200, 507]);
    const c = (await compte(a.id))!;
    expect(c.r).toBe(60_000_000);
    expect(c.u + c.r).toBeLessThanOrEqual(5_000_000_000);
    expect(await compter("envois")).toBe(10);
  });

  it("100 Mo par photo (Y36) : 413 au-delà, l'octet près", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    const r = await annoncer(b, a.jeton, [{ sha256: "c".repeat(64), size: PHOTOS.tailleMax + 1 }]);
    expect(r.status).toBe(413);
    expect(await r.json()).toEqual({ error: "photo_too_large", max_bytes: 100_000_000 });
    expect((await annoncer(b, a.jeton, [{ sha256: "c".repeat(64), size: PHOTOS.tailleMax }])).status).toBe(200);
  });
});

describe("Y30 : le commit vérifie tout", () => {
  async function unEnvoi(corpsAnnonce: Uint8Array, corpsDepose: Uint8Array) {
    const b = banc();
    const a = await compteAvecPhotos(b);
    const r = (await (await annoncer(b, a.jeton, [{ sha256: await empreinte(corpsAnnonce), size: corpsAnnonce.byteLength }])).json()) as Debut;
    const cle = await deposer(r.photos[0]!, corpsDepose);
    const c = await b.appel("POST", "/v1/photos/commit", { upload_ids: [r.photos[0]!.upload_id] }, porteur(a.jeton));
    return { b, a, cle, sha: await empreinte(corpsAnnonce), fin: ((await c.json()) as Fin).results[0]! };
  }

  it("le bon corps : copié sous a/<compte>/p/<sha256>, provisoire supprimé, compteurs basculés", async () => {
    const photo = octets(10_000, 5);
    const { a, cle, sha, fin } = await unEnvoi(photo, photo);
    expect(fin).toMatchObject({ state: "ready", sha256: sha });
    expect(await objet(cle)).toBeNull();
    const o = await env.PHOTOS!.get(`a/${a.id}/p/${sha}`);
    expect(new Uint8Array(await o!.arrayBuffer())).toEqual(photo);
    expect(await compte(a.id)).toMatchObject({ u: 10_000, r: 0 });
    expect(await compter("envois")).toBe(0);
  });

  it("une taille différente de l'annoncée : refusé, supprimé aussitôt, réservation rendue", async () => {
    const photo = octets(10_000, 6);
    const { a, cle, fin } = await unEnvoi(photo, photo.subarray(0, 9_999));
    expect(fin).toMatchObject({ state: "rejected", reason: "size_mismatch" });
    expect(await objet(cle)).toBeNull();
    expect(await compte(a.id)).toMatchObject({ u: 0, r: 0 });
    expect(await compter("photos")).toBe(0);
  });

  it("un corps qui n'est pas l'empreinte déclarée : refusé", async () => {
    const photo = octets(10_000, 7);
    const autre = octets(10_000, 8);
    const { a, cle, fin } = await unEnvoi(photo, autre);
    expect(fin).toMatchObject({ state: "rejected", reason: "hash_mismatch" });
    expect(await objet(cle)).toBeNull();
    expect(await compte(a.id)).toMatchObject({ u: 0, r: 0 });
    const liste = await env.PHOTOS!.list({ prefix: "a/" });
    expect(liste.objects).toEqual([]);
  });

  for (const [nom, tete] of [
    ["un PDF", [...new TextEncoder().encode("%PDF-1.7\n")]],
    ["un zip", [0x50, 0x4b, 0x03, 0x04]],
    ["un AVIF", [0, 0, 0, 0x1c, ...new TextEncoder().encode("ftypavif"), 0, 0, 0, 0, ...new TextEncoder().encode("avifmif1miaf")]],
    ["une vidéo MP4", [0, 0, 0, 0x18, ...new TextEncoder().encode("ftypisom"), 0, 0, 2, 0, ...new TextEncoder().encode("isomiso2")]],
    ["un exécutable", [0x7f, 0x45, 0x4c, 0x46]],
  ] as const) {
    it(`${nom} déguisé en photo, empreinte juste : refusé pour son format`, async () => {
      const faux = octets(10_000, 9, tete);
      const { a, cle, fin } = await unEnvoi(faux, faux);
      expect(fin).toMatchObject({ state: "rejected", reason: "unsupported_format" });
      expect(await objet(cle)).toBeNull();
      expect(await compte(a.id)).toMatchObject({ u: 0, r: 0 });
    });
  }

  it("rien de déposé : not_uploaded, l'envoi reste ouvert ; puis le dépôt passe", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    const photo = octets(2000, 10);
    const r = (await (await annoncer(b, a.jeton, [{ sha256: await empreinte(photo), size: 2000 }])).json()) as Debut;
    const id = r.photos[0]!.upload_id!;
    const c1 = (await (await b.appel("POST", "/v1/photos/commit", { upload_ids: [id] }, porteur(a.jeton))).json()) as Fin;
    expect(c1.results[0]!.state).toBe("not_uploaded");
    await deposer(r.photos[0]!, photo);
    const c2 = (await (await b.appel("POST", "/v1/photos/commit", { upload_ids: [id] }, porteur(a.jeton))).json()) as Fin;
    expect(c2.results[0]!.state).toBe("ready");
    // Rejoué : déjà rangé, inconnu.
    const c3 = (await (await b.appel("POST", "/v1/photos/commit", { upload_ids: [id] }, porteur(a.jeton))).json()) as Fin;
    expect(c3.results[0]!.state).toBe("unknown");
    expect(await compte(a.id)).toMatchObject({ u: 2000, r: 0 });
  });

  it("un PUT glissé pendant la vérification fait échouer la copie (ETag) : retry, rien de rangé", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    const photo = octets(2000, 11);
    const r = (await (await annoncer(b, a.jeton, [{ sha256: await empreinte(photo), size: 2000 }])).json()) as Debut;
    const cle = await deposer(r.photos[0]!, photo);
    b.s3.avant = async () => {
      await env.PHOTOS!.put(cle, octets(2000, 12));
    };
    const c = (await (await b.appel("POST", "/v1/photos/commit", { upload_ids: [r.photos[0]!.upload_id] }, porteur(a.jeton))).json()) as Fin;
    expect(c.results[0]!.state).toBe("retry");
    expect(await compter("photos")).toBe(0);
    expect((await env.PHOTOS!.list({ prefix: "a/" })).objects).toEqual([]);
    // L'envoi reste ouvert : le commit suivant relit le corps qui est là, et le refuse.
    b.s3.avant = null;
    const c2 = (await (await b.appel("POST", "/v1/photos/commit", { upload_ids: [r.photos[0]!.upload_id] }, porteur(a.jeton))).json()) as Fin;
    expect(c2.results[0]).toMatchObject({ state: "rejected", reason: "hash_mismatch" });
  });

  it("S3 en panne : retry, la réservation tient", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    const photo = octets(2000, 13);
    const r = (await (await annoncer(b, a.jeton, [{ sha256: await empreinte(photo), size: 2000 }])).json()) as Debut;
    await deposer(r.photos[0]!, photo);
    b.s3.panne = 500;
    const c = (await (await b.appel("POST", "/v1/photos/commit", { upload_ids: [r.photos[0]!.upload_id] }, porteur(a.jeton))).json()) as Fin;
    expect(c.results[0]!.state).toBe("retry");
    expect(await compte(a.id)).toMatchObject({ u: 0, r: 2000 });
    b.s3.panne = null;
    const c2 = (await (await b.appel("POST", "/v1/photos/commit", { upload_ids: [r.photos[0]!.upload_id] }, porteur(a.jeton))).json()) as Fin;
    expect(c2.results[0]!.state).toBe("ready");
  });

  it("la même photo montée deux fois en parallèle : une ligne, comptée une fois", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    const photo = octets(2000, 14);
    const item = [{ sha256: await empreinte(photo), size: 2000 }];
    const r1 = (await (await annoncer(b, a.jeton, item)).json()) as Debut;
    // Une reprise rend le même envoi ; on en force un second, comme deux appareils.
    await env.DB.prepare("UPDATE envois SET etat = 'verification'").run();
    const r2 = (await (await annoncer(b, a.jeton, item)).json()) as Debut;
    await env.DB.prepare("UPDATE envois SET etat = 'attente'").run();
    expect(r2.photos[0]!.upload_id).not.toBe(r1.photos[0]!.upload_id);
    await deposer(r1.photos[0]!, photo);
    await deposer(r2.photos[0]!, photo);
    const c = (await (await b.appel("POST", "/v1/photos/commit", { upload_ids: [r1.photos[0]!.upload_id, r2.photos[0]!.upload_id] }, porteur(a.jeton))).json()) as Fin;
    expect(c.results.map((x) => x.state)).toEqual(["ready", "ready"]);
    expect(await compte(a.id)).toMatchObject({ u: 2000, r: 0 });
    expect(await compter("photos")).toBe(1);
  });
});

describe("Y30 : une exception pendant le commit", () => {
  it("rend retry et laisse l'envoi en attente : begin le reprend, rien de réservé deux fois", async () => {
    const vrai = env.PHOTOS!;
    let panne = true;
    const photos = {
      get: async (k: string) => {
        if (panne) throw new Error("flux R2 rompu");
        return vrai.get(k);
      },
      head: (k: string) => vrai.head(k),
      put: (k: string, v: ArrayBuffer | Uint8Array) => vrai.put(k, v),
      delete: (k: string | string[]) => vrai.delete(k),
      list: (o: R2ListOptions) => vrai.list(o),
    } as unknown as R2Bucket;
    const b = banc({ PHOTOS: photos });
    const a = await compteAvecPhotos(b);
    const photo = octets(2000, 30);
    const item = [{ sha256: await empreinte(photo), size: 2000 }];
    const r = (await (await annoncer(b, a.jeton, item)).json()) as Debut;
    await deposer(r.photos[0]!, photo);
    const c = await b.appel("POST", "/v1/photos/commit", { upload_ids: [r.photos[0]!.upload_id] }, porteur(a.jeton));
    expect(c.status).toBe(200);
    expect(((await c.json()) as Fin).results[0]!.state).toBe("retry");
    expect(await env.DB.prepare("SELECT etat FROM envois").first<string>("etat")).toBe("attente");
    expect(b.journal).toContain(JSON.stringify({ evt: "commit_exception" }));
    const r2 = (await (await annoncer(b, a.jeton, item)).json()) as Debut;
    expect(r2.photos[0]!.upload_id).toBe(r.photos[0]!.upload_id);
    expect((await compte(a.id))!.r).toBe(2000);
    panne = false;
    const c2 = (await (await b.appel("POST", "/v1/photos/commit", { upload_ids: [r.photos[0]!.upload_id] }, porteur(a.jeton))).json()) as Fin;
    expect(c2.results[0]!.state).toBe("ready");
  });
});

describe("begin pour un compte qui vient de demander sa suppression", () => {
  it("401, ni 503 ni alerte de plafond global", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    await env.DB.prepare("UPDATE accounts SET state = 'suppression_demandee'").run();
    const { begin } = await import("../src/photos");
    const { creerCtx } = await import("../src/contexte");
    const { lireConfig } = await import("../src/config");
    const ctx = creerCtx(lireConfig(b.env)!, env.DB, { maintenant: () => new Date(b.horloge.maintenant), journal: () => {}, attendre: () => {}, transportR2: b.s3.transport });
    const req = new Request("https://sync.test/v1/photos/begin", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ photos: [{ sha256: "1".repeat(64), size: 10 }] }),
    });
    const r = await begin(ctx, { accountId: a.id, jetonSha256: "x", email: "a@exemple.fr", appareil: "Mac d'essai", plateforme: "macos" }, req);
    expect(r.status).toBe(401);
    expect(b.email.envoyes.filter((m) => m.to === "alerts@booklibre.app")).toEqual([]);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM alertes").first<number>("n")).toBe(0);
  });
});

describe("Y19 : IDOR", () => {
  it("l'envoi de A, commis par B : « unknown », comme un identifiant au hasard ; rien ne bouge chez A", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b, "a@exemple.fr");
    const photo = octets(2000, 15);
    const r = (await (await annoncer(b, a.jeton, [{ sha256: await empreinte(photo), size: 2000 }])).json()) as Debut;
    await deposer(r.photos[0]!, photo);
    avancer(b, 61);
    const bob = await compteAvecPhotos(b, "b@exemple.fr", "198.51.100.9");
    const hasard = "f".repeat(32);
    const c = (await (await b.appel("POST", "/v1/photos/commit", { upload_ids: [r.photos[0]!.upload_id, hasard] }, porteur(bob.jeton))).json()) as Fin;
    expect(c.results).toEqual([
      { upload_id: r.photos[0]!.upload_id, state: "unknown" },
      { upload_id: hasard, state: "unknown" },
    ]);
    expect(await compter("photos")).toBe(0);
    expect((await env.DB.prepare("SELECT etat FROM envois").first<string>("etat"))).toBe("attente");
    // A le commet ensuite normalement.
    const c2 = (await (await b.appel("POST", "/v1/photos/commit", { upload_ids: [r.photos[0]!.upload_id] }, porteur(a.jeton))).json()) as Fin;
    expect(c2.results[0]!.state).toBe("ready");
    expect(await objet(`a/${bob.id}/p/${await empreinte(photo)}`)).toBeNull();
  });
});

describe("Y33 : le plafond global de 500 Go", () => {
  async function remplir(n: number) {
    // n comptes pleins à 5 Go, insérés à la main.
    const lignes = Array.from({ length: n }, (_, i) =>
      env.DB.prepare(
        `INSERT INTO accounts (account_id, email, cree_le, state, conditions_version, conditions_acceptees_le, octets_utilises)
         VALUES (?, ?, '2026-12-01T00:00:00.000Z', 'actif', '2026-12-22', '2026-12-01T00:00:00.000Z', 5000000000)`,
      ).bind(i.toString(16).padStart(32, "e"), `plein${i}@exemple.fr`),
    );
    await env.DB.batch(lignes);
  }

  it("à 80 %, une alerte une fois par jour ; au plafond, 503 et rien de réservé", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    await remplir(80);
    expect((await annoncer(b, a.jeton, [{ sha256: "1".repeat(64), size: 1000 }])).status).toBe(200);
    expect((await annoncer(b, a.jeton, [{ sha256: "2".repeat(64), size: 1000 }])).status).toBe(200);
    const alertes = b.email.envoyes.filter((m) => m.to === "alerts@booklibre.app");
    expect(alertes).toHaveLength(1);
    expect(alertes[0]!.subject).toContain("stockage_global");
    await env.DB.prepare("UPDATE accounts SET octets_utilises = 6250000000 WHERE email LIKE 'plein%'").run();
    // 80 × 6,25 Go = 500 Go : plus un octet.
    const r = await annoncer(b, a.jeton, [{ sha256: "3".repeat(64), size: 1000 }]);
    expect(r.status).toBe(503);
    expect(await r.text()).toBe('{"error":"unavailable"}');
    expect((await compte(a.id))!.r).toBe(2000);
  });
});

describe("Y34 : les plafonds par compte", () => {
  it("600 photos annoncées par heure : le septième lot de 100 est refusé, sans rien réserver", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    const lot = (k: number) => Array.from({ length: 100 }, (_, i) => ({ sha256: (k * 1000 + i).toString(16).padStart(64, "0"), size: 1 }));
    for (let k = 0; k < 6; k++) expect((await annoncer(b, a.jeton, lot(k))).status).toBe(200);
    const r = await annoncer(b, a.jeton, lot(6));
    expect(r.status).toBe(429);
    expect((await compte(a.id))!.r).toBe(600);
    avancer(b, 3600);
    expect((await annoncer(b, a.jeton, lot(6))).status).toBe(200);
  });

  it("2 000 URL GET par heure ; 15 minutes ; seulement les photos prêtes du compte", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    const photo = octets(1000, 16);
    await monter(b, a.jeton, [photo]);
    const sha = await empreinte(photo);
    const r = (await (await b.appel("POST", "/v1/photos/urls", { sha256: [sha] }, porteur(a.jeton))).json()) as { urls: { sha256: string; url: string }[]; expires_at: string };
    const u = new URL(r.urls[0]!.url);
    expect(u.pathname).toBe(`/booklibre-sync-sandbox/a/${a.id}/p/${sha}`);
    expect(u.searchParams.get("X-Amz-Expires")).toBe("900");
    expect(r.expires_at).toBe("2026-12-22T10:15:00.000Z");
    const cinquante = Array.from({ length: 50 }, (_, i) => (i === 0 ? sha : i.toString(16).padStart(64, "0")));
    // 1 déjà pris + 39 × 50 = 1 951 ; le suivant (2 001) passe la borne.
    for (let i = 0; i < 39; i++) expect((await b.appel("POST", "/v1/photos/urls", { sha256: cinquante }, porteur(a.jeton))).status).toBe(200);
    expect((await b.appel("POST", "/v1/photos/urls", { sha256: cinquante }, porteur(a.jeton))).status).toBe(429);
    expect((await b.appel("POST", "/v1/photos/urls", { sha256: cinquante.slice(0, 49) }, porteur(a.jeton))).status).toBe(200);
  });
});

describe("Q24 : toute route de photos est une synchronisation", () => {
  it("begin, commit, urls et quota remettent last_sync_at à l'heure de l'appel", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    expect((await compte(a.id))!.s).toBeNull();
    const photo = octets(1000, 17);
    await annoncer(b, a.jeton, [{ sha256: await empreinte(photo), size: 1000 }]);
    expect((await compte(a.id))!.s).toBe("2026-12-22T10:00:00.000Z");
    avancer(b, 60);
    await b.appel("POST", "/v1/photos/commit", { upload_ids: ["a".repeat(32)] }, porteur(a.jeton));
    expect((await compte(a.id))!.s).toBe("2026-12-22T10:01:00.000Z");
    avancer(b, 60);
    await b.appel("POST", "/v1/photos/urls", { sha256: ["a".repeat(64)] }, porteur(a.jeton));
    expect((await compte(a.id))!.s).toBe("2026-12-22T10:02:00.000Z");
    avancer(b, 60);
    const q = await b.appel("GET", "/v1/quota", undefined, porteur(a.jeton));
    expect(await q.json()).toEqual({ used_bytes: 0, reserved_bytes: 1000, limit_bytes: 5_000_000_000, photos: 0 });
    expect((await compte(a.id))!.s).toBe("2026-12-22T10:03:00.000Z");
  });
});
