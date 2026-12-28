// Y37 à Y44 : les albums d'un compte, leurs versions et leurs conflits.

import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { cheminAbsolu } from "../src/albums";
import { ALBUMS } from "../src/config";
import { ALBUM_ID, annoncer, APPAREIL, avancer, banc, compteAvecPhotos, connecter, empreinte, enveloppe, octets, photosPretes, porteur, poserAlbum, viderBase, type Banc } from "./aide";

beforeEach(viderBase);

const JOUR = 86_400;
const cles = async (prefix: string) => (await env.PHOTOS!.list({ prefix })).objects.map((o) => o.key);
const compter = async (sql: string, ...p: unknown[]) => (await env.DB.prepare(sql).bind(...p).first<number>("n"))!;
const utilises = (id: string) => compter("SELECT octets_utilises AS n FROM accounts WHERE account_id = ?", id);
const dernier = (b: Banc) => JSON.parse([...b.journal].reverse().find((l) => l.includes('"cron":"0 3 * * *"'))!) as Record<string, any>;

/** Un second appareil du même compte (une IP à lui, une minute plus tard). */
async function iphone(b: Banc, a = "a@exemple.fr"): Promise<string> {
  avancer(b, 61);
  return connecter(b, a, { ...APPAREIL, device_name: "iPhone d'essai", platform: "ios" }, "198.51.100.20");
}

describe("Y37 : 8 Mo, 2 000 refs, enveloppe fermée, refs au motif", () => {
  it("un album de près de 8 Mo passe et compte dans les 5 Go ; au-delà, 413", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    const refs = await photosPretes(b, a.jeton, 1);
    const avant = await utilises(a.id);
    const gros = enveloppe(refs, { notes: "x".repeat(7_900_000) });
    const r = await poserAlbum(b, a.jeton, gros, "creer");
    expect(r.status).toBe(201);
    const taille = new TextEncoder().encode(JSON.stringify(gros)).byteLength;
    expect(await utilises(a.id)).toBe(avant + taille);
    const quota = (await (await b.appel("GET", "/v1/quota", undefined, porteur(a.jeton))).json()) as { used_bytes: number };
    expect(quota.used_bytes).toBe(avant + taille);

    const trop = await poserAlbum(b, a.jeton, enveloppe(refs, { notes: "x".repeat(ALBUMS.octetsMax) }), 1);
    expect(trop.status).toBe(413);
    // Annoncé trop gros : refusé sans lire.
    const annonce = await b.appel("PUT", `/v1/albums/${ALBUM_ID}`, "{}", { ...porteur(a.jeton), "if-match": '"1"', "content-length": String(ALBUMS.octetsMax + 1) });
    expect(annonce.status).toBe(413);
  });

  it("2 000 refs au plus ; motif hex 64 minuscules, sans doublon ; schéma fermé", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    const refs = await photosPretes(b, a.jeton, 1);
    const cas: [unknown, number, string?][] = [
      [{ ...enveloppe(refs), refs: Array.from({ length: 2001 }, (_, i) => i.toString(16).padStart(64, "0")) }, 413, "too_many_refs"],
      [{ ...enveloppe(refs), refs: [refs[0]!.toUpperCase()] }, 400],
      [{ ...enveloppe(refs), refs: [refs[0], refs[0]] }, 400],
      [{ ...enveloppe(refs), refs: ["../../etc/passwd"] }, 400],
      [{ ...enveloppe(refs), refs: [42] }, 400],
      [{ ...enveloppe(refs), extra: 1 }, 400],
      [{ ...enveloppe(refs), schema: 7, album: { ...enveloppe(refs).album, version: 7 } }, 400, "unsupported_schema"],
      [{ ...enveloppe(refs), schema: 10, album: { ...enveloppe(refs).album, version: 10 } }, 400, "unsupported_schema"],
      [{ ...enveloppe(refs), schema: "8" }, 400, "unsupported_schema"],
      [{ ...enveloppe(refs), album: { ...enveloppe(refs).album, version: 7 } }, 400, "unsupported_schema"],
      [{ ...enveloppe(refs), album: { ...enveloppe(refs).album, album_id: "11111111-1111-4111-8111-111111111111" } }, 400],
      [{ ...enveloppe(refs), album: [] }, 400],
      [{ schema: 8, refs }, 400],
      // L'album nomme une photo que `refs` ne porte pas.
      [enveloppe([], { photos: { "photos/p0.jpg": refs[0] } }), 400, "refs_incomplete"],
      [enveloppe(refs, { photos: { "photos/p0.jpg": "" } }), 400, "refs_incomplete"],
    ];
    for (const [corps, statut, erreur] of cas) {
      const r = await poserAlbum(b, a.jeton, corps, "creer");
      expect(r.status, JSON.stringify(corps).slice(0, 200)).toBe(statut);
      if (erreur) expect(((await r.json()) as { error: string }).error).toBe(erreur);
    }
    // Un identifiant d'album hors motif : une route inconnue.
    const hors = await b.appel("PUT", "/v1/albums/pas-un-uuid", enveloppe(refs), { ...porteur(a.jeton), "if-none-match": "*" });
    expect(hors.status).toBe(404);
    expect(await hors.text()).toBe('{"error":"not_found"}');
    expect(await compter("SELECT COUNT(*) AS n FROM albums")).toBe(0);
    expect(await cles(`a/${a.id}/alb/`)).toEqual([]);
  });
});

