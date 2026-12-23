// Y7, Y8, Y11, Y12, Y14 : la connexion par e-mail et code.

import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { CODE_DUREE_S } from "../src/config";
import { codeNeuf, hmacCode } from "../src/ident";
import { APPAREIL, avancer, banc, connecter, viderBase } from "./aide";
import { POIVRE_TEST } from "./secrets-de-test";
import sourceCompte from "../src/compte.ts?raw";

beforeEach(viderBase);

async function start(b: ReturnType<typeof banc>, a: string, ip?: string): Promise<string> {
  const r = await b.appel("POST", "/v1/auth/start", { email: a }, ip ? { "cf-connecting-ip": ip } : {});
  expect(r.status).toBe(202);
  return ((await r.json()) as { challenge_id: string }).challenge_id;
}

describe("Y7 : start ne dit pas si le compte existe", () => {
  it("même statut, même forme, même en-têtes, un e-mail dans les deux cas", async () => {
    const b = banc();
    await connecter(b, "existe@exemple.fr");
    avancer(b, 120);
    const envoisAvant = b.email.envoyes.length;
    const r1 = await b.appel("POST", "/v1/auth/start", { email: "existe@exemple.fr" });
    const r2 = await b.appel("POST", "/v1/auth/start", { email: "inconnu@exemple.fr" });
    expect(r1.status).toBe(202);
    expect(r2.status).toBe(202);
    expect([...r1.headers].sort()).toEqual([...r2.headers].sort());
    const c1 = (await r1.json()) as Record<string, string>;
    const c2 = (await r2.json()) as Record<string, string>;
    expect(Object.keys(c1)).toEqual(["challenge_id"]);
    expect(Object.keys(c2)).toEqual(["challenge_id"]);
    expect(c1.challenge_id).toHaveLength(22);
    expect(c2.challenge_id).toHaveLength(22);
    // Le même e-mail part, au code près : le texte ne dit pas si un compte existe.
    const [m1, m2] = b.email.envoyes.slice(envoisAvant);
    expect(m1!.text.replace(/\d{6}/g, "")).toBe(m2!.text.replace(/\d{6}/g, ""));
    expect(m1!.subject.replace(/\d{6}/g, "")).toBe(m2!.subject.replace(/\d{6}/g, ""));
    expect(m1!.html.replace(/\d{6}/g, "")).toBe(m2!.html.replace(/\d{6}/g, ""));
  });

  it("temps de réponse comparable (mesuré, médiane de 40 appels)", async () => {
    const b = banc({ EMAILS_PAR_JOUR: "150" });
    // Quarante comptes existants, posés directement en base.
    await env.DB.batch(
      Array.from({ length: 40 }, (_, i) =>
        env.DB
          .prepare(
            "INSERT INTO accounts (account_id, email, cree_le, state, conditions_version, conditions_acceptees_le) VALUES (?, ?, ?, 'actif', '2026-12-22', ?)",
          )
          .bind(i.toString(16).padStart(32, "0"), `existe-${i}@exemple.fr`, "2026-12-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z"),
      ),
    );
    const mesurer = async (a: (i: number) => string) => {
      const t: number[] = [];
      for (let i = 0; i < 40; i++) {
        // Une adresse et une IP neuves à chaque fois : aucun plafond n'entre en jeu.
        const debut = performance.now();
        const r = await b.appel("POST", "/v1/auth/start", { email: a(i) }, { "cf-connecting-ip": `198.51.100.${i}` });
        t.push(performance.now() - debut);
        expect(r.status).toBe(202);
        avancer(b, 61);
      }
      return t.sort((x, y) => x - y)[20]!;
    };
    const existant = await mesurer((i) => `existe-${i}@exemple.fr`);
    const inconnu = await mesurer((i) => `inconnu-${i}@exemple.fr`);
    console.log(`Y7 médianes : existant ${existant.toFixed(2)} ms, inconnu ${inconnu.toFixed(2)} ms`);
    // workerd ne fige pas le temps entre deux I/O : une borne large, le
    // chiffre mesuré va au journal et dans docs/mesures.
    expect(Math.abs(existant - inconnu)).toBeLessThan(Math.max(existant, inconnu) * 0.75 + 5);
  });

  it("start ne lit jamais la table des comptes", async () => {
    const source = sourceCompte;
    const demander = source.slice(source.indexOf("export async function demanderCode"), source.indexOf("export interface Essai"));
    expect(demander).not.toMatch(/accounts/);
  });
});

