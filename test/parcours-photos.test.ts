// Le parcours local de S-s3 : 20 photos montées, une coupure au milieu et la
// reprise, un quota dépassé refusé, la redescente par GET. Le bucket est celui
// de miniflare ; la copie S3 passe par le faux S3 de `aide.ts`.

import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { annoncer, avancer, banc, compteAvecPhotos, deposer, empreinte, octets, porteur, viderBase, type Annonce } from "./aide";

beforeEach(viderBase);

type Debut = { photos: Annonce[]; quota: { used_bytes: number; reserved_bytes: number; photos: number } };
type Fin = { results: { upload_id: string; state: string }[]; quota: { used_bytes: number; reserved_bytes: number; photos: number } };

describe("parcours : 20 photos, une coupure, la reprise, le quota, la redescente", () => {
  it("monte, reprend, refuse, redescend", { timeout: 60_000 }, async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    // Vingt photos de 20 à 39 Ko, JPEG et HEIC mêlés.
    const heic = [0, 0, 0, 0x18, ...[..."ftypheic"].map((c) => c.charCodeAt(0)), 0, 0, 0, 0, ...[..."mif1heic"].map((c) => c.charCodeAt(0))];
    const corps = Array.from({ length: 20 }, (_, i) => octets(20_000 + i * 1000, 100 + i, i % 2 ? heic : undefined));
    const items = await Promise.all(corps.map(async (o) => ({ sha256: await empreinte(o), size: o.byteLength })));
    const total = items.reduce((n, i) => n + i.size, 0);

    // 1. begin : vingt envois, réservés.
    const d1 = (await (await annoncer(b, a.jeton, items)).json()) as Debut;
    expect(d1.photos.every((p) => p.state === "upload")).toBe(true);
    expect(d1.quota.reserved_bytes).toBe(total);

    // 2. Douze PUT passent, puis la coupure : la treizième n'arrive qu'à moitié,
    //    le reste jamais. Le commit part pour les treize.
    for (let i = 0; i < 12; i++) await deposer(d1.photos[i]!, corps[i]!);
    await deposer(d1.photos[12]!, corps[12]!.subarray(0, 10_000));
    const c1 = (await (await b.appel("POST", "/v1/photos/commit", { upload_ids: d1.photos.slice(0, 13).map((p) => p.upload_id) }, porteur(a.jeton))).json()) as Fin;
    expect(c1.results.slice(0, 12).every((r) => r.state === "ready")).toBe(true);
    expect(c1.results[12]!.state).toBe("rejected");

    // 3. La reprise, vingt minutes plus tard : le même lot. Douze présentes ;
    //    les sept jamais envoyées reprennent leur envoi (même upload_id) ; la
    //    tronquée, refusée et rendue, en ouvre un neuf.
    avancer(b, 20 * 60);
    const d2 = (await (await annoncer(b, a.jeton, items)).json()) as Debut;
    expect(d2.photos.slice(0, 12).every((p) => p.state === "present")).toBe(true);
    expect(d2.photos.slice(13).map((p) => p.upload_id)).toEqual(d1.photos.slice(13).map((p) => p.upload_id));
    expect(d2.photos[12]!.upload_id).not.toBe(d1.photos[12]!.upload_id);
    // La réservation ne compte jamais deux fois.
    expect(d2.quota.reserved_bytes).toBe(items.slice(12).reduce((n, i) => n + i.size, 0));
    for (let i = 12; i < 20; i++) await deposer(d2.photos[i]!, corps[i]!);
    const c2 = (await (await b.appel("POST", "/v1/photos/commit", { upload_ids: d2.photos.slice(12).map((p) => p.upload_id) }, porteur(a.jeton))).json()) as Fin;
    expect(c2.results.every((r) => r.state === "ready")).toBe(true);
    expect(c2.quota).toMatchObject({ used_bytes: total, reserved_bytes: 0, photos: 20 });
    expect((await env.PHOTOS!.list({ prefix: `a/${a.id}/` })).objects).toHaveLength(20);
    expect((await env.PHOTOS!.list({ prefix: "u/" })).objects).toEqual([]);

    // 4. Un lot qui dépasse le quota : refusé entier, avec la place restante.
    const gros = [
      { sha256: "1".repeat(64), size: 100_000_000 },
      { sha256: "2".repeat(64), size: 100_000_000 },
    ];
    await env.DB.prepare("UPDATE accounts SET octets_utilises = octets_utilises + 4_850_000_000 WHERE account_id = ?").bind(a.id).run();
    const refus = await annoncer(b, a.jeton, gros);
    expect(refus.status).toBe(507);
    expect(await refus.json()).toEqual({ error: "quota_exceeded", available_bytes: 150_000_000 - total, requested_bytes: 200_000_000 });
    await env.DB.prepare("UPDATE accounts SET octets_utilises = octets_utilises - 4_850_000_000 WHERE account_id = ?").bind(a.id).run();

    // 5. La redescente, sur un autre appareil : vingt GET présignés, les octets à l'identique.
    avancer(b, 61);
    const iphone = (await compteAvecPhotos(b, "a@exemple.fr", "198.51.100.20")).jeton;
    const u = (await (await b.appel("POST", "/v1/photos/urls", { sha256: items.map((i) => i.sha256) }, porteur(iphone))).json()) as { urls: { sha256: string; url: string }[]; missing: string[] };
    expect(u.missing).toEqual([]);
    expect(u.urls).toHaveLength(20);
    for (const [i, x] of u.urls.entries()) {
      const cle = new URL(x.url).pathname.split("/").slice(2).join("/");
      expect(cle).toBe(`a/${a.id}/p/${items[i]!.sha256}`);
      const o = await env.PHOTOS!.get(cle);
      expect(new Uint8Array(await o!.arrayBuffer())).toEqual(corps[i]);
    }
  });
});
