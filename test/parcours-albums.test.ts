// Le parcours local de S-s4 : un album créé sur le Mac, modifié depuis deux
// appareils, le conflit, le choix, la version écartée relue, la suppression.

import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { ALBUM_ID, APPAREIL, avancer, banc, compteAvecPhotos, connecter, enveloppe, photosPretes, porteur, poserAlbum, viderBase } from "./aide";

beforeEach(viderBase);

type Conflit = { error: string; current: { version: number; device_name: string; platform: string; saved_at: string } };
type Lu = { version: number; state: string; device_name: string; envelope: ReturnType<typeof enveloppe> };

describe("parcours : deux appareils, un conflit, un choix, rien de perdu", () => {
  it("crée, modifie, se heurte, choisit, relit l'écartée, supprime", async () => {
    const b = banc();
    const mac = await compteAvecPhotos(b);
    avancer(b, 61);
    const tel = await connecter(b, "a@exemple.fr", { ...APPAREIL, device_name: "iPhone de A", platform: "ios" }, "198.51.100.20");
    const refs = await photosPretes(b, mac.jeton, 3);

    // 1. Le Mac crée l'album ; l'iPhone le voit dans la liste et le descend.
    expect((await poserAlbum(b, mac.jeton, enveloppe(refs.slice(0, 2), { title: "Corse" }), "creer")).status).toBe(201);
    const liste = (await (await b.appel("GET", "/v1/albums", undefined, porteur(tel))).json()) as { albums: { album_id: string; title: string; version: number; device_name: string }[] };
    expect(liste.albums).toEqual([expect.objectContaining({ album_id: ALBUM_ID, title: "Corse", version: 1, device_name: "Mac d'essai", platform: "macos" })]);
    const v1 = (await (await b.appel("GET", `/v1/albums/${ALBUM_ID}`, undefined, porteur(tel))).json()) as Lu;
    expect(v1.version).toBe(1);

    // 2. Les deux le modifient hors ligne, chacun depuis la version 1.
    const surMac = enveloppe(refs, { title: "Corse, avec la troisième photo" });
    const surTel = enveloppe(refs.slice(0, 2), { title: "Corse (légendes de l'iPhone)" });

    // 3. L'iPhone revient en ligne le premier : il passe.
    avancer(b, 3600);
    const quandTel = b.horloge.maintenant.toISOString();
    expect((await poserAlbum(b, tel, surTel, 1)).status).toBe(200);

    // 4. Le Mac revient : 412, avec de quoi choisir (appareil, heure).
    avancer(b, 1800);
    const heurt = await poserAlbum(b, mac.jeton, surMac, 1);
    expect(heurt.status).toBe(412);
    const c = (await heurt.json()) as Conflit;
    expect(c.current).toEqual({ version: 2, device_name: "iPhone de A", platform: "ios", saved_at: quandTel });
    // Rien n'a bougé sans choix (Y42).
    const toujours = (await (await b.appel("GET", `/v1/albums/${ALBUM_ID}`, undefined, porteur(mac.jeton))).json()) as Lu;
    expect(toujours.version).toBe(2);
    expect(toujours.envelope).toEqual(surTel);

    // 5. Le choix de l'utilisateur : garder la version du Mac. Elle part sur
    //    la version 2 qu'il a vue ; la 2, celle de l'iPhone, est écartée.
    expect((await poserAlbum(b, mac.jeton, surMac, 2)).status).toBe(200);
    const ec = await b.appel("POST", `/v1/albums/${ALBUM_ID}/ecarter`, { version: 2 }, porteur(mac.jeton));
    expect(ec.status).toBe(200);

    // 6. L'iPhone voit la version 3, et relit l'écartée : rien n'est perdu.
    const v = (await (await b.appel("GET", `/v1/albums/${ALBUM_ID}/versions`, undefined, porteur(tel))).json()) as { current: number; versions: { version: number; state: string; device_name: string }[] };
    expect(v.current).toBe(3);
    expect(v.versions.map((x) => [x.version, x.state, x.device_name])).toEqual([
      [3, "current", "Mac d'essai"],
      [2, "discarded", "iPhone de A"],
      [1, "replaced", "Mac d'essai"],
    ]);
    const ecartee = (await (await b.appel("GET", `/v1/albums/${ALBUM_ID}?version=2`, undefined, porteur(tel))).json()) as Lu;
    expect(ecartee).toMatchObject({ state: "discarded", device_name: "iPhone de A" });
    expect(ecartee.envelope).toEqual(surTel);

    // 7. L'iPhone supprime l'album, sur la version qu'il a vue.
    expect((await b.appel("DELETE", `/v1/albums/${ALBUM_ID}`, undefined, { ...porteur(tel), "if-match": '"3"' })).status).toBe(204);
    const apres = (await (await b.appel("GET", "/v1/albums", undefined, porteur(mac.jeton))).json()) as { albums: unknown[]; deleted: { album_id: string }[] };
    expect(apres.albums).toEqual([]);
    expect(apres.deleted.map((x) => x.album_id)).toEqual([ALBUM_ID]);
    // Le Mac, qui croyait encore à la 3 : 404, il sait que l'album est supprimé.
    expect((await poserAlbum(b, mac.jeton, surMac, 3)).status).toBe(404);

    // 8. Le quota compte exactement les photos et les versions gardées.
    const q = (await (await b.appel("GET", "/v1/quota", undefined, porteur(mac.jeton))).json()) as { used_bytes: number };
    const somme = await env.DB.prepare("SELECT (SELECT SUM(taille) FROM album_versions) + (SELECT SUM(taille) FROM photos) AS n").first<number>("n");
    expect(q.used_bytes).toBe(somme);
  });
});