describe("Y38 : ni root, ni chemin absolu, ni apercu", () => {
  it("refusés partout dans l'album, clés comprises ; une légende ordinaire passe", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    const refs = await photosPretes(b, a.jeton, 1);
    const cas: [Record<string, unknown>, string][] = [
      [{ root: "/Users/alexis/Photos" }, "root"],
      [{ root: "" }, "root"],
      [{ apercu: { url: "https://share.booklibre.app/x", expire_le: "2027-01-01" } }, "apercu"],
      [{ spreads: [{ slots: [{ src: "/Users/alexis/a.jpg" }] }] }, "absolute_path"],
      // Le nom d'un champ de texte ne suffit pas : seul son emplacement compte.
      [{ police: { caption: "/Users/alexis/a.ttf" } }, "absolute_path"],
      [{ caption: "/Users/alexis" }, "absolute_path"],
      [{ title: { src: "/Users/alexis/a.jpg" } }, "absolute_path"],
      [{ title: ["/Users/alexis/a.jpg"] }, "absolute_path"],
      [{ "spreads[].caption": "/Users/alexis" }, "absolute_path"],
      [{ spreads: { "[]": { caption: "/Users/alexis" } } }, "absolute_path"],
      [{ spreads: [{ "slots[]": { caption: "/Users/alexis" } }] }, "absolute_path"],
      [{ spreads: [{ "/Users/alexis": "x" }] }, "absolute_path"],
      [{ spreads: [{ fond_gauche: "/Users/alexis" }] }, "absolute_path"],
      [{ spreads: [{ objets: [{ type: "sticker", pack: "/Users/alexis", id: "a" }] }] }, "absolute_path"],
      [{ spreads: [{ objets: [{ type: "texte", texte: "x", police: { fichier: "/Users/alexis/a.ttf" } }] }] }, "absolute_path"],
      [{ cover: { photo: { src: "/Users/alexis/a.jpg", caption: "x" } } }, "absolute_path"],
      [{ cover: { back_photo: { photo: { src: "/home/alexis/a.jpg" } } } }, "absolute_path"],
      [{ photos: { "/Users/alexis/a.jpg": refs[0] } }, "absolute_path"],
      [{ spreads: [{ objets: [{ type: "carte", reglages: { lieux: { "/Users/alexis": { nom: "x" } } } }] }] }, "absolute_path"],
      [{ spreads: [{ objets: [{ type: "carte", reglages: { palette: "/Users/alexis" } }] }] }, "absolute_path"],
      [{ spreads: [{ objets: [{ type: "carte", reglages: { ajoutes: [{ id: "/Users/alexis", nom: "x" }] } }] }] }, "absolute_path"],
      [{ spreads: [{ objets: [{ type: "carte", reglages: { ordre: ["/Users/alexis"] } }] }] }, "absolute_path"],
      [{ police: { fichier: "C:\\Windows\\Fonts\\a.ttf", postscript: "A", nom: "A" } }, "absolute_path"],
      [{ cover: { image: "D:/photos/x.jpg" } }, "absolute_path"],
      [{ reglages: { "/abs/a.jpg": { expo: 0 } } }, "absolute_path"],
      [{ cover: { image: "\\\\serveur\\partage\\a.jpg" } }, "absolute_path"],
    ];
    for (const [extra, raison] of cas) {
      const r = await poserAlbum(b, a.jeton, enveloppe(refs, extra), "creer");
      expect(r.status, JSON.stringify(extra)).toBe(400);
      expect(await r.json()).toEqual({ error: "album_refused", reason: raison });
    }
    expect(await cles(`a/${a.id}/alb/`)).toEqual([]);
    // Une demi-paire de substitution seule : refusée (serde ne la lirait pas).
    const brut = JSON.stringify(enveloppe(refs, { title: "x" })).replace('"x"', '"\\ud800"');
    expect((await poserAlbum(b, a.jeton, brut, "creer")).status).toBe(400);
    // Le garde-fou ne mord pas sur ce qu'un album porte d'ordinaire.
    for (const s of ["photos/p0.jpg", "#ff0000", "2026-12-22T10:00:00+01:00", "Q: où ?", "1/2", "Ajaccio, 14:30", "a:b"]) expect(cheminAbsolu(s), s).toBe(false);
    const ok = await poserAlbum(b, a.jeton, enveloppe(refs), "creer");
    expect(ok.status).toBe(201);
  });
});

describe("Le texte de la personne n'est pas un chemin", () => {
  const TEXTES = ["/ un titre", "\\\\ o /", "chez moi : /Users/camille", "de /home/ à Ajaccio", "C:\\Photos, 1998", "D:/ comme disque"];
  /** Un album qui porte `s` partout où la personne écrit. */
  const partout = (s: string) => ({
    title: s,
    cover: { title: s, subtitle: s, back_text: s, photo: { src: "photos/p0.jpg", caption: s, mention: s }, back_photo: { photo: { src: "photos/p0.jpg", caption: s, mention: s } } },
    spreads: [{ template: "p1", caption: s, text: s, slots: [{ src: "photos/p0.jpg", caption: s, mention: s }], objets: [{ type: "texte", texte: s, taille_pt: 12 }, { type: "carte", source: "photos", reglages: { titre: s, sous_titre: s, lieux: { "3038789": { nom: s, note: s } }, ajoutes: [{ id: "ajout:1", nom: s, lat: 42.3, lon: 9.15 }] } }] }],
  });

  it("titres, sous-titre, légendes, textes et quatrième passent, et reviennent à la lettre", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    const refs = await photosPretes(b, a.jeton, 1);
    let version = 0;
    for (const s of TEXTES) {
      expect(cheminAbsolu(s), s).toBe(true);
      const envoi = { ...enveloppe(refs, { ...partout(s), version: 9 }), schema: 9 };
      const r = await poserAlbum(b, a.jeton, envoi, version || "creer");
      expect(r.status, s).toBe(version ? 200 : 201);
      version++;
      const lu = await b.appel("GET", `/v1/albums/${ALBUM_ID}`, undefined, porteur(a.jeton));
      expect(((await lu.json()) as { envelope: { album: unknown } }).envelope.album).toEqual(envoi.album);
    }
  });

  it("une demi-paire de substitution y reste refusée", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    const refs = await photosPretes(b, a.jeton, 1);
    const brut = JSON.stringify(enveloppe(refs, partout("MARQUE"))).replace(/"text":"MARQUE"/, '"text":"\\ud800"');
    expect(brut).toContain("\\ud800");
    expect((await poserAlbum(b, a.jeton, brut, "creer")).status).toBe(400);
  });
});

