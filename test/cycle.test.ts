// Y45 à Y47, Y49, Y50, Y52, Y64 : le cycle de vie d'une copie serveur.

import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { sqlDegeler, sqlGeler, sqlRelancer, sqlVoir, SQL_BLOQUES } from "../src/gestion";
import { APPAREIL, ALBUM_ID, avancer, banc, compteAvecPhotos, connecter, enveloppe, photosPretes, porteur, poserAlbum, viderBase, type Banc, type Envoye } from "./aide";

beforeEach(viderBase);
// Un parcours passe des dizaines de crons.
vi.setConfig({ testTimeout: 120_000 });

const J = 86_400;
const A = "a@exemple.fr";

/** Un binding dont on règle l'issue : `erreur` (un code) fait échouer, `avant`
 *  se glisse pendant l'envoi. */
function emailReglable() {
  const envoyes: Envoye[] = [];
  const f = {
    envoyes,
    erreur: null as string | null,
    avant: null as (() => Promise<void>) | null,
    send: async (m: unknown) => {
      if (f.avant) await f.avant();
      if (f.erreur && !(m as Envoye).to.startsWith("alerts@")) throw Object.assign(new Error("a@exemple.fr refusée"), { code: f.erreur });
      envoyes.push(m as Envoye);
      return { messageId: "x" };
    },
  };
  return f as typeof f & SendEmail & { envoyes: Envoye[] };
}