describe("Y8 : le code", () => {
  it("six chiffres, tous les chiffres sortent, aucun biais grossier", () => {
    const compte = new Array(10).fill(0);
    for (let i = 0; i < 5000; i++) {
      const c = codeNeuf();
      expect(c).toMatch(/^\d{6}$/);
      for (const ch of c) compte[Number(ch)]++;
    }
    for (const n of compte) expect(n).toBeGreaterThan(2400);
  });

  it("valide 10 minutes, pas une seconde de plus", async () => {
    const b = banc();
    const id = await start(b, "a@exemple.fr");
    const code = b.dernierCode("a@exemple.fr");
    avancer(b, CODE_DUREE_S);
    const r = await b.appel("POST", "/v1/auth/verify", { challenge_id: id, code, ...APPAREIL });
    expect(r.status).toBe(400);
  });

  it("cinq essais, puis même le bon code est refusé", async () => {
    const b = banc();
    const id = await start(b, "a@exemple.fr");
    const code = b.dernierCode("a@exemple.fr");
    const faux = code === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) {
      expect((await b.appel("POST", "/v1/auth/verify", { challenge_id: id, code: faux, ...APPAREIL })).status).toBe(400);
    }
    expect((await b.appel("POST", "/v1/auth/verify", { challenge_id: id, code, ...APPAREIL })).status).toBe(400);
  });

  it("un seul valide : un nouveau start rend l'ancien caduc", async () => {
    const b = banc();
    const ancien = await start(b, "a@exemple.fr");
    const ancienCode = b.dernierCode("a@exemple.fr");
    avancer(b, 61);
    const neuf = await start(b, "a@exemple.fr");
    const neufCode = b.dernierCode("a@exemple.fr");
    expect((await b.appel("POST", "/v1/auth/verify", { challenge_id: ancien, code: ancienCode, ...APPAREIL })).status).toBe(400);
    expect((await b.appel("POST", "/v1/auth/verify", { challenge_id: neuf, code: neufCode, ...APPAREIL })).status).toBe(200);
  });

  it("usage unique : le même code ne sert pas deux fois", async () => {
    const b = banc();
    const id = await start(b, "a@exemple.fr");
    const code = b.dernierCode("a@exemple.fr");
    expect((await b.appel("POST", "/v1/auth/verify", { challenge_id: id, code, ...APPAREIL })).status).toBe(200);
    expect((await b.appel("POST", "/v1/auth/verify", { challenge_id: id, code, ...APPAREIL })).status).toBe(400);
  });

  it("course : deux vérifications simultanées du même code, une seule gagne", async () => {
    for (let tour = 0; tour < 5; tour++) {
      await viderBase();
      const b = banc();
      const id = await start(b, `course${tour}@exemple.fr`);
      const code = b.dernierCode(`course${tour}@exemple.fr`);
      const corps = { challenge_id: id, code, ...APPAREIL };
      const rs = await Promise.all([1, 2, 3, 4].map(() => b.appel("POST", "/v1/auth/verify", corps)));
      expect(rs.map((r) => r.status).sort()).toEqual([200, 400, 400, 400]);
      const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM sessions").first<number>("n");
      expect(n).toBe(1);
      expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM accounts").first<number>("n")).toBe(1);
    }
  });
});

describe("Y11 : le code en HMAC poivré", () => {
  it("la base ne garde que HMAC(poivre, challenge_id ‖ email ‖ code)", async () => {
    const b = banc();
    const id = await start(b, "a@exemple.fr");
    const code = b.dernierCode("a@exemple.fr");
    const ligne = await env.DB.prepare("SELECT * FROM challenges WHERE challenge_id = ?").bind(id).first<Record<string, unknown>>();
    expect(ligne!.code_hmac).toBe(await hmacCode(POIVRE_TEST, id, "a@exemple.fr", code));
    expect(JSON.stringify(ligne)).not.toContain(code);
    // Un autre poivre ne retrouve pas la même empreinte.
    expect(ligne!.code_hmac).not.toBe(await hmacCode("un-autre-poivre-0123456789abcdef0123", id, "a@exemple.fr", code));
  });

  it("sans poivre, ou un poivre trop court, 503 partout", async () => {
    for (const CODE_PEPPER of [undefined, "court"]) {
      const b = banc({ CODE_PEPPER });
      expect((await b.appel("POST", "/v1/auth/start", { email: "a@exemple.fr" })).status).toBe(503);
    }
  });
});