describe("Y39 : If-Match obligatoire, création par If-None-Match, 412 avec appareil et heure", () => {
  it("sans précondition 428 ; les deux, ou mal formées, 400 ; If-Match sur un inconnu 404", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    const refs = await photosPretes(b, a.jeton, 1);
    const env1 = enveloppe(refs);
    const sans = await poserAlbum(b, a.jeton, env1, null);
    expect(sans.status).toBe(428);
    expect(await sans.json()).toEqual({ error: "precondition_required" });
    for (const entetes of <Record<string, string>[]>[{ "if-match": '"1"', "if-none-match": "*" }, { "if-match": "1" }, { "if-match": 'W/"1"' }, { "if-match": '"0"' }, { "if-none-match": '"1"' }]) {
      const r = await b.appel("PUT", `/v1/albums/${ALBUM_ID}`, env1, { ...porteur(a.jeton), ...entetes });
      expect(r.status, JSON.stringify(entetes)).toBe(400);
    }
    expect((await poserAlbum(b, a.jeton, env1, 1)).status).toBe(404);
    const cree = await poserAlbum(b, a.jeton, env1, "creer");
    expect(cree.status).toBe(201);
    expect(cree.headers.get("etag")).toBe('"1"');
    expect(await cree.json()).toEqual({ album_id: ALBUM_ID, version: 1, saved_at: b.horloge.maintenant.toISOString() });
  });

  it("un envoi périmé : 412, la version courante, son appareil et son heure ; rien n'est écrit", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    const refs = await photosPretes(b, a.jeton, 2);
    expect((await poserAlbum(b, a.jeton, enveloppe(refs), "creer")).status).toBe(201);
    const tel = await iphone(b);
    const quand = b.horloge.maintenant.toISOString();
    const r2 = await poserAlbum(b, tel, enveloppe(refs, { title: "depuis l'iPhone" }), 1);
    expect(r2.status).toBe(200);
    avancer(b, 600);
    const avant = await utilises(a.id);
    const perime = await poserAlbum(b, a.jeton, enveloppe(refs, { title: "depuis le Mac" }), 1);
    expect(perime.status).toBe(412);
    expect(await perime.json()).toEqual({ error: "version_conflict", current: { version: 2, device_name: "iPhone d'essai", platform: "ios", saved_at: quand } });
    // Une création sur un album qui existe : 412 aussi.
    expect((await poserAlbum(b, a.jeton, enveloppe(refs), "creer")).status).toBe(412);
    expect(await compter("SELECT COUNT(*) AS n FROM album_versions")).toBe(2);
    expect(await utilises(a.id)).toBe(avant);
    expect(await cles(`a/${a.id}/alb/`)).toHaveLength(2);
  });

  it("deux écritures simultanées sur la même version : une gagne, l'autre 412 ; aucun objet de trop", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    const refs = await photosPretes(b, a.jeton, 1);
    const tel = await iphone(b);
    expect((await poserAlbum(b, a.jeton, enveloppe(refs), "creer")).status).toBe(201);
    for (let tour = 0; tour < 5; tour++) {
      const courante = 1 + tour;
      const [x, y] = await Promise.all([
        poserAlbum(b, a.jeton, enveloppe(refs, { title: `Mac ${tour}` }), courante),
        poserAlbum(b, tel, enveloppe(refs, { title: `iPhone ${tour}` }), courante),
      ]);
      expect([x.status, y.status].sort()).toEqual([200, 412]);
      const perdant = (x.status === 412 ? x : y).clone();
      const corps = (await perdant.json()) as { current: { version: number; device_name: string } };
      expect(corps.current.version).toBe(courante + 1);
      expect(corps.current.device_name).toBe(x.status === 200 ? "Mac d'essai" : "iPhone d'essai");
    }
    // Deux créations simultanées d'un album neuf : une 201, l'autre 412.
    const autre = "0a1b2c3d-4e5f-4a6b-9c7d-8e9f0a1b2c3d";
    const [c1, c2] = await Promise.all([poserAlbum(b, a.jeton, enveloppe(refs, {}, autre), "creer", autre), poserAlbum(b, tel, enveloppe(refs, {}, autre), "creer", autre)]);
    expect([c1.status, c2.status].sort()).toEqual([201, 412]);
    // Six versions du premier, une du second : autant de lignes que d'objets,
    // et le quota compte exactement ce qui est gardé.
    expect(await compter("SELECT COUNT(*) AS n FROM album_versions")).toBe(7);
    expect(await cles(`a/${a.id}/alb/`)).toHaveLength(7);
    expect(await compter("SELECT COUNT(*) AS n FROM album_versions WHERE etat = 'courante'")).toBe(2);
    const somme = await compter("SELECT (SELECT SUM(taille) FROM album_versions) + (SELECT SUM(taille) FROM photos) AS n");
    expect(await utilises(a.id)).toBe(somme);
    expect(await compter("SELECT refs_n AS n FROM photos")).toBe(7);
  });

  it("la course au batch : les deux passent tous les contrôles et déposent leur objet ; un seul UPDATE gagne", async () => {
    // Une barrière sur le dépôt R2 des albums : aucune écriture ne passe au
    // batch avant que l'autre ait déposé, donc les deux ont vu la version 1.
    let enAttente: (() => void)[] = [];
    const vrai = env.PHOTOS!;
    const barriere: R2Bucket = Object.assign(Object.create(vrai) as R2Bucket, {
      get: vrai.get.bind(vrai),
      list: vrai.list.bind(vrai),
      delete: vrai.delete.bind(vrai),
      head: vrai.head.bind(vrai),
      put: async (cle: string, v: never, o?: R2PutOptions) => {
        const r = await vrai.put(cle, v, o);
        if (cle.includes("/alb/")) {
          await new Promise<void>((ok) => {
            enAttente.push(ok);
            if (enAttente.length === 2) {
              for (const f of enAttente) f();
              enAttente = [];
            }
          });
        }
        return r;
      },
    });
    const b = banc({ PHOTOS: barriere });
    const a = await compteAvecPhotos(b);
    const refs = await photosPretes(b, a.jeton, 1);
    const tel = await iphone(b);
    // La création passe seule : on relâche la barrière à la main.
    const cree = poserAlbum(b, a.jeton, enveloppe(refs), "creer");
    while (enAttente.length === 0) await new Promise((ok) => setTimeout(ok, 1));
    enAttente.shift()!();
    expect((await cree).status).toBe(201);
    const [x, y] = await Promise.all([poserAlbum(b, a.jeton, enveloppe(refs, { title: "Mac" }), 1), poserAlbum(b, tel, enveloppe(refs, { title: "iPhone" }), 1)]);
    expect([x.status, y.status].sort()).toEqual([200, 412]);
    // L'objet du perdant est parti ; la base n'a que deux versions.
    expect(await cles(`a/${a.id}/alb/`)).toHaveLength(2);
    expect(await compter("SELECT COUNT(*) AS n FROM album_versions")).toBe(2);
    const gagnant = x.status === 200 ? "Mac" : "iPhone";
    const courante = (await (await b.appel("GET", `/v1/albums/${ALBUM_ID}`, undefined, porteur(a.jeton))).json()) as { envelope: { album: { title: string } } };
    expect(courante.envelope.album.title).toBe(gagnant);
  });
});

