// Y15, Y16, Y19, Y24 : les sessions, l'isolation entre comptes et la
// suppression du compte.

import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { ETAPES_EFFACEMENT, effacerCompte } from "../src/compte";
import { sha256Hex, traceSuppression } from "../src/ident";
import { APPAREIL, avancer, banc, connecter, porteur, viderBase } from "./aide";
import { POIVRE_TEST } from "./secrets-de-test";

beforeEach(viderBase);

const NON_AUTH = '{"error":"unauthenticated"}';

describe("Y15 : le jeton", () => {
  it("bls1_ et 256 bits, la base ne garde que son SHA-256", async () => {
    const b = banc();
    const jeton = await connecter(b, "a@exemple.fr");
    expect(jeton).toMatch(/^bls1_[A-Za-z0-9_-]{43}$/);
    const s = await env.DB.prepare("SELECT * FROM sessions").first<Record<string, string>>();
    expect(s!.jeton_sha256).toBe(await sha256Hex(jeton));
    expect(JSON.stringify(s)).not.toContain(jeton.slice(5));
  });

  it("Bearer seul : ni cookie, ni paramètre, ni autre schéma", async () => {
    const b = banc();
    const jeton = await connecter(b, "a@exemple.fr");
    const essais: Record<string, string>[] = [
      { cookie: `token=${jeton}` },
      { authorization: `Basic ${jeton}` },
      { authorization: `bearer ${jeton}` },
      { authorization: `Bearer ${jeton}x` },
      { authorization: `Bearer bls1_${"A".repeat(43)}` },
      {},
    ];
    for (const h of essais) {
      const r = await b.appel("GET", "/v1/sessions", undefined, h);
      expect(r.status).toBe(401);
      expect(await r.text()).toBe(NON_AUTH);
    }
    expect((await b.appel("GET", `/v1/sessions?token=${jeton}`)).status).toBe(404);
    expect((await b.appel("GET", "/v1/sessions", undefined, porteur(jeton))).status).toBe(200);
  });

  it("90 jours glissants : un usage repousse l'échéance", async () => {
    const b = banc();
    const jeton = await connecter(b, "a@exemple.fr");
    avancer(b, 89 * 86_400);
    expect((await b.appel("GET", "/v1/sessions", undefined, porteur(jeton))).status).toBe(200);
    avancer(b, 89 * 86_400);
    expect((await b.appel("GET", "/v1/sessions", undefined, porteur(jeton))).status).toBe(200);
    avancer(b, 90 * 86_400);
    expect((await b.appel("GET", "/v1/sessions", undefined, porteur(jeton))).status).toBe(401);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM sessions").first<number>("n")).toBe(0);
  });

  it("365 jours absolus, même utilisée chaque jour", async () => {
    const b = banc();
    const jeton = await connecter(b, "a@exemple.fr");
    for (let j = 0; j < 364; j += 60) {
      avancer(b, 60 * 86_400);
      const attendu = j + 60 < 365 ? 200 : 401;
      expect((await b.appel("GET", "/v1/sessions", undefined, porteur(jeton))).status).toBe(attendu);
    }
  });

  it("vingt sessions au plus par compte : la plus ancienne tombe", async () => {
    const b = banc();
    const premier = await connecter(b, "a@exemple.fr");
    // Les plafonds d'envoi tiennent dix par jour : une connexion par jour.
    for (let i = 0; i < 20; i++) {
      avancer(b, 86_400);
      await connecter(b, "a@exemple.fr", { ...APPAREIL, device_name: `Appareil ${i}` }, `198.51.100.${i}`);
    }
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM sessions").first<number>("n")).toBe(20);
    expect((await b.appel("GET", "/v1/sessions", undefined, porteur(premier))).status).toBe(401);
  });
});