const PURGE = { PURGE_ENABLED: "true" };
const compte = async (id: string) => (await env.DB.prepare("SELECT * FROM accounts WHERE account_id = ?").bind(id).first<Record<string, string | number | null>>())!;
const nombre = async (t: string) => (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${t}`).first<number>("n"))!;
const objets = async () => (await env.PHOTOS!.list()).objects.length;
const sujets = (b: Banc, a = A) => b.email.envoyes.filter((m) => m.to === a && !/code|appareil/i.test(m.subject)).map((m) => m.subject.replace("[sandbox] ", ""));
const alertes = (b: Banc) => b.email.envoyes.filter((m) => m.to === "alerts@booklibre.app").map((m) => m.subject.split("] ").at(-1));
const lien = (b: Banc, a = A) => new URL([...b.email.envoyes].reverse().find((m) => m.to === a && m.text.includes("/garder/"))!.text.match(/https:\S+\/garder\/\S+/)![0]).pathname;
const jours = async (b: Banc, n: number) => {
  for (let i = 0; i < n; i++) {
    avancer(b, J);
    await b.cron();
  }
};

/** Un compte avec deux photos et un album, à 03:00 pile. */
async function copie(b: Banc, a = A, ip = "203.0.113.7") {
  b.horloge.maintenant = new Date("2027-01-01T03:00:00.000Z");
  const c = await compteAvecPhotos(b, a, ip);
  const refs = await photosPretes(b, c.jeton, 2, a.length);
  expect((await poserAlbum(b, c.jeton, enveloppe(refs), "creer")).status).toBe(201);
  return c;
}

const J30 = "Vos albums quitteront nos serveurs le 30 juin";
const J7 = "Dernier rappel : vos albums quittent nos serveurs dans 7 jours";
const EFFACEE = "La copie de vos albums a quitté nos serveurs";

describe("Y45, Y46, Y49, Y52 : le parcours entier", () => {
  it("J-30, J-7, copie effacée, compte supprimé : zéro objet R2, zéro ligne D1", async () => {
    const b = banc(PURGE);
    const { id } = await copie(b);
    avancer(b, 149 * J);
    await b.cron();
    expect(sujets(b)).toEqual([]);
    await jours(b, 1); // 150 jours
    expect(sujets(b)).toEqual([J30]);
    const m = b.email.envoyes.at(-1)!;
    expect(m.text).toContain("Corse, juin 2026 : 2 photos");
    expect(m.text).toContain("Un dernier rappel partira le 23 juin.");
    await b.cron(); // rejoué : rien de plus
    await b.quart();
    await jours(b, 22);
    expect(sujets(b)).toEqual([J30]);
    await jours(b, 1); // 173 jours
    expect(sujets(b)).toEqual([J30, J7]);
    await jours(b, 6);
    avancer(b, J - 1); // une seconde avant l'échéance
    await b.quart();
    expect(await objets()).toBe(3);
    avancer(b, 1);
    await b.cron(); // 180 jours
    expect(await objets()).toBe(0);
    for (const t of ["photos", "albums", "album_versions", "envois", "liens_garde"]) expect(await nombre(t), t).toBe(0);
    expect(await compte(id)).toMatchObject({ state: "actif", octets_utilises: 0, octets_reserves: 0, purge_le: null });
    expect(sujets(b)).toEqual([J30, J7, EFFACEE]);
    expect(b.email.envoyes.at(-1)!.text).toContain("30 juillet 2027");
    await jours(b, 29);
    expect(await nombre("accounts")).toBe(1);
    await jours(b, 1); // 210 jours
    for (const t of ["accounts", "sessions", "challenges", "photos", "albums", "album_versions", "envois", "liens_garde"]) expect(await nombre(t), t).toBe(0);
    expect(await objets()).toBe(0);
    expect(await nombre("suppressions")).toBe(1);
    expect(sujets(b)).toHaveLength(3);
    expect(alertes(b)).toEqual([]);
  });

  it("PURGE_ENABLED faux : les rappels partent, rien ne s'efface, à aucun âge", async () => {
    const b = banc();
    await copie(b);
    avancer(b, 150 * J);
    await b.cron();
    await jours(b, 90);
    expect(sujets(b)).toEqual([J30, J7]);
    expect(await objets()).toBe(3);
    expect(await nombre("accounts")).toBe(1);
  });

  it("aucun effacement sans J-30, sans J-7, ni moins de sept jours après J-7", async () => {
    const b = banc(PURGE);
    const { id } = await copie(b);
    avancer(b, 400 * J);
    const vieux = "2027-02-01T00:00:00.000Z";
    const recent = new Date(b.horloge.maintenant.getTime() - 7 * J * 1000 + 1000).toISOString();
    for (const [j30, j7] of [[null, null], [null, vieux], [vieux, null], [vieux, recent]]) {
      await env.DB.prepare("UPDATE accounts SET j30_le = ?, j7_le = ?, echeance_le = ? WHERE account_id = ?").bind(j30, j7, vieux, id).run();
      await b.quart(); // le quart d'heure n'envoie aucun rappel
      expect(await objets(), `${j30} ${j7}`).toBe(3);
    }
    avancer(b, 1);
    await b.quart();
    expect(await objets()).toBe(0);
  });

  it("un cron sauté des semaines : l'échéance recule, les deux délais tiennent", async () => {
    const b = banc(PURGE);
    const { id } = await copie(b);
    avancer(b, 300 * J);
    await b.cron();
    expect((await compte(id)).echeance_le).toBe(new Date(b.horloge.maintenant.getTime() + 30 * J * 1000).toISOString());
    avancer(b, 60 * J); // encore un trou : J-7 part, rien ne s'efface
    await b.cron();
    expect(sujets(b)).toHaveLength(2);
    expect(await objets()).toBe(3);
    await jours(b, 6);
    expect(await objets()).toBe(3);
    await jours(b, 1);
    expect(await objets()).toBe(0);
  });

  it("50 comptes au plus par passage", async () => {
    const b = banc(PURGE);
    await env.DB.batch(
      Array.from({ length: 60 }, (_, i) =>
        env.DB.prepare(
          "INSERT INTO accounts (account_id, email, cree_le, last_sync_at, state, conditions_version, conditions_acceptees_le, j30_le, j7_le, echeance_le) VALUES (?, ?, ?1, ?1, 'actif', 'v', ?1, ?1, ?1, ?1)".replace("(?, ?, ?1", "(?2, ?3, ?1"),
        ).bind("2026-01-01T00:00:00.000Z", i.toString(16).padStart(32, "0"), `c${i}@exemple.fr`),
      ),
    );
    await b.quart();
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM accounts WHERE videe_le IS NOT NULL").first<number>("n")).toBe(50);
    await b.quart();
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM accounts WHERE videe_le IS NOT NULL").first<number>("n")).toBe(60);
  });
});

describe("Y45 : une synchronisation annule tout", () => {
  it("chaque geste réarme, et le cycle recommence de zéro", async () => {
    const b = banc(PURGE);
    const { id } = await copie(b);
    avancer(b, 150 * J);
    await b.cron();
    await jours(b, 23);
    expect((await compte(id)).j7_le).not.toBeNull();
    const jeton = await connecter(b, A);
    const poser = () => env.DB.prepare("UPDATE accounts SET j30_le = 'x', j7_le = 'x', echeance_le = 'x', envoi_essais = 2 WHERE account_id = ?").bind(id).run();
    for (const [m, p, corps] of [
      ["POST", "/v1/sync/touch", {}],
      ["POST", "/v1/photos/urls", { sha256: ["0".repeat(64)] }],
      ["GET", "/v1/albums", undefined],
      ["GET", `/v1/albums/${ALBUM_ID}`, undefined],
    ] as const) {
      await poser();
      expect((await b.appel(m, p, corps, porteur(jeton))).status, p).toBe(200);
      expect(await compte(id), p).toMatchObject({ j30_le: null, j7_le: null, echeance_le: null, envoi_essais: 0, last_sync_at: b.horloge.maintenant.toISOString() });
    }
    await jours(b, 20);
    expect(await objets()).toBe(3);
    avancer(b, 130 * J);
    await b.cron();
    expect(sujets(b)).toHaveLength(3); // J-30, J-7, puis un J-30 neuf
  });

  it("pendant l'envoi du rappel : le rappel ne compte pas", async () => {
    const email = emailReglable();
    const b = banc(PURGE, email);
    const { id } = await copie(b);
    avancer(b, 150 * J);
    const jeton = await connecter(b, A);
    email.avant = async () => {
      email.avant = null;
      await b.appel("POST", "/v1/sync/touch", {}, porteur(jeton));
    };
    await b.cron();
    expect(await compte(id)).toMatchObject({ j30_le: null, echeance_le: null, envoi_pris_le: null });
    await jours(b, 40);
    expect(await objets()).toBe(3);
  });

  it("à la seconde avant l'effacement : rien ne part ; pendant : 503, puis la copie revient", async () => {
    const list = env.PHOTOS!.list.bind(env.PHOTOS!);
    let pendant: (() => Promise<void>) | null = null;
    const PHOTOS = new Proxy(env.PHOTOS!, {
      get(t, k) {
        if (k === "list")
          return async (o: R2ListOptions) => {
            const f = o.prefix?.startsWith("a/") && o.prefix.length > 2 ? pendant : null;
            pendant = f ? null : pendant;
            await f?.();
            return list(o);
          };
        const v = Reflect.get(t, k) as unknown;
        return typeof v === "function" ? v.bind(t) : v;
      },
    });
    const b = banc({ ...PURGE, PHOTOS });
    const { id } = await copie(b);
    avancer(b, 150 * J);
    await b.cron();
    await jours(b, 23);
    avancer(b, 7 * J - 1);
    const jeton = await connecter(b, A);
    await b.appel("POST", "/v1/sync/touch", {}, porteur(jeton));
    avancer(b, 1);
    await b.cron();
    expect(await objets()).toBe(3);

    avancer(b, 150 * J);
    await b.cron();
    await jours(b, 29);
    avancer(b, J);
    const jeton2 = await connecter(b, A);
    let statut = 0;
    pendant = async () => {
      statut = (await b.appel("POST", "/v1/sync/touch", {}, porteur(jeton2))).status;
    };
    await b.cron();
    expect(statut).toBe(503);
    expect(await objets()).toBe(0);
    expect((await compte(id)).videe_le).not.toBeNull();
    const refs = await photosPretes(b, jeton2, 1, 9);
    expect((await poserAlbum(b, jeton2, enveloppe(refs), "creer")).status).toBe(201);
    expect(await compte(id)).toMatchObject({ videe_le: null, purge_le: null });
    await jours(b, 40);
    expect(await nombre("accounts")).toBe(1);
    expect(await objets()).toBe(2);
  });

  it("un effacement interrompu reprend après son bail, et s'alerte si la purge est coupée", async () => {
    let panne = false;
    const PHOTOS = new Proxy(env.PHOTOS!, {
      get(t, k) {
        if (k === "delete" && panne) return () => Promise.reject(new Error("panne"));
        const v = Reflect.get(t, k) as unknown;
        return typeof v === "function" ? v.bind(t) : v;
      },
    });
    const b = banc({ ...PURGE, PHOTOS });
    const { id } = await copie(b);
    const vieux = "2027-02-01T00:00:00.000Z";
    await env.DB.prepare("UPDATE accounts SET j30_le = ?1, j7_le = ?1, echeance_le = ?1 WHERE account_id = ?2").bind(vieux, id).run();
    avancer(b, 200 * J);
    panne = true;
    await b.quart();
    expect(await compte(id)).toMatchObject({ purge_le: b.horloge.maintenant.toISOString(), videe_le: null });
    expect(await nombre("photos")).toBe(2);
    b.env.PURGE_ENABLED = "false";
    avancer(b, 1800);
    await b.cron();
    expect(alertes(b)).toContain("purge_interrompue");
    b.env.PURGE_ENABLED = "true";
    panne = false;
    await b.quart();
    expect(await objets()).toBe(0);
    expect(await compte(id)).toMatchObject({ purge_le: null });
  });
});

describe("Y46 : les e-mails", () => {
  it("un échec : réessayé trois jours, puis l'alerte ; jamais d'effacement ; `relancer` le rend", async () => {
    const email = emailReglable();
    const b = banc(PURGE, email);
    const { id } = await copie(b);
    avancer(b, 150 * J);
    email.erreur = "E_RECIPIENT_SUPPRESSED";
    await b.cron();
    expect(await compte(id)).toMatchObject({ j30_le: null, envoi_essais: 1, envoi_pris_le: null });
    expect(await nombre("liens_garde")).toBe(0);
    await b.cron(); // le même jour : pas de second essai
    expect((await compte(id)).envoi_essais).toBe(1);
    await jours(b, 2);
    expect(alertes(b)).toEqual([]);
    await jours(b, 1);
    expect((await compte(id)).envoi_essais).toBe(4);
    expect(alertes(b)).toEqual(["rappel_en_echec"]);
    email.erreur = null;
    await jours(b, 60);
    expect(sujets(b)).toEqual([]);
    expect(await objets()).toBe(3);
    expect((await env.DB.prepare(SQL_BLOQUES).all()).results).toHaveLength(1);
    await env.DB.prepare(sqlRelancer(A)).run();
    await jours(b, 1);
    expect(sujets(b)).toHaveLength(1);
    expect(await objets()).toBe(3);
  });

  it("un J-7 en échec retient l'effacement ; réussi plus tard, il laisse sept jours", async () => {
    const email = emailReglable();
    const b = banc(PURGE, email);
    const { id } = await copie(b);
    avancer(b, 150 * J);
    await b.cron();
    await jours(b, 22);
    email.erreur = "E_DELIVERY_FAILED";
    await jours(b, 2);
    email.erreur = null;
    await jours(b, 1); // 175 jours
    expect((await compte(id)).echeance_le).toBe(new Date(b.horloge.maintenant.getTime() + 7 * J * 1000).toISOString());
    await jours(b, 6);
    expect(await objets()).toBe(3);
    await jours(b, 1);
    expect(await objets()).toBe(0);
  });

  it("un envoi pris et jamais rendu ne repart pas, n'autorise rien, et s'alerte", async () => {
    const b = banc(PURGE);
    const { id } = await copie(b);
    avancer(b, 150 * J);
    await env.DB.prepare("UPDATE accounts SET envoi_pris_le = ? WHERE account_id = ?").bind(new Date(b.horloge.maintenant.getTime() - J * 1000).toISOString(), id).run();
    await b.cron();
    await jours(b, 60);
    expect(sujets(b)).toEqual([]);
    expect(await objets()).toBe(3);
    expect(alertes(b)).toEqual(["rappel_incertain"]);
  });

  it("le plafond du jour : le reste attend demain, son échéance recule d'autant", async () => {
    const b = banc({ ...PURGE, RAPPELS_PAR_JOUR: "1" });
    await copie(b);
    const autre = await copie(b, "bb@exemple.fr", "198.51.100.9");
    avancer(b, 150 * J);
    await b.cron();
    await b.cron();
    const rappeles = () => b.email.envoyes.filter((m) => m.subject.includes("quitteront"));
    expect(rappeles()).toHaveLength(1);
    await jours(b, 1);
    expect(rappeles()).toHaveLength(2);
    const apres = await env.DB.prepare("SELECT MAX(echeance_le) AS e FROM accounts").first<string>("e");
    expect(apres).toBe(new Date(b.horloge.maintenant.getTime() + 30 * J * 1000).toISOString());
    expect(autre.id).toMatch(/^[0-9a-f]{32}$/);
    // Les codes de connexion ont leur propre compteur.
    expect((await b.appel("POST", "/v1/auth/start", { email: "z@exemple.fr" })).status).toBe(202);
  });

  it("le quota de Cloudflare vide : le passage s'arrête, aucun essai compté, aucune date avancée", async () => {
    const email = emailReglable();
    const b = banc(PURGE, email);
    const { id } = await copie(b);
    avancer(b, 150 * J);
    email.erreur = "E_DAILY_LIMIT_EXCEEDED";
    await jours(b, 6);
    expect(await compte(id)).toMatchObject({ envoi_essais: 0, envoi_pris_le: null, j30_le: null, echeance_le: null });
    expect(alertes(b)).toContain("quota_envoi");
    email.erreur = null;
    await jours(b, 1);
    expect(sujets(b)).toHaveLength(1);
  });

  it("dans la langue de la dernière connexion", async () => {
    const b = banc();
    await copie(b);
    avancer(b, J);
    await connecter(b, A, { ...APPAREIL, lang: "en" });
    avancer(b, 149 * J);
    await b.cron();
    expect(b.email.envoyes.at(-1)!.subject).toBe("[sandbox] Your albums will leave our servers on 30 June");
    expect(b.email.envoyes.at(-1)!.text).toMatch(/\/keep\/[A-Za-z0-9_-]{43}\n/);
  });
});

describe("Y64 : « Garder ma copie »", () => {
  async function rappele() {
    const b = banc(PURGE);
    const c = await copie(b);
    avancer(b, 150 * J);
    await b.cron();
    return { b, ...c, chemin: lien(b) };
  }

  it("un GET (antivirus, aperçu) ne change rien ; le POST prolonge ; rejoué, plus rien", async () => {
    const { b, id, chemin } = await rappele();
    const avant = await compte(id);
    for (let i = 0; i < 3; i++) {
      const r = await b.appel("GET", chemin);
      expect(r.status).toBe(200);
      const html = await r.text();
      expect(html).toContain('<form method="post"><button type="submit">Garder ma copie</button></form>');
      expect(html).not.toMatch(/<script|src=|href=|Corse|exemple\.fr/);
    }
    expect((await b.appel("HEAD", chemin)).status).toBe(404);
    expect(await compte(id)).toEqual(avant);

    avancer(b, 3600);
    const cree = b.horloge.maintenant.toISOString();
    const r = await b.appel("POST", chemin, "", { "content-type": "application/x-www-form-urlencoded" });
    expect(r.status).toBe(200);
    expect(await r.text()).toContain("27\u00a0novembre\u00a02027");
    expect(await compte(id)).toMatchObject({ last_sync_at: cree, j30_le: null, j7_le: null, echeance_le: null });
    avancer(b, 5 * J);
    expect(await (await b.appel("POST", chemin)).text()).toContain("27\u00a0novembre\u00a02027");
    expect((await compte(id)).last_sync_at).toBe(cree);
    expect(await (await b.appel("GET", chemin)).text()).not.toContain("<form");
    await jours(b, 40);
    expect(await objets()).toBe(3);
  });

  it("un vieux lien ne prolonge pas l'échéance suivante", async () => {
    const { b, id, chemin } = await rappele();
    await b.appel("POST", chemin);
    avancer(b, 150 * J);
    await b.cron();
    const base = (await compte(id)).last_sync_at;
    await b.appel("POST", chemin);
    expect((await compte(id)).last_sync_at).toBe(base);
    expect(lien(b)).not.toBe(chemin);
    await b.appel("POST", lien(b));
    expect((await compte(id)).last_sync_at).not.toBe(base);
  });

  it("les liens de J-30 et de J-7 valent tous deux", async () => {
    const { b, id, chemin } = await rappele();
    await jours(b, 23);
    expect(lien(b)).not.toBe(chemin);
    await b.appel("POST", chemin);
    expect((await compte(id)).j7_le).toBeNull();
  });

  it("en-têtes stricts, jeton haché en base, jamais au journal", async () => {
    const { b, chemin } = await rappele();
    const r = await b.appel("GET", chemin);
    const csp = r.headers.get("content-security-policy")!;
    expect(csp).toMatch(/^default-src 'none'; style-src 'sha256-[A-Za-z0-9+/]{43}='; form-action 'self'; frame-ancestors 'none'; base-uri 'none'$/);
    // L'empreinte est celle de la feuille servie, sinon la page perd son style.
    const style = (await r.text()).match(/<style>([\s\S]*)<\/style>/)![1]!;
    const h = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(style)))));
    expect(csp).toContain(`'sha256-${h}'`);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(r.headers.get("referrer-policy")).toBe("no-referrer");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(r.headers.get("set-cookie")).toBeNull();
    const jeton = chemin.split("/").at(-1)!;
    expect(JSON.stringify((await env.DB.prepare("SELECT * FROM liens_garde").all()).results)).not.toContain(jeton);
    expect(b.journal.join("\n")).not.toContain(jeton);
    expect(b.journal).toContain(JSON.stringify({ route: "GET /garder/{jeton}", statut: 200 }));
  });

  it("lien inconnu, copie effacée : la même page, sans date", async () => {
    const { b, chemin } = await rappele();
    await jours(b, 30);
    expect(await objets()).toBe(0);
    const inconnu = await b.appel("GET", `/garder/${"A".repeat(43)}`);
    const efface = await b.appel("POST", chemin);
    expect([inconnu.status, efface.status]).toEqual([404, 404]);
    expect(await efface.text()).toBe(await inconnu.text());
    expect((await b.appel("GET", "/garder/court")).status).toBe(404);
    expect(await (await b.appel("GET", `/keep/${"A".repeat(43)}`)).text()).toContain('<html lang="en">');
  });
});

describe("Y52 : le compte vidé", () => {
  it("une connexion après l'effacement le garde", async () => {
    const b = banc(PURGE);
    const { id } = await copie(b);
    avancer(b, 150 * J);
    await b.cron();
    await jours(b, 30);
    expect((await compte(id)).videe_le).not.toBeNull();
    await jours(b, 20);
    await connecter(b, A);
    await jours(b, 29);
    expect(await nombre("accounts")).toBe(1);
    await jours(b, 1);
    expect(await nombre("accounts")).toBe(0);
  });
});

describe("Y47 : la suspension", () => {
  it("gelé : aucune route ne sert, rien ne s'efface, le motif part une fois ; dégelé, tout revient", async () => {
    const b = banc(PURGE);
    const { jeton, id } = await copie(b);
    const motif = "Contenu signalé : l'album « Corse »";
    const r = await env.DB.prepare(sqlGeler(" A@Exemple.fr ", motif, b.horloge.maintenant.toISOString())).all();
    expect(r.results).toEqual([{ account_id: id }]);
    for (const [m, p] of [["GET", "/v1/albums"], ["GET", "/v1/quota"], ["POST", "/v1/sync/touch"], ["POST", "/v1/account/delete/start"], ["GET", "/v1/sessions"]] as const) {
      const x = await b.appel(m, p, m === "GET" ? undefined : {}, porteur(jeton));
      expect(x.status, p).toBe(403);
      expect(await x.text()).toBe('{"error":"account_suspended"}');
    }
    await b.quart();
    await b.quart();
    expect(sujets(b)).toEqual(["La synchronisation de votre compte Booklibre est suspendue"]);
    expect(b.email.envoyes.at(-1)!.text).toContain(motif);
    expect(b.journal.join("\n")).not.toContain("signalé");
    // Se reconnecter ne le contourne pas et ne l'efface pas.
    avancer(b, 61);
    await expect(connecter(b, A)).rejects.toThrow("verify : 403");
    avancer(b, 150 * J);
    await b.cron();
    await jours(b, 70);
    expect(sujets(b)).toHaveLength(1);
    expect(await objets()).toBe(3);
    expect((await env.DB.prepare(sqlVoir(id)).all()).results).toHaveLength(1);

    await env.DB.prepare(sqlDegeler(id, b.horloge.maintenant.toISOString())).run();
    await jours(b, 1);
    expect(sujets(b)).toHaveLength(1);
    const neuf = await connecter(b, A);
    expect((await b.appel("GET", "/v1/albums", undefined, porteur(neuf))).status).toBe(200);
  });

  it("le SQL refuse ce qui n'est pas un compte, et garde une apostrophe à sa place", () => {
    const t = "2027-01-01T00:00:00.000Z";
    for (const c of ["", "x", "a' OR 1=1", "a b@c.fr"]) expect(() => sqlGeler(c, "m", t), c).toThrow();
    for (const m of ["", "  ", "x".repeat(501), "a\nb", "a\u202eb"]) expect(() => sqlGeler(A, m, t)).toThrow();
    expect(sqlGeler("o'neil@exemple.fr", "l'album", t)).toContain("email = 'o''neil@exemple.fr'");
    expect(sqlGeler(A, "l'album", t)).toContain("gele_motif = 'l''album'");
  });
});

describe("les retours du checker", () => {
  /** La base, avec un geste glissé juste avant l'UPDATE qui commence ainsi. */
  function baseAvec(debut: string) {
    const f = { avant: null as (() => Promise<void>) | null, DB: null as unknown as D1Database };
    f.DB = new Proxy(env.DB, {
      get(t, k) {
        if (k === "prepare")
          return (sql: string) => {
            const s = t.prepare(sql);
            if (!f.avant || !sql.startsWith(debut)) return s;
            return {
              bind: (...a: unknown[]) => ({
                run: async () => {
                  const g = f.avant;
                  f.avant = null;
                  await g?.();
                  return s.bind(...a).run();
                },
              }),
            };
          };
        const v = Reflect.get(t, k) as unknown;
        return typeof v === "function" ? v.bind(t) : v;
      },
    });
    return f;
  }
  async function echue(b: Banc) {
    const c = await copie(b);
    avancer(b, 150 * J);
    await b.cron();
    avancer(b, 23 * J);
    await b.cron();
    avancer(b, 7 * J);
    return { ...c, jeton: await connecter(b, A) };
  }

  it("Y45 : l'effacement entre l'authentification et la synchronisation : rien d'acquitté ne s'efface ensuite", async () => {
    // En cours : 503. Fini : la copie n'est plus là, l'écriture ne la trouve pas.
    for (const [cas, attendu] of [["en cours", 503], ["fini", 404]] as const) {
      await viderBase();
      const base = baseAvec("UPDATE accounts SET last_sync_at = ?, ");
      const b = banc({ ...PURGE, DB: base.DB });
      const { jeton, id } = await echue(b);
      base.avant = async () => {
        if (cas === "fini") await b.quart();
        else await env.DB.prepare("UPDATE accounts SET purge_le = ? WHERE account_id = ?").bind(b.horloge.maintenant.toISOString(), id).run();
      };
      expect((await poserAlbum(b, jeton, enveloppe([]), 1)).status, cas).toBe(attendu);
      expect(base.avant).toBeNull();
      if (cas === "en cours") expect((await compte(id)).j7_le).not.toBeNull();
      else expect(await objets()).toBe(0);
    }
  });

  it("Y45 : l'effacement au milieu d'un PUT d'album : la synchronisation l'a déjà écarté", async () => {
    let avant: (() => Promise<void>) | null = null;
    const PHOTOS = new Proxy(env.PHOTOS!, {
      get(t, k) {
        const v = Reflect.get(t, k) as unknown;
        if (k === "put")
          return async (...a: Parameters<R2Bucket["put"]>) => {
            const g = avant;
            avant = null;
            await g?.();
            return t.put(...a);
          };
        return typeof v === "function" ? v.bind(t) : v;
      },
    });
    const b = banc({ ...PURGE, PHOTOS });
    const { jeton } = await echue(b);
    let passe = false;
    avant = async () => {
      await b.quart();
      passe = true;
    };
    expect((await poserAlbum(b, jeton, enveloppe([]), 1)).status).toBe(200);
    expect(passe).toBe(true);
    expect(await nombre("album_versions")).toBe(2);
    expect(await objets()).toBe(4);
  });

  it("Y47 : un compte suspendu garde ses versions remplacées, ses albums supprimés et ses photos libérées", async () => {
    const b = banc(PURGE);
    const { jeton, id } = await copie(b);
    expect((await poserAlbum(b, jeton, enveloppe([]), 1)).status).toBe(200);
    expect((await b.appel("DELETE", `/v1/albums/${ALBUM_ID}`, undefined, { ...porteur(jeton), "if-match": '"2"' })).status).toBe(204);
    await env.DB.prepare(sqlGeler(id, "motif", b.horloge.maintenant.toISOString())).run();
    const etat = async () => [await objets(), await nombre("album_versions"), await nombre("albums"), await nombre("photos")];
    expect(await etat()).toEqual([4, 2, 1, 2]);
    await jours(b, 65);
    expect(await etat()).toEqual([4, 2, 1, 2]);
    await env.DB.prepare(sqlDegeler(id, b.horloge.maintenant.toISOString())).run();
    await jours(b, 32);
    expect(await etat()).toEqual([0, 0, 0, 0]);
    expect((await compte(id)).octets_utilises).toBe(0);
  });

  it("Y47 : une suspension posée pendant la suppression du compte l'emporte", async () => {
    const base = baseAvec("UPDATE accounts SET state = 'suppression_demandee'");
    const b = banc({ DB: base.DB });
    const { jeton, id } = await copie(b);
    avancer(b, 61);
    const defi = (await (await b.appel("POST", "/v1/account/delete/start", { lang: "fr" }, porteur(jeton))).json()) as { challenge_id: string };
    const code = b.email.envoyes.at(-1)!.text.match(/\b\d{6}\b/)![0];
    base.avant = async () => {
      await env.DB.prepare(sqlGeler(id, "motif", b.horloge.maintenant.toISOString())).run();
    };
    expect((await b.appel("DELETE", "/v1/account", { challenge_id: defi.challenge_id, code }, porteur(jeton))).status).toBe(403);
    expect(base.avant).toBeNull();
    await jours(b, 2);
    expect(await objets()).toBe(3);
    expect((await compte(id)).state).toBe("actif");
  });

  it("Y52 : une connexion suivie d'une déconnexion garde aussi le compte vidé", async () => {
    const b = banc(PURGE);
    await echue(b);
    await b.cron();
    await jours(b, 20);
    const jeton = await connecter(b, A);
    await b.appel("DELETE", "/v1/session", undefined, porteur(jeton));
    await jours(b, 29);
    expect(await nombre("accounts")).toBe(1);
    await jours(b, 1);
    expect(await nombre("accounts")).toBe(0);
  });

  it("« copie effacée » retardé par le plafond part quand même si l'app est revenue, une fois", async () => {
    const b = banc({ ...PURGE, RAPPELS_PAR_JOUR: "1" });
    const { jeton } = await echue(b);
    const t = b.horloge.maintenant.toISOString();
    await env.DB.prepare("INSERT INTO compteurs (cle, tranche, n, cree_le) VALUES ('rappels-global', ?, 1, ?)").bind(t.slice(0, 10), t).run();
    await b.cron();
    expect(await objets()).toBe(0);
    expect(sujets(b)).not.toContain(EFFACEE);
    expect((await b.appel("GET", "/v1/quota", undefined, porteur(jeton))).status).toBe(200);
    await jours(b, 3);
    expect(sujets(b).filter((s) => s === EFFACEE)).toHaveLength(1);
  });

  it("« copie effacée » ne part jamais deux fois : l'app revient pendant l'envoi, un autre cron passe (Y46)", async () => {
    const email = emailReglable();
    const b = banc(PURGE, email);
    const { jeton } = await echue(b);
    let passe = false;
    email.avant = async () => {
      email.avant = null;
      expect((await b.appel("GET", "/v1/quota", undefined, porteur(jeton))).status).toBe(200);
      avancer(b, 1);
      await b.quart();
      passe = true;
    };
    await b.quart();
    expect(passe).toBe(true);
    await jours(b, 2);
    expect(sujets(b).filter((s) => s === EFFACEE)).toHaveLength(1);
  });

  it("« copie effacée » dont le cron est tué juste après l'envoi : l'app revient, il ne repart pas ; relancé à la main, si", async () => {
    for (const revient of [true, false]) {
      await viderBase();
      const base = baseAvec("UPDATE accounts SET videe_mail_du = NULL, envoi_pris_le = NULL");
      const b = banc({ ...PURGE, DB: base.DB });
      const { jeton } = await echue(b);
      base.avant = () => Promise.reject(new Error("isolat tué"));
      await b.quart().catch(() => {});
      expect(base.avant).toBeNull();
      const partis = () => sujets(b).filter((s) => s === EFFACEE).length;
      expect(partis()).toBe(1);
      avancer(b, 2 * 3600);
      await b.quart();
      if (revient) await b.appel("GET", "/v1/quota", undefined, porteur(jeton));
      await jours(b, 2);
      expect(partis()).toBe(1);
      if (revient) continue;
      await env.DB.prepare(sqlRelancer(A)).run();
      await b.quart();
      expect(partis()).toBe(2);
    }
  });

  it("« copie effacée » refusé puis accepté : un échec rend le dû, même si l'app est revenue", async () => {
    for (const code of ["E_DELIVERY_FAILED", "E_DAILY_LIMIT_EXCEEDED"]) {
      await viderBase();
      const email = emailReglable();
      const b = banc(PURGE, email);
      const { jeton } = await echue(b);
      email.erreur = code;
      await b.quart();
      expect(await objets()).toBe(0);
      expect(sujets(b), code).not.toContain(EFFACEE);
      await b.appel("GET", "/v1/quota", undefined, porteur(jeton));
      email.erreur = null;
      await jours(b, 3);
      expect(sujets(b).filter((s) => s === EFFACEE), code).toHaveLength(1);
    }
  });

  it("« copie effacée » retenu par une suspension : la date annoncée est à venir", async () => {
    const email = emailReglable();
    const b = banc(PURGE, email);
    const { id } = await echue(b);
    email.erreur = "E_DAILY_LIMIT_EXCEEDED";
    await b.quart();
    email.erreur = null;
    await env.DB.prepare(sqlGeler(id, "motif", b.horloge.maintenant.toISOString())).run();
    await jours(b, 100);
    await env.DB.prepare(sqlDegeler(id, b.horloge.maintenant.toISOString())).run();
    await b.quart();
    const mail = email.envoyes.find((m) => m.subject.endsWith(EFFACEE))!;
    const date = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Paris" });
    expect(mail.text).toContain(date.format(new Date(b.horloge.maintenant.getTime() + 30 * J * 1000)));
  });
});

describe("Y50 : dix erreurs provoquées, le journal relu", () => {
  it("ni e-mail, ni IP, ni jeton, ni titre, ni corps", async () => {
    const email = emailReglable();
    const b = banc(PURGE, email);
    const { jeton, id } = await copie(b, "camille.secret@exemple.fr", "198.51.100.77");
    avancer(b, 150 * J);
    await b.cron();
    const garde = lien(b, "camille.secret@exemple.fr");
    const h = porteur(await connecter(b, "camille.secret@exemple.fr"));
    const erreurs: [string, () => Promise<Response>, number][] = [
      ["corps cassé", () => b.appel("POST", "/v1/auth/start", "{camille"), 400],
      ["code faux", () => b.appel("POST", "/v1/auth/verify", { challenge_id: "A".repeat(22), code: "123456", ...APPAREIL }), 400],
      ["jeton expiré", () => b.appel("GET", "/v1/albums", undefined, porteur(jeton)), 401],
      ["route inconnue", () => b.appel("GET", "/v1/camille.secret@exemple.fr"), 404],
      ["lien et recherche", () => b.appel("GET", `${garde}?u=camille`), 404],
      ["lien inconnu", () => b.appel("POST", `/garder/${"Z".repeat(43)}`), 404],
      ["album refusé", () => poserAlbum(b, h.authorization!.slice(7), { ...enveloppe([]), album: { ...enveloppe([]).album, root: "/Users/camille" } }, null), 428],
      ["conflit", () => poserAlbum(b, h.authorization!.slice(7), enveloppe([]), 9), 412],
      ["photo trop grande", () => b.appel("POST", "/v1/photos/begin", { photos: [{ sha256: "a".repeat(64), size: 2e8 }] }, h), 413],
      ["base en panne", async () => {
        const DB = b.env.DB;
        b.env.DB = { prepare: () => { throw new Error("camille.secret@exemple.fr"); } } as unknown as D1Database;
        const r = await b.appel("GET", "/v1/albums", undefined, h);
        b.env.DB = DB;
        return r;
      }, 500],
    ];
    for (const [nom, f, statut] of erreurs) expect((await f()).status, nom).toBe(statut);
    await env.DB.prepare(sqlGeler(id, "Motif Intime", b.horloge.maintenant.toISOString())).run();
    email.erreur = "E_RECIPIENT_NOT_ALLOWED";
    await b.cron();
    const tout = b.journal.join("\n");
    expect(tout).toContain('"evt":"email_echoue","genre":"suspension","code":"E_RECIPIENT_NOT_ALLOWED"');
    for (const x of ["camille", "exemple.fr", "198.51.100", "203.0.113", "bls1_", garde.split("/").at(-1)!, "Corse", "Ajaccio", "Mac d'essai", "Motif Intime", id, ALBUM_ID, "a".repeat(64)]) {
      expect(tout, x).not.toContain(x);
    }
    for (const l of b.journal) expect(() => JSON.parse(l)).not.toThrow();
  });
});