describe("Y40 : chaque ref est une photo prête du compte", () => {
  it("sinon 409 photos_manquantes avec la liste : inconnue, en cours d'envoi, ou d'un autre compte", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    const pretes = await photosPretes(b, a.jeton, 1);
    // Une photo annoncée, jamais rangée.
    const enCours = octets(3000, 77);
    const shaEnCours = await empreinte(enCours);
    expect((await annoncer(b, a.jeton, [{ sha256: shaEnCours, size: 3000 }])).status).toBe(200);
    // Une photo prête d'un autre compte.
    const bb = await compteAvecPhotos(b, "b@exemple.fr", "198.51.100.30");
    const [shaB] = await photosPretes(b, bb.jeton, 1, 9);
    const inconnue = "e".repeat(64);
    const refs = [pretes[0]!, shaEnCours, shaB!, inconnue];
    const r = await poserAlbum(b, a.jeton, enveloppe(refs), "creer");
    expect(r.status).toBe(409);
    const corps = (await r.json()) as { error: string; missing: string[] };
    expect(corps.error).toBe("photos_manquantes");
    expect(corps.missing.sort()).toEqual([shaEnCours, shaB!, inconnue].sort());
    expect(await compter("SELECT COUNT(*) AS n FROM albums")).toBe(0);
    expect(await cles(`a/${a.id}/alb/`)).toEqual([]);
    // Prêtes, elles passent.
    const ok = await poserAlbum(b, a.jeton, enveloppe([pretes[0]!]), "creer");
    expect(ok.status).toBe(201);
  });

  it("une photo ramassée entre le contrôle et le batch : la condition du batch refuse, 409, rien n'arrive", async () => {
    // Pendant le dépôt R2, la photo disparaît (ce que ferait le cron) : seul
    // le contrôle relu dans le batch peut encore l'arrêter.
    let pendant: (() => Promise<void>) | null = null;
    const vrai = env.PHOTOS!;
    const piege: R2Bucket = Object.assign(Object.create(vrai) as R2Bucket, {
      get: vrai.get.bind(vrai),
      list: vrai.list.bind(vrai),
      delete: vrai.delete.bind(vrai),
      head: vrai.head.bind(vrai),
      put: async (cle: string, v: never, o?: R2PutOptions) => {
        const r = await vrai.put(cle, v, o);
        if (cle.includes("/alb/") && pendant) {
          const f = pendant;
          pendant = null;
          await f();
        }
        return r;
      },
    });
    const b = banc({ PHOTOS: piege });
    const a = await compteAvecPhotos(b);
    const [p] = await photosPretes(b, a.jeton, 1);
    pendant = async () => {
      await env.DB.prepare("DELETE FROM photos WHERE sha256 = ?").bind(p).run();
    };
    const r = await poserAlbum(b, a.jeton, enveloppe([p!]), "creer");
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({ error: "photos_manquantes", missing: [p] });
    expect(await compter("SELECT COUNT(*) AS n FROM albums")).toBe(0);
    expect(await cles(`a/${a.id}/alb/`)).toEqual([]);
  });
});