describe("Y16 : une, toutes, la liste", () => {
  it("la liste nomme les appareils et marque la session courante", async () => {
    const b = banc();
    const mac = await connecter(b, "a@exemple.fr");
    avancer(b, 61);
    const iphone = await connecter(b, "a@exemple.fr", { device_name: "iPhone", platform: "ios", accept_terms: "2026-12-22", lang: "fr" });
    const r = await b.appel("GET", "/v1/sessions", undefined, porteur(mac));
    const { sessions } = (await r.json()) as { sessions: Record<string, unknown>[] };
    expect(sessions).toHaveLength(2);
    expect(sessions.find((s) => s.current)).toMatchObject({ device_name: "Mac d'essai", platform: "macos" });
    expect(sessions.find((s) => !s.current)).toMatchObject({ device_name: "iPhone", platform: "ios" });
    expect(Object.keys(sessions[0]!).sort()).toEqual(["created_at", "current", "device_name", "last_used_at", "platform"]);
    expect(JSON.stringify(sessions)).not.toContain(iphone.slice(5));
  });

  it("DELETE /v1/session ne ferme que celle-ci", async () => {
    const b = banc();
    const mac = await connecter(b, "a@exemple.fr");
    avancer(b, 61);
    const iphone = await connecter(b, "a@exemple.fr", { ...APPAREIL, device_name: "iPhone" });
    expect((await b.appel("DELETE", "/v1/session", undefined, porteur(mac))).status).toBe(204);
    expect((await b.appel("GET", "/v1/sessions", undefined, porteur(mac))).status).toBe(401);
    expect((await b.appel("GET", "/v1/sessions", undefined, porteur(iphone))).status).toBe(200);
  });

  it("DELETE /v1/sessions les ferme toutes, celle-ci comprise", async () => {
    const b = banc();
    const mac = await connecter(b, "a@exemple.fr");
    avancer(b, 61);
    const iphone = await connecter(b, "a@exemple.fr", { ...APPAREIL, device_name: "iPhone" });
    expect((await b.appel("DELETE", "/v1/sessions", undefined, porteur(iphone))).status).toBe(204);
    expect((await b.appel("GET", "/v1/sessions", undefined, porteur(mac))).status).toBe(401);
    expect((await b.appel("GET", "/v1/sessions", undefined, porteur(iphone))).status).toBe(401);
  });
});

describe("une session par appareil (arbitrage du 22/12)", () => {
  async function reconnecter(b: ReturnType<typeof banc>, a: string, ancien: string | null) {
    const s = await b.appel("POST", "/v1/auth/start", { email: a });
    const { challenge_id } = (await s.json()) as { challenge_id: string };
    const v = await b.appel("POST", "/v1/auth/verify", { challenge_id, code: b.dernierCode(a), ...APPAREIL }, ancien ? porteur(ancien) : {});
    expect(v.status).toBe(200);
    return ((await v.json()) as { token: string }).token;
  }
  const compterSessions = () => env.DB.prepare("SELECT COUNT(*) AS n FROM sessions").first<number>("n");

  it("reconnexion avec l'ancien jeton : une seule session, l'ancien jeton rend 401", async () => {
    const b = banc();
    const ancien = await connecter(b, "a@exemple.fr");
    avancer(b, 61);
    const neuf = await reconnecter(b, "a@exemple.fr", ancien);
    expect(await compterSessions()).toBe(1);
    const r = await b.appel("GET", "/v1/sessions", undefined, porteur(ancien));
    expect(r.status).toBe(401);
    expect(await r.text()).toBe(NON_AUTH);
    expect((await b.appel("GET", "/v1/sessions", undefined, porteur(neuf))).status).toBe(200);
  });

  it("même expiré, l'ancien jeton connu est remplacé", async () => {
    const b = banc();
    const ancien = await connecter(b, "a@exemple.fr");
    avancer(b, 91 * 86_400);
    // Expiré mais encore en base : aucune requête ni cron ne l'a effacé.
    expect(await compterSessions()).toBe(1);
    await reconnecter(b, "a@exemple.fr", ancien);
    expect(await compterSessions()).toBe(1);
    const reste = await env.DB.prepare("SELECT jeton_sha256 FROM sessions").first<string>("jeton_sha256");
    expect(reste).not.toBe(await sha256Hex(ancien));
  });

  it("sans ancien jeton, une session de plus", async () => {
    const b = banc();
    const ancien = await connecter(b, "a@exemple.fr");
    avancer(b, 61);
    await reconnecter(b, "a@exemple.fr", null);
    expect(await compterSessions()).toBe(2);
    expect((await b.appel("GET", "/v1/sessions", undefined, porteur(ancien))).status).toBe(200);
  });

  it("un jeton inconnu ou mal formé en Authorization ne gêne pas la connexion", async () => {
    const b = banc();
    const jeton = await reconnecter(b, "a@exemple.fr", `bls1_${"A".repeat(43)}`);
    expect(jeton).toMatch(/^bls1_/);
    expect(await compterSessions()).toBe(1);
  });
});

