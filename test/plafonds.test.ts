// Y9, Y10, Y17 : les plafonds, leurs compteurs et l'alerte à 80 %.

import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { PLAFONDS } from "../src/config";
import { ipComptee } from "../src/ident";
import { APPAREIL, avancer, banc, connecter, porteur, viderBase } from "./aide";

beforeEach(viderBase);

const start = (b: ReturnType<typeof banc>, a: string, ip = "203.0.113.7") =>
  b.appel("POST", "/v1/auth/start", { email: a }, { "cf-connecting-ip": ip });

describe("Y9 : les plafonds de start", () => {
  it("une demande par minute et par adresse", async () => {
    const b = banc();
    expect((await start(b, "a@exemple.fr")).status).toBe(202);
    avancer(b, 59);
    expect((await start(b, "a@exemple.fr")).status).toBe(429);
    avancer(b, 1);
    expect((await start(b, "a@exemple.fr")).status).toBe(202);
  });

  it("cinq par heure et dix par jour par adresse, quelle que soit l'IP", async () => {
    const b = banc();
    for (let i = 0; i < 5; i++) {
      expect((await start(b, "a@exemple.fr", `198.51.100.${i}`)).status).toBe(202);
      avancer(b, 61);
    }
    expect((await start(b, "a@exemple.fr", "198.51.100.99")).status).toBe(429);
    avancer(b, 3600);
    for (let i = 0; i < 5; i++) {
      expect((await start(b, "a@exemple.fr", `198.51.101.${i}`)).status).toBe(202);
      avancer(b, 61);
    }
    avancer(b, 3600);
    expect((await start(b, "a@exemple.fr", "198.51.102.1")).status).toBe(429);
  });

  it("dix par heure et trente par jour par IP ; une IPv6 compte par /64", async () => {
    const b = banc({ EMAILS_PAR_JOUR: "150" });
    for (let i = 0; i < 10; i++) expect((await start(b, `x${i}@exemple.fr`, `2001:db8:1:2::${i + 1}`)).status).toBe(202);
    // Une autre adresse du même /64 : même compteur.
    expect((await start(b, "y@exemple.fr", "2001:db8:1:2:ffff::9")).status).toBe(429);
    // Un autre /64 : un autre compteur.
    expect((await start(b, "y@exemple.fr", "2001:db8:1:3::1")).status).toBe(202);
    expect(ipComptee("2001:db8:1:2::1")).toBe(ipComptee("2001:0db8:0001:0002:abcd::1"));
    for (let h = 1; h < 3; h++) {
      avancer(b, 3600);
      for (let i = 0; i < 10; i++) expect((await start(b, `h${h}-${i}@exemple.fr`, "2001:db8:1:2::1")).status).toBe(202);
    }
    avancer(b, 3600);
    expect((await start(b, "z@exemple.fr", "2001:db8:1:2::1")).status).toBe(429);
  });

  it("un refus rend les places prises : le compteur horaire de l'IP ne bouge pas", async () => {
    const b = banc();
    expect((await start(b, "a@exemple.fr")).status).toBe(202);
    for (let i = 0; i < 5; i++) expect((await start(b, "a@exemple.fr")).status).toBe(429);
    // Neuf autres adresses passent encore sur cette IP dans l'heure.
    for (let i = 0; i < 9; i++) expect((await start(b, `b${i}@exemple.fr`)).status).toBe(202);
    expect((await start(b, "c@exemple.fr")).status).toBe(429);
  });

  it("le plafond global des e-mails rend 503, et l'alerte part une fois à 80 %", async () => {
    const b = banc();
    const jour = "2026-12-22";
    const seuil = Math.ceil(Number(env.EMAILS_PAR_JOUR) * 0.8);
    await env.DB.prepare("INSERT INTO compteurs (cle, tranche, n, cree_le) VALUES ('emails-global', ?, ?, ?)")
      .bind(jour, seuil - 2, b.horloge.maintenant.toISOString())
      .run();
    expect((await start(b, "a@exemple.fr", "198.51.100.1")).status).toBe(202);
    expect(b.email.envoyes.filter((m) => m.to === "alerts@booklibre.app")).toHaveLength(0);
    expect((await start(b, "b@exemple.fr", "198.51.100.2")).status).toBe(202);
    expect((await start(b, "c@exemple.fr", "198.51.100.3")).status).toBe(202);
    const alertes = b.email.envoyes.filter((m) => m.to === "alerts@booklibre.app");
    expect(alertes).toHaveLength(1);
    expect(alertes[0]!.subject).toContain("emails_global");
    expect(b.journal).toContain(JSON.stringify({ alerte: "emails_global" }));
    await env.DB.prepare("UPDATE compteurs SET n = ? WHERE cle = 'emails-global'").bind(Number(env.EMAILS_PAR_JOUR)).run();
    const r = await start(b, "d@exemple.fr", "198.51.100.4");
    expect(r.status).toBe(503);
    expect(await r.text()).toBe('{"error":"unavailable"}');
  });

  it("les compteurs ne portent ni IP ni e-mail en clair, et se purgent à 48 h", async () => {
    const b = banc();
    await start(b, "secret@exemple.fr", "203.0.113.99");
    const lignes = await env.DB.prepare("SELECT * FROM compteurs").all();
    const texte = JSON.stringify(lignes.results);
    expect(texte).not.toContain("secret");
    expect(texte).not.toContain("203.0.113");
    expect(lignes.results.length).toBeGreaterThan(0);
    avancer(b, 47 * 3600);
    await b.cron();
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM compteurs").first<number>("n")).toBe(lignes.results.length);
    avancer(b, 2 * 3600);
    await b.cron();
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM compteurs").first<number>("n")).toBe(0);
  });

  it("le sel change chaque jour : la même IP n'a pas la même clé le lendemain", async () => {
    const b = banc();
    await start(b, "a@exemple.fr");
    avancer(b, 86_400);
    await start(b, "b@exemple.fr");
    const cles = await env.DB.prepare("SELECT DISTINCT cle FROM compteurs WHERE tranche LIKE '%T%'").all<{ cle: string }>();
    // Deux adresses et deux jours : quatre clés horaires distinctes (2 e-mails, 2 IP-jour).
    expect(new Set(cles.results.map((x) => x.cle)).size).toBe(4);
  });
});