describe("Y41 : versions immuables, 30 jours, 100 par album, la courante jamais purgée", () => {
  it("une version remplacée se relit telle quelle, puis part au trentième jour ; la courante reste", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    const refs = await photosPretes(b, a.jeton, 1);
    const v1 = enveloppe(refs, { title: "première" });
    await poserAlbum(b, a.jeton, v1, "creer");
    avancer(b, 60);
    await poserAlbum(b, a.jeton, enveloppe(refs, { title: "seconde" }), 1);
    const relue = await b.appel("GET", `/v1/albums/${ALBUM_ID}?version=1`, undefined, porteur(a.jeton));
    expect(relue.status).toBe(200);
    expect(relue.headers.get("etag")).toBe('"1"');
    const corps = (await relue.json()) as { state: string; envelope: unknown; kept_until: string };
    expect(corps.state).toBe("replaced");
    expect(corps.envelope).toEqual(v1);
    const finLe = b.horloge.maintenant.toISOString();
    expect(corps.kept_until).toBe(new Date(Date.parse(finLe) + 30 * JOUR * 1000).toISOString());

    // Au 30e jour moins une minute : gardée. Passé : purgée, et son objet.
    avancer(b, 30 * JOUR - 60);
    await b.cron();
    expect(await compter("SELECT COUNT(*) AS n FROM album_versions")).toBe(2);
    avancer(b, 120);
    await b.cron();
    expect(dernier(b).albums).toMatchObject({ versions: 1 });
    expect((await b.appel("GET", `/v1/albums/${ALBUM_ID}?version=1`, undefined, porteur(a.jeton))).status).toBe(404);
    expect(await cles(`a/${a.id}/alb/`)).toHaveLength(1);
    // La courante, vieille de 200 jours, ne part jamais (relue en base : la
    // session, elle, a expiré).
    avancer(b, 200 * JOUR);
    await b.cron();
    expect(await compter("SELECT version AS n FROM album_versions WHERE etat = 'courante'")).toBe(2);
    expect(await cles(`a/${a.id}/alb/${ALBUM_ID}/2-`)).toHaveLength(1);
    expect(dernier(b).reconciliation).toMatchObject({ compteurs: 0, objets: 0, references: 0 });
  });

  it("100 versions gardées par album : la 101e fait tomber la plus ancienne remplacée, pas une écartée", { timeout: 60_000 }, async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    const refs = await photosPretes(b, a.jeton, 1);
    await poserAlbum(b, a.jeton, enveloppe(refs, { title: "v1" }), "creer");
    // La version 1, écartée après un conflit : elle doit survivre au plafond.
    await poserAlbum(b, a.jeton, enveloppe(refs, { title: "v2" }), 1);
    const ec = await b.appel("POST", `/v1/albums/${ALBUM_ID}/ecarter`, { version: 1 }, porteur(a.jeton));
    expect(ec.status).toBe(200);
    for (let v = 3; v <= 103; v++) {
      if (v % 50 === 0) avancer(b, 3600);
      const r = await poserAlbum(b, a.jeton, enveloppe(refs, { title: `v${v}` }), v - 1);
      expect(r.status, `v${v}`).toBe(200);
    }
    const versions = await env.DB.prepare("SELECT version FROM album_versions ORDER BY version").all<{ version: number }>();
    expect(versions.results).toHaveLength(100);
    // Tombées : 2, 3, 4 (remplacées les plus anciennes) ; gardées : 1 (écartée), 5 à 103.
    expect(versions.results.map((x) => x.version)).toEqual([1, ...Array.from({ length: 99 }, (_, i) => i + 5)]);
    expect(await cles(`a/${a.id}/alb/`)).toHaveLength(100);
    const somme = await compter("SELECT (SELECT SUM(taille) FROM album_versions) + (SELECT SUM(taille) FROM photos) AS n");
    expect(await utilises(a.id)).toBe(somme);
    expect(await compter("SELECT refs_n AS n FROM photos")).toBe(100);
  });
});

describe("Y41 : la courante au plafond", () => {
  it("100 écartées de numéros plus hauts que la courante : la 101e fait tomber la plus ancienne écartée, jamais la courante", { timeout: 60_000 }, async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    const refs = await photosPretes(b, a.jeton, 1);
    await poserAlbum(b, a.jeton, enveloppe(refs, { title: "courante" }), "creer");
    for (let i = 0; i < 101; i++) {
      if (i % 50 === 49) avancer(b, 3600);
      const r = await b.appel("POST", `/v1/albums/${ALBUM_ID}/ecarter`, { envelope: enveloppe(refs, { title: `écart ${i}` }) }, { ...porteur(a.jeton), "if-match": '"1"' });
      expect(r.status, `écart ${i}`).toBe(201);
    }
    const v = await env.DB.prepare("SELECT version, etat FROM album_versions ORDER BY version").all<{ version: number; etat: string }>();
    expect(v.results).toHaveLength(100);
    expect(v.results[0]).toEqual({ version: 1, etat: "courante" });
    // 102 versions : tombées, la 2 et la 3, les plus anciennes écartées.
    expect(v.results[1]!.version).toBe(4);
    expect(((await (await b.appel("GET", `/v1/albums/${ALBUM_ID}`, undefined, porteur(a.jeton))).json()) as { version: number }).version).toBe(1);
  });
});

describe("Y42 : la version écartée reste 30 jours ; aucune écriture sans choix", () => {
  it("garder le serveur : le contenu local entre écarté, jamais courant, relu, puis purgé", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    const refs = await photosPretes(b, a.jeton, 1);
    await poserAlbum(b, a.jeton, enveloppe(refs), "creer");
    const tel = await iphone(b);
    await poserAlbum(b, tel, enveloppe(refs, { title: "iPhone" }), 1);
    const local = enveloppe(refs, { title: "Mac, hors ligne" });
    expect((await poserAlbum(b, a.jeton, local, 1)).status).toBe(412);
    // Sans If-Match, ou sur une courante qui a bougé : rien.
    expect((await b.appel("POST", `/v1/albums/${ALBUM_ID}/ecarter`, { envelope: local }, porteur(a.jeton))).status).toBe(428);
    expect((await b.appel("POST", `/v1/albums/${ALBUM_ID}/ecarter`, { envelope: local }, { ...porteur(a.jeton), "if-match": '"1"' })).status).toBe(412);
    const r = await b.appel("POST", `/v1/albums/${ALBUM_ID}/ecarter`, { envelope: local }, { ...porteur(a.jeton), "if-match": '"2"' });
    expect(r.status).toBe(201);
    expect(await r.json()).toMatchObject({ version: 3, state: "discarded" });
    // La courante n'a pas bougé ; la suivante prend le numéro 4.
    const courante = (await (await b.appel("GET", `/v1/albums/${ALBUM_ID}`, undefined, porteur(tel))).json()) as { version: number };
    expect(courante.version).toBe(2);
    expect((await poserAlbum(b, tel, enveloppe(refs, { title: "iPhone 2" }), 2)).headers.get("etag")).toBe('"4"');
    const relue = (await (await b.appel("GET", `/v1/albums/${ALBUM_ID}?version=3`, undefined, porteur(tel))).json()) as { state: string; envelope: unknown; device_name: string };
    expect(relue).toMatchObject({ state: "discarded", device_name: "Mac d'essai", envelope: local });
    avancer(b, 30 * JOUR + 60);
    await b.cron();
    expect((await b.appel("GET", `/v1/albums/${ALBUM_ID}?version=3`, undefined, porteur(tel))).status).toBe(404);
  });

  it("garder le local : la version du serveur passe écartée, 30 jours depuis le choix ; jamais la courante", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    const refs = await photosPretes(b, a.jeton, 1);
    await poserAlbum(b, a.jeton, enveloppe(refs), "creer");
    const tel = await iphone(b);
    await poserAlbum(b, tel, enveloppe(refs, { title: "iPhone" }), 1);
    expect((await poserAlbum(b, a.jeton, enveloppe(refs, { title: "Mac" }), 1)).status).toBe(412);
    // Le choix : la version locale, renvoyée sur la courante qu'il a vue.
    expect((await poserAlbum(b, a.jeton, enveloppe(refs, { title: "Mac" }), 2)).status).toBe(200);
    avancer(b, 10 * JOUR);
    const r = await b.appel("POST", `/v1/albums/${ALBUM_ID}/ecarter`, { version: 2 }, porteur(a.jeton));
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ album_id: ALBUM_ID, version: 2, state: "discarded", kept_until: new Date(b.horloge.maintenant.getTime() + 30 * JOUR * 1000).toISOString() });
    // La courante ne s'écarte pas ; une inconnue est 404 ; un corps ambigu, 400.
    expect((await b.appel("POST", `/v1/albums/${ALBUM_ID}/ecarter`, { version: 3 }, porteur(a.jeton))).status).toBe(409);
    expect((await b.appel("POST", `/v1/albums/${ALBUM_ID}/ecarter`, { version: 99 }, porteur(a.jeton))).status).toBe(404);
    expect((await b.appel("POST", `/v1/albums/${ALBUM_ID}/ecarter`, { version: 2, envelope: {} }, porteur(a.jeton))).status).toBe(400);
    // 25 jours plus tard (35 depuis son remplacement) : encore là.
    avancer(b, 25 * JOUR);
    await b.cron();
    const v = (await (await b.appel("GET", `/v1/albums/${ALBUM_ID}/versions`, undefined, porteur(a.jeton))).json()) as { current: number; versions: { version: number; state: string }[] };
    expect(v.current).toBe(3);
    expect(v.versions.map((x) => [x.version, x.state])).toEqual([
      [3, "current"],
      [2, "discarded"],
    ]);
    avancer(b, 5 * JOUR + 60);
    await b.cron();
    expect((await b.appel("GET", `/v1/albums/${ALBUM_ID}?version=2`, undefined, porteur(a.jeton))).status).toBe(404);
  });
});