describe("Y19 : l'account_id ne vient que de la session", () => {
  it("un account_id dans un corps est refusé (schéma fermé)", async () => {
    const b = banc();
    const jeton = await connecter(b, "a@exemple.fr");
    const r = await b.appel("POST", "/v1/sync/touch", { account_id: "0".repeat(32) }, porteur(jeton));
    expect(r.status).toBe(400);
  });

  it("le jeton de A ne touche à rien de B", async () => {
    const b = banc();
    const a = await connecter(b, "a@exemple.fr");
    const jb = await connecter(b, "b@exemple.fr");
    // A ferme toutes ses sessions : B reste connecté.
    avancer(b, 61);
    const a2 = await connecter(b, "a@exemple.fr", { ...APPAREIL, device_name: "autre" });
    await b.appel("DELETE", "/v1/sessions", undefined, porteur(a2));
    expect((await b.appel("GET", "/v1/sessions", undefined, porteur(jb))).status).toBe(200);
    expect((await b.appel("GET", "/v1/sessions", undefined, porteur(a))).status).toBe(401);
    // La liste de B ne montre que B.
    const { sessions } = (await (await b.appel("GET", "/v1/sessions", undefined, porteur(jb))).json()) as { sessions: unknown[] };
    expect(sessions).toHaveLength(1);
  });

  it("A ne supprime pas B avec le code de suppression de B : même erreur qu'un code faux", async () => {
    const b = banc();
    const a = await connecter(b, "a@exemple.fr");
    const jb = await connecter(b, "b@exemple.fr");
    avancer(b, 61);
    const r = await b.appel("POST", "/v1/account/delete/start", {}, porteur(jb));
    const { challenge_id } = (await r.json()) as { challenge_id: string };
    const code = b.dernierCode("b@exemple.fr");
    const d = await b.appel("DELETE", "/v1/account", { challenge_id, code }, porteur(a));
    expect(d.status).toBe(400);
    expect(await d.text()).toBe('{"error":"invalid_code"}');
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM accounts WHERE state = 'actif'").first<number>("n")).toBe(2);
    expect((await b.appel("GET", "/v1/sessions", undefined, porteur(jb))).status).toBe(200);
  });
});