describe("Y9 : les vérifications et les échecs", () => {
  it("dix échecs dans l'heure sur une adresse : plus aucun essai, même juste", async () => {
    const b = banc();
    for (let k = 0; k < 2; k++) {
      const r = await start(b, "a@exemple.fr");
      const { challenge_id } = (await r.json()) as { challenge_id: string };
      const faux = b.dernierCode("a@exemple.fr") === "000000" ? "111111" : "000000";
      for (let i = 0; i < 5; i++) await b.appel("POST", "/v1/auth/verify", { challenge_id, code: faux, ...APPAREIL });
      avancer(b, 61);
    }
    const r = await start(b, "a@exemple.fr");
    const { challenge_id } = (await r.json()) as { challenge_id: string };
    const v = await b.appel("POST", "/v1/auth/verify", { challenge_id, code: b.dernierCode("a@exemple.fr"), ...APPAREIL });
    expect(v.status).toBe(429);
    avancer(b, 3600);
    const r2 = await start(b, "a@exemple.fr");
    const { challenge_id: id2 } = (await r2.json()) as { challenge_id: string };
    expect((await b.appel("POST", "/v1/auth/verify", { challenge_id: id2, code: b.dernierCode("a@exemple.fr"), ...APPAREIL })).status).toBe(200);
  });

  it("trente vérifications par heure et par IP", async () => {
    const b = banc();
    for (let i = 0; i < PLAFONDS.verificationsParIpHeure; i++) {
      const v = await b.appel("POST", "/v1/auth/verify", { challenge_id: "A".repeat(22), code: "123456", ...APPAREIL });
      expect(v.status).toBe(400);
    }
    const v = await b.appel("POST", "/v1/auth/verify", { challenge_id: "A".repeat(22), code: "123456", ...APPAREIL });
    expect(v.status).toBe(429);
  });
});

describe("Y10 : les créations de compte", () => {
  it("trois par jour et par IP ; une connexion à un compte existant ne compte pas", async () => {
    const b = banc();
    for (let i = 0; i < 3; i++) await connecter(b, `c${i}@exemple.fr`);
    await expect(connecter(b, "c3@exemple.fr")).rejects.toThrow("verify : 429");
    // Le compte existant se reconnecte depuis la même IP.
    avancer(b, 61);
    await connecter(b, "c0@exemple.fr", { ...APPAREIL, device_name: "iPhone" });
    // Une autre IP crée encore.
    await connecter(b, "c4@exemple.fr", APPAREIL, "198.51.100.200");
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM accounts").first<number>("n")).toBe(4);
  });

  it("deux cents par jour au total : 503", async () => {
    const b = banc();
    await env.DB.prepare("INSERT INTO compteurs (cle, tranche, n, cree_le) VALUES ('comptes-global', '2026-12-22', ?, ?)")
      .bind(PLAFONDS.comptesGlobalJour, b.horloge.maintenant.toISOString())
      .run();
    await expect(connecter(b, "a@exemple.fr")).rejects.toThrow("verify : 503");
    avancer(b, 86_400);
    await connecter(b, "a@exemple.fr");
  });
});

describe("Y17 : l'e-mail de nouvel appareil", () => {
  it("rien à la création ; un e-mail à chaque appareil suivant, en texte, sans lien", async () => {
    const b = banc();
    await connecter(b, "a@exemple.fr");
    expect(b.email.envoyes.filter((m) => /appareil/.test(m.subject))).toHaveLength(0);
    avancer(b, 61);
    await connecter(b, "a@exemple.fr", { device_name: "iPhone de Camille", platform: "ios", accept_terms: "2026-12-23", lang: "en" });
    const m = b.email.envoyes.at(-1)!;
    expect(m.to).toBe("a@exemple.fr");
    expect(m.from).toBe("no-reply@booklibre.app");
    expect(m.subject).toBe("[sandbox] A new device signed in to your Booklibre account");
    expect(m.text).toContain("iPhone de Camille (iPhone), 2026-12-22 10:01 UTC");
    expect(m.text).not.toMatch(/https?:|www\./);
    expect(Object.keys(m).sort()).toEqual(["from", "html", "subject", "text", "to"]);
  });

  it("compté dans les plafonds : au plafond de l'adresse, il ne part pas", async () => {
    const b = banc();
    await connecter(b, "a@exemple.fr");
    // Huit demandes de plus le même jour : neuf des dix places de l'adresse.
    for (let i = 0; i < 8; i++) {
      avancer(b, 900);
      expect((await start(b, "a@exemple.fr", `198.51.100.${i}`)).status).toBe(202);
    }
    // La dixième connecte un nouvel appareil : son e-mail ne trouve plus de place.
    avancer(b, 900);
    const jeton = await connecter(b, "a@exemple.fr", { ...APPAREIL, device_name: "Appareil 9" }, "198.51.100.9");
    expect(jeton).toMatch(/^bls1_/);
    expect(b.journal).toContain(JSON.stringify({ evt: "nouvel_appareil_plafonne" }));
    const r = await b.appel("GET", "/v1/sessions", undefined, porteur(jeton));
    expect(r.status).toBe(200);
  });
});