describe("Y43 : 60 écritures par heure, 200 albums par compte", () => {
  it("la 61e écriture de l'heure : 429 ; l'heure suivante, elle passe", { timeout: 30_000 }, async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    const refs = await photosPretes(b, a.jeton, 1);
    await poserAlbum(b, a.jeton, enveloppe(refs), "creer");
    for (let v = 2; v <= 60; v++) expect((await poserAlbum(b, a.jeton, enveloppe(refs, { title: `${v}` }), v - 1)).status).toBe(200);
    expect((await poserAlbum(b, a.jeton, enveloppe(refs), 60)).status).toBe(429);
    expect((await b.appel("DELETE", `/v1/albums/${ALBUM_ID}`, undefined, { ...porteur(a.jeton), "if-match": '"60"' })).status).toBe(429);
    avancer(b, 3600);
    expect((await poserAlbum(b, a.jeton, enveloppe(refs), 60)).status).toBe(200);
  });

  it("le 201e album vivant : 507 album_limit ; un album supprimé libère sa place", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    const refs = await photosPretes(b, a.jeton, 1);
    const ids = Array.from({ length: 200 }, (_, i) => `00000000-0000-4000-8000-${i.toString(16).padStart(12, "0")}`);
    await env.DB.batch(ids.map((id) => env.DB.prepare("INSERT INTO albums (account_id, album_id, version, derniere, jeton, cree_le) VALUES (?, ?, 1, 1, ?, ?)").bind(a.id, id, "0".repeat(32), "2026-12-22T00:00:00.000Z")));
    const r = await poserAlbum(b, a.jeton, enveloppe(refs), "creer");
    expect(r.status).toBe(507);
    expect(await r.json()).toEqual({ error: "album_limit", max_albums: 200 });
    await env.DB.prepare("UPDATE albums SET supprime_le = ? WHERE album_id = ?").bind("2026-12-22T00:00:00.000Z", ids[0]).run();
    expect((await poserAlbum(b, a.jeton, enveloppe(refs), "creer")).status).toBe(201);
  });

  it("le quota de 5 Go compte les albums : un album qui dépasse, 507", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    const refs = await photosPretes(b, a.jeton, 1);
    await env.DB.prepare("UPDATE accounts SET octets_utilises = 4_999_999_000 WHERE account_id = ?").bind(a.id).run();
    const r = await poserAlbum(b, a.jeton, enveloppe(refs, { notes: "x".repeat(2000) }), "creer");
    expect(r.status).toBe(507);
    expect(await r.json()).toMatchObject({ error: "quota_exceeded", available_bytes: 1000 });
  });

  it("Y33 : au plafond global de 500 Go, un album rend 503 et l'alerte part", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    const refs = await photosPretes(b, a.jeton, 1);
    // Un autre compte remplit le stockage global à 100 octets près.
    const bb = await compteAvecPhotos(b, "b@exemple.fr", "198.51.100.30");
    const total = await compter("SELECT SUM(octets_utilises) AS n FROM accounts");
    await env.DB.prepare("UPDATE accounts SET octets_utilises = octets_utilises + ? WHERE account_id = ?").bind(500_000_000_000 - total - 100, bb.id).run();
    const r = await poserAlbum(b, a.jeton, enveloppe(refs), "creer");
    expect(r.status).toBe(503);
    expect(b.email.envoyes.some((m) => m.to === "alerts@booklibre.app" && m.subject.includes("stockage_global"))).toBe(true);
    expect(await cles(`a/${a.id}/alb/`)).toEqual([]);
  });
});