describe("Y24 : la suppression du compte", () => {
  async function demander(b: ReturnType<typeof banc>, jeton: string, a: string) {
    avancer(b, 61);
    const r = await b.appel("POST", "/v1/account/delete/start", { lang: "en" }, porteur(jeton));
    expect(r.status).toBe(202);
    const { challenge_id } = (await r.json()) as { challenge_id: string };
    return { challenge_id, code: b.dernierCode(a) };
  }

  it("code de type suppression, sessions mortes aussitôt, D1 effacée, trace HMAC gardée", async () => {
    const b = banc();
    const mac = await connecter(b, "a@exemple.fr");
    avancer(b, 61);
    const iphone = await connecter(b, "a@exemple.fr", { ...APPAREIL, device_name: "iPhone" });
    const { account_id } = (await env.DB.prepare("SELECT account_id FROM accounts").first<{ account_id: string }>())!;
    const defi = await demander(b, mac, "a@exemple.fr");
    expect(b.email.envoyes.at(-1)!.subject).toMatch(/^\[sandbox\] Code to delete your Booklibre account: \d{6}$/);
    const d = await b.appel("DELETE", "/v1/account", defi, porteur(mac));
    expect(d.status).toBe(202);
    expect(await d.json()).toEqual({ state: "deletion_requested" });
    expect((await b.appel("GET", "/v1/sessions", undefined, porteur(iphone))).status).toBe(401);
    expect((await b.appel("GET", "/v1/sessions", undefined, porteur(mac))).status).toBe(401);
    for (const t of ["accounts", "sessions", "challenges"]) {
      expect(await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${t}`).first<number>("n")).toBe(0);
    }
    const trace = await env.DB.prepare("SELECT * FROM suppressions").first<Record<string, string>>();
    expect(trace).toEqual({ account_hmac: await traceSuppression(POIVRE_TEST, account_id), efface_le: b.horloge.maintenant.toISOString() });
  });

  it("un code de connexion ne supprime pas", async () => {
    const b = banc();
    const jeton = await connecter(b, "a@exemple.fr");
    avancer(b, 61);
    const s = await b.appel("POST", "/v1/auth/start", { email: "a@exemple.fr" });
    const { challenge_id } = (await s.json()) as { challenge_id: string };
    const d = await b.appel("DELETE", "/v1/account", { challenge_id, code: b.dernierCode("a@exemple.fr") }, porteur(jeton));
    expect(await d.text()).toBe('{"error":"invalid_code"}');
  });

  it("sans session, 401 ; un code faux, 400 et rien ne bouge", async () => {
    const b = banc();
    const jeton = await connecter(b, "a@exemple.fr");
    const defi = await demander(b, jeton, "a@exemple.fr");
    expect((await b.appel("DELETE", "/v1/account", defi)).status).toBe(401);
    const faux = defi.code === "000000" ? "111111" : "000000";
    expect((await b.appel("DELETE", "/v1/account", { ...defi, code: faux }, porteur(jeton))).status).toBe(400);
    expect((await b.appel("GET", "/v1/sessions", undefined, porteur(jeton))).status).toBe(200);
  });

  it("une étape d'effacement qui lève laisse le compte en attente ; le cron le reprend", async () => {
    const b = banc();
    const jeton = await connecter(b, "a@exemple.fr");
    const defi = await demander(b, jeton, "a@exemple.fr");
    let panne = true;
    ETAPES_EFFACEMENT.push(async () => {
      if (panne) throw new Error("R2 injoignable");
    });
    try {
      expect((await b.appel("DELETE", "/v1/account", defi, porteur(jeton))).status).toBe(202);
      expect(b.journal).toContain(JSON.stringify({ evt: "effacement_reporte" }));
      expect(await env.DB.prepare("SELECT state FROM accounts").first<string>("state")).toBe("suppression_demandee");
      expect((await b.appel("GET", "/v1/sessions", undefined, porteur(jeton))).status).toBe(401);
      panne = false;
      avancer(b, 17 * 3600);
      await b.cron();
      expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM accounts").first<number>("n")).toBe(0);
    } finally {
      ETAPES_EFFACEMENT.pop();
    }
  });

  it("l'adresse peut recréer un compte : neuf, sans rien de l'ancien", async () => {
    const b = banc();
    const jeton = await connecter(b, "a@exemple.fr");
    const ancien = await env.DB.prepare("SELECT account_id FROM accounts").first<string>("account_id");
    const defi = await demander(b, jeton, "a@exemple.fr");
    await b.appel("DELETE", "/v1/account", defi, porteur(jeton));
    avancer(b, 61);
    await connecter(b, "a@exemple.fr");
    const neuf = await env.DB.prepare("SELECT account_id FROM accounts").first<string>("account_id");
    expect(neuf).not.toBe(ancien);
  });

  it("effacerCompte ne touche pas un compte actif", async () => {
    const b = banc();
    await connecter(b, "a@exemple.fr");
    const id = (await env.DB.prepare("SELECT account_id FROM accounts").first<string>("account_id"))!;
    expect(await effacerCompte(env.DB, POIVRE_TEST, id, b.horloge.maintenant.toISOString())).toBe(false);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM accounts").first<number>("n")).toBe(1);
  });
});

describe("sync/touch", () => {
  it("remet last_sync_at à l'heure de l'appel", async () => {
    const b = banc();
    const jeton = await connecter(b, "a@exemple.fr");
    expect(await env.DB.prepare("SELECT last_sync_at FROM accounts").first<string | null>("last_sync_at")).toBeNull();
    avancer(b, 3600);
    const r = await b.appel("POST", "/v1/sync/touch", {}, porteur(jeton));
    expect(await r.json()).toEqual({ last_sync_at: "2026-12-22T11:00:00.000Z" });
    expect(await env.DB.prepare("SELECT last_sync_at FROM accounts").first<string>("last_sync_at")).toBe("2026-12-22T11:00:00.000Z");
  });
});