describe("Y12 : mauvais code, défi inconnu, défi expiré, même erreur au même octet", () => {
  it("statut, en-têtes et corps identiques", async () => {
    const b = banc();
    const id = await start(b, "a@exemple.fr");
    const code = b.dernierCode("a@exemple.fr");
    const faux = code === "000000" ? "111111" : "000000";
    const lire = async (r: Response) => ({ s: r.status, h: [...r.headers].sort(), c: await r.text() });

    const mauvais = await lire(await b.appel("POST", "/v1/auth/verify", { challenge_id: id, code: faux, ...APPAREIL }));
    const inconnu = await lire(await b.appel("POST", "/v1/auth/verify", { challenge_id: "A".repeat(22), code, ...APPAREIL }));
    const malForme = await lire(await b.appel("POST", "/v1/auth/verify", { challenge_id: "court", code: "12", ...APPAREIL }));
    const id2 = (avancer(b, 61), await start(b, "b@exemple.fr"));
    const code2 = b.dernierCode("b@exemple.fr");
    avancer(b, CODE_DUREE_S + 1);
    const expire = await lire(await b.appel("POST", "/v1/auth/verify", { challenge_id: id2, code: code2, ...APPAREIL }));
    expect(mauvais).toEqual(inconnu);
    expect(expire).toEqual(inconnu);
    expect(malForme).toEqual(inconnu);
    expect(inconnu.s).toBe(400);
    expect(inconnu.c).toBe('{"error":"invalid_code"}');
  });

  it("un code de suppression ne connecte pas", async () => {
    const b = banc();
    const jeton = await connecter(b, "a@exemple.fr");
    avancer(b, 61);
    const r = await b.appel("POST", "/v1/account/delete/start", {}, { authorization: `Bearer ${jeton}` });
    const { challenge_id } = (await r.json()) as { challenge_id: string };
    const v = await b.appel("POST", "/v1/auth/verify", { challenge_id, code: b.dernierCode("a@exemple.fr"), ...APPAREIL });
    expect(await v.text()).toBe('{"error":"invalid_code"}');
  });
});

describe("Y14 : l'acceptation des conditions", () => {
  it("version et date enregistrées à la création", async () => {
    const b = banc();
    await connecter(b, "a@exemple.fr");
    const a = await env.DB.prepare("SELECT conditions_version, conditions_acceptees_le, cree_le, state FROM accounts").first<Record<string, string>>();
    expect(a).toEqual({ conditions_version: "2026-12-23", conditions_acceptees_le: "2026-12-22T10:00:00.000Z", cree_le: "2026-12-22T10:00:00.000Z", state: "actif" });
  });

  it("une autre version, ou aucune, est refusée avant tout essai de code", async () => {
    const b = banc();
    const id = await start(b, "a@exemple.fr");
    const code = b.dernierCode("a@exemple.fr");
    const r = await b.appel("POST", "/v1/auth/verify", { challenge_id: id, code, ...APPAREIL, accept_terms: "2025-01-01" });
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ error: "terms_not_accepted", terms_version: "2026-12-23" });
    const { accept_terms: _, ...sans } = APPAREIL;
    expect((await b.appel("POST", "/v1/auth/verify", { challenge_id: id, code, ...sans })).status).toBe(400);
    // Le code n'a pas été entamé.
    expect(await env.DB.prepare("SELECT essais FROM challenges WHERE challenge_id = ?").bind(id).first<number>("essais")).toBe(0);
    expect((await b.appel("POST", "/v1/auth/verify", { challenge_id: id, code, ...APPAREIL })).status).toBe(200);
  });

  it("une nouvelle version acceptée par un compte existant met la date à jour", async () => {
    const b = banc();
    await connecter(b, "a@exemple.fr");
    avancer(b, 3600);
    const b2 = banc({ CONDITIONS_VERSION: "2027-01-15" });
    b2.horloge.maintenant = b.horloge.maintenant;
    await connecter(b2, "a@exemple.fr", { ...APPAREIL, accept_terms: "2027-01-15" });
    const a = await env.DB.prepare("SELECT conditions_version, conditions_acceptees_le FROM accounts").first<Record<string, string>>();
    expect(a).toEqual({ conditions_version: "2027-01-15", conditions_acceptees_le: "2026-12-22T11:00:00.000Z" });
  });
});