describe("Y44 : photos et versions non référencées depuis 30 jours ramassées", () => {
  it("les délais : jamais citée, citée par une remplacée, citée par la courante, en cours d'envoi", { timeout: 30_000 }, async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    const [jamais, ancienne, toujours] = await photosPretes(b, a.jeton, 3);
    const taille = (sha: string) => compter("SELECT taille AS n FROM photos WHERE sha256 = ?", sha);
    const tJamais = await taille(jamais!);
    const tAncienne = await taille(ancienne!);
    // v1 cite `ancienne` et `toujours` ; v2 ne cite plus que `toujours`.
    await poserAlbum(b, a.jeton, enveloppe([ancienne!, toujours!]), "creer");
    avancer(b, 5 * JOUR);
    await poserAlbum(b, a.jeton, enveloppe([toujours!]), 1);

    // J+29 depuis le dépôt : rien ne part.
    avancer(b, 24 * JOUR);
    await b.cron();
    expect(await compter("SELECT COUNT(*) AS n FROM photos")).toBe(3);
    // J+30 et une minute : `jamais` part (citée par rien depuis son dépôt).
    avancer(b, JOUR + 60);
    const avant = await utilises(a.id);
    await b.cron();
    expect(dernier(b).albums).toMatchObject({ photos: 1 });
    expect(await compter("SELECT COUNT(*) AS n FROM photos WHERE sha256 = ?", jamais)).toBe(0);
    expect(await cles(`a/${a.id}/p/${jamais}`)).toEqual([]);
    expect(await utilises(a.id)).toBe(avant - tJamais);
    // v1 remplacée à J+5 : purgée à J+35 ; `ancienne` est alors libre, et ne part que 30 jours plus tard (J+65).
    avancer(b, 5 * JOUR);
    await b.cron();
    expect(dernier(b).albums).toMatchObject({ versions: 1, photos: 0 });
    expect(await compter("SELECT refs_n AS n FROM photos WHERE sha256 = ?", ancienne)).toBe(0);
    avancer(b, 29 * JOUR);
    await b.cron();
    expect(await compter("SELECT COUNT(*) AS n FROM photos WHERE sha256 = ?", ancienne)).toBe(1);
    // Un envoi en cours de la même photo la protège (un `commit` la
    // recréerait ; `begin` ne l'ouvre que si la photo manque, d'où l'insertion).
    await env.DB.prepare("INSERT INTO envois (upload_id, account_id, sha256, taille, etat, cree_le, expire_le) VALUES (?, ?, ?, ?, 'attente', ?, ?)")
      .bind("d".repeat(32), a.id, ancienne, tAncienne, b.horloge.maintenant.toISOString(), new Date(b.horloge.maintenant.getTime() + 3 * JOUR * 1000).toISOString())
      .run();
    avancer(b, JOUR + 60);
    await b.cron();
    expect(await compter("SELECT COUNT(*) AS n FROM photos WHERE sha256 = ?", ancienne)).toBe(1);
    await env.DB.prepare("DELETE FROM envois").run();
    await b.cron();
    expect(await compter("SELECT COUNT(*) AS n FROM photos WHERE sha256 = ?", ancienne)).toBe(0);
    expect(await cles(`a/${a.id}/p/${ancienne}`)).toEqual([]);
    // `toujours`, citée par la courante depuis 65 jours : reste.
    expect(await cles(`a/${a.id}/p/${toujours}`)).toHaveLength(1);
    expect(dernier(b).reconciliation).toMatchObject({ compteurs: 0, objets: 0, references: 0 });
  });

  it("une photo libre citée de nouveau ne part pas, et son délai repart de zéro", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    const [p] = await photosPretes(b, a.jeton, 1);
    avancer(b, 29 * JOUR);
    await poserAlbum(b, a.jeton, enveloppe([p!]), "creer");
    avancer(b, 2 * JOUR);
    await b.cron();
    expect(await compter("SELECT COUNT(*) AS n FROM photos")).toBe(1);
  });

  it("l'objet d'une écriture qui a perdu : ramassé par le cron du jour passé une heure", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    const refs = await photosPretes(b, a.jeton, 1);
    await poserAlbum(b, a.jeton, enveloppe(refs), "creer");
    const orphelin = `a/${a.id}/alb/${ALBUM_ID}/2-${"c".repeat(32)}.json`;
    await env.PHOTOS!.put(orphelin, "{}");
    // La date de dépôt d'un objet local est l'heure réelle.
    b.horloge.maintenant = new Date(Date.now() + 30 * 60_000);
    await b.cron();
    expect(await cles(orphelin)).toEqual([orphelin]);
    b.horloge.maintenant = new Date(Date.now() + 2 * 3600_000);
    await b.cron();
    expect(await cles(orphelin)).toEqual([]);
    expect(dernier(b).reconciliation).toMatchObject({ albumsOrphelins: 1, objets: 0 });
    expect(await cles(`a/${a.id}/alb/`)).toHaveLength(1);
  });
});

describe("Y19 : l'album d'un autre compte n'existe pas", () => {
  it("404 identique à l'inconnu ; le même album_id vit séparément dans deux comptes", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    const refs = await photosPretes(b, a.jeton, 1);
    await poserAlbum(b, a.jeton, enveloppe(refs, { title: "à A" }), "creer");
    const bb = await compteAvecPhotos(b, "b@exemple.fr", "198.51.100.30");
    const h = porteur(bb.jeton);
    const inconnu = '{"error":"not_found"}';
    for (const r of [
      await b.appel("GET", `/v1/albums/${ALBUM_ID}`, undefined, h),
      await b.appel("GET", `/v1/albums/${ALBUM_ID}?version=1`, undefined, h),
      await b.appel("GET", `/v1/albums/${ALBUM_ID}/versions`, undefined, h),
      await b.appel("POST", `/v1/albums/${ALBUM_ID}/ecarter`, { version: 1 }, h),
      await poserAlbum(b, bb.jeton, enveloppe([]), 1),
      await b.appel("DELETE", `/v1/albums/${ALBUM_ID}`, undefined, { ...h, "if-match": '"1"' }),
    ]) {
      expect(r.status).toBe(404);
      expect(await r.text()).toBe(inconnu);
    }
    expect(((await (await b.appel("GET", "/v1/albums", undefined, h)).json()) as { albums: unknown[] }).albums).toEqual([]);
    // B crée le même identifiant : un album à lui, sans rapport.
    const refsB = await photosPretes(b, bb.jeton, 1, 5);
    expect((await poserAlbum(b, bb.jeton, enveloppe(refsB, { title: "à B" }), "creer")).status).toBe(201);
    const deA = (await (await b.appel("GET", `/v1/albums/${ALBUM_ID}`, undefined, porteur(a.jeton))).json()) as { envelope: { album: { title: string } } };
    expect(deA.envelope.album.title).toBe("à A");
  });
});

describe("La suppression d'un album, et celle du compte", () => {
  it("DELETE exige If-Match ; l'album sort de la liste, ses versions restent 30 jours ; il peut renaître", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    const refs = await photosPretes(b, a.jeton, 1);
    await poserAlbum(b, a.jeton, enveloppe(refs), "creer");
    await poserAlbum(b, a.jeton, enveloppe(refs, { title: "2" }), 1);
    const h = porteur(a.jeton);
    expect((await b.appel("DELETE", `/v1/albums/${ALBUM_ID}`, undefined, h)).status).toBe(428);
    expect((await b.appel("DELETE", `/v1/albums/${ALBUM_ID}`, undefined, { ...h, "if-none-match": "*" })).status).toBe(400);
    expect((await b.appel("DELETE", `/v1/albums/${ALBUM_ID}`, undefined, { ...h, "if-match": '"1"' })).status).toBe(412);
    expect((await b.appel("DELETE", `/v1/albums/${ALBUM_ID}`, undefined, { ...h, "if-match": '"2"' })).status).toBe(204);
    const l = (await (await b.appel("GET", "/v1/albums", undefined, h)).json()) as { albums: unknown[]; deleted: unknown[] };
    expect(l).toEqual({ albums: [], deleted: [{ album_id: ALBUM_ID, version: 2, deleted_at: b.horloge.maintenant.toISOString() }] });
    expect((await b.appel("GET", `/v1/albums/${ALBUM_ID}`, undefined, h)).status).toBe(404);
    expect((await poserAlbum(b, a.jeton, enveloppe(refs), 2)).status).toBe(404);
    expect(await compter("SELECT COUNT(*) AS n FROM album_versions WHERE etat = 'courante'")).toBe(0);
    // Renaître : la suite des numéros.
    avancer(b, JOUR);
    const re = await poserAlbum(b, a.jeton, enveloppe(refs, { title: "de retour" }), "creer");
    expect(re.status).toBe(201);
    expect(re.headers.get("etag")).toBe('"3"');
    // Supprimé de nouveau, puis 30 jours : versions purgées, la ligne oubliée.
    await b.appel("DELETE", `/v1/albums/${ALBUM_ID}`, undefined, { ...h, "if-match": '"3"' });
    avancer(b, 30 * JOUR + 60);
    await b.cron();
    expect(await compter("SELECT COUNT(*) AS n FROM album_versions")).toBe(0);
    expect(await compter("SELECT COUNT(*) AS n FROM albums")).toBe(0);
    expect(await cles(`a/${a.id}/alb/`)).toEqual([]);
    expect(((await (await b.appel("GET", "/v1/albums", undefined, h)).json()) as { deleted: unknown[] }).deleted).toEqual([]);
  });

  it("l'effacement du compte emporte ses albums, lignes et objets", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    const refs = await photosPretes(b, a.jeton, 1);
    await poserAlbum(b, a.jeton, enveloppe(refs), "creer");
    await poserAlbum(b, a.jeton, enveloppe(refs, { title: "2" }), 1);
    avancer(b, 61);
    const d = await b.appel("POST", "/v1/account/delete/start", { lang: "fr" }, porteur(a.jeton));
    const { challenge_id } = (await d.json()) as { challenge_id: string };
    const r = await b.appel("DELETE", "/v1/account", { challenge_id, code: b.dernierCode("a@exemple.fr") }, porteur(a.jeton));
    expect(r.status).toBe(202);
    expect(await compter("SELECT COUNT(*) AS n FROM albums")).toBe(0);
    expect(await compter("SELECT COUNT(*) AS n FROM album_versions")).toBe(0);
    expect(await cles(`a/${a.id}/`)).toEqual([]);
  });
});

describe("Chaque appel réussi aux albums est une synchronisation ; le journal ne dit que la route", () => {
  it("last_sync_at suit les lectures et les écritures ; ni identifiant, ni titre, ni corps au journal", async () => {
    const b = banc();
    const a = await compteAvecPhotos(b);
    const refs = await photosPretes(b, a.jeton, 1);
    const sync = () => env.DB.prepare("SELECT last_sync_at AS n FROM accounts WHERE account_id = ?").bind(a.id).first<string>("n");
    for (const [m, p, corps, entetes] of [
      ["PUT", `/v1/albums/${ALBUM_ID}`, enveloppe(refs, { title: "Titre secret" }), { "if-none-match": "*" }],
      ["GET", "/v1/albums", undefined, {}],
      ["GET", `/v1/albums/${ALBUM_ID}`, undefined, {}],
      ["GET", `/v1/albums/${ALBUM_ID}/versions`, undefined, {}],
    ] as [string, string, unknown, Record<string, string>][]) {
      avancer(b, 3600);
      const r = await b.appel(m, p, corps, { ...porteur(a.jeton), ...entetes });
      expect(r.status).toBeLessThan(300);
      expect(await sync()).toBe(b.horloge.maintenant.toISOString());
    }
    const journal = b.journal.join("\n");
    expect(journal).toContain('"route":"PUT /v1/albums/{id}"');
    expect(journal).not.toContain(ALBUM_ID);
    expect(journal).not.toContain("Titre secret");
    // Une chaîne de requête ailleurs que sur la lecture d'un album : route inconnue.
    expect((await b.appel("GET", "/v1/albums?x=1", undefined, porteur(a.jeton))).status).toBe(404);
    expect((await b.appel("GET", `/v1/albums/${ALBUM_ID}?version=abc`, undefined, porteur(a.jeton))).status).toBe(400);
    expect((await b.appel("GET", `/v1/albums/${ALBUM_ID}?version=1&x=2`, undefined, porteur(a.jeton))).status).toBe(400);
  });
});
