// Y13, Y18, Y20, Y21, Y22, Y50 : ce que le Worker accepte, ce qu'il montre,
// sa configuration et son journal.

import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { lireAppareil, normaliserEmail } from "../src/entrees";
import { APPAREIL, avancer, banc, connecter, fauxEmail, porteur, viderBase } from "./aide";
import gitignore from "../.gitignore?raw";
import wranglerToml from "../wrangler.toml?raw";

beforeEach(viderBase);

const ROUTES: [string, string][] = [
  ["POST", "/v1/auth/start"],
  ["POST", "/v1/auth/verify"],
  ["GET", "/v1/sessions"],
  ["DELETE", "/v1/session"],
  ["DELETE", "/v1/sessions"],
  ["POST", "/v1/account/delete/start"],
  ["DELETE", "/v1/account"],
  ["POST", "/v1/sync/touch"],
  ["POST", "/v1/photos/begin"],
  ["POST", "/v1/photos/commit"],
  ["POST", "/v1/photos/urls"],
  ["GET", "/v1/quota"],
  ["GET", "/v1/albums"],
  ["GET", "/v1/albums/6f1c2b3a-1d2e-4f5a-8b6c-7d8e9f0a1b2c"],
  ["PUT", "/v1/albums/6f1c2b3a-1d2e-4f5a-8b6c-7d8e9f0a1b2c"],
  ["DELETE", "/v1/albums/6f1c2b3a-1d2e-4f5a-8b6c-7d8e9f0a1b2c"],
  ["GET", "/v1/albums/6f1c2b3a-1d2e-4f5a-8b6c-7d8e9f0a1b2c/versions"],
  ["POST", "/v1/albums/6f1c2b3a-1d2e-4f5a-8b6c-7d8e9f0a1b2c/ecarter"],
  ["GET", `/garder/${"A".repeat(43)}`],
  ["POST", `/garder/${"A".repeat(43)}`],
  ["GET", `/keep/${"A".repeat(43)}`],
  ["POST", `/keep/${"A".repeat(43)}`],
];

describe("Y13 : l'e-mail normalisé", () => {
  it("NFC, minuscules, bords retirés", () => {
    expect(normaliserEmail("  Camille@Exemple.FR ")).toBe("camille@exemple.fr");
    // « é » décomposé (e + accent combinant) devient la forme composée.
    expect(normaliserEmail("ame\u0301lie@exemple.fr")).toBe("am\u00e9lie@exemple.fr");
    expect(normaliserEmail("a@b.co")).toBe("a@b.co");
  });

  it("refuse bidi, contrôle, largeur nulle, espaces, formes cassées, plus de 254 octets", () => {
    const refus = [
      "a\u202e@exemple.fr",
      "a\u200b@exemple.fr",
      "a\u2066b@exemple.fr",
      "a\u0000@exemple.fr",
      "\ud800x@exemple.fr",
      "a\udc00@exemple.fr",
      "a\n@exemple.fr",
      "a b@exemple.fr",
      "a@exemple",
      "@exemple.fr",
      "a@@exemple.fr",
      "a@b@exemple.fr",
      "a@-exemple.fr",
      "a@exemple.f",
      "a@exemple..fr",
      ".a@exemple.fr",
      "a..b@exemple.fr",
      "<a>@exemple.fr",
      `${"a".repeat(65)}@exemple.fr`,
      `a@${"b".repeat(60)}.${"c".repeat(60)}.${"d".repeat(60)}.${"e".repeat(60)}.${"f".repeat(60)}.fr`,
      "",
      42,
      null,
      ["a@exemple.fr"],
      { email: "a@exemple.fr" },
    ];
    for (const v of refus) expect(normaliserEmail(v), JSON.stringify(v)).toBeNull();
  });

  it("le nom d'appareil : 1 à 64 caractères, sans contrôle ni bidi", () => {
    expect(lireAppareil("  iPhone de Camille ")).toBe("iPhone de Camille");
    expect(lireAppareil("😀".repeat(64))).toBe("😀".repeat(64));
    for (const v of ["", "   ", "x".repeat(65), "a\u202eb", "a\nb", 12, null]) expect(lireAppareil(v)).toBeNull();
  });
});

describe("Y13 : les corps hostiles", () => {
  it("4 Ko au plus, annoncés ou non", async () => {
    const b = banc();
    const gros = JSON.stringify({ email: "a@exemple.fr", lang: "x".repeat(5000) });
    expect((await b.appel("POST", "/v1/auth/start", gros)).status).toBe(413);
    const flux = new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode(gros));
        c.close();
      },
    });
    const { traiter } = await import("../src/routes");
    const r2 = await traiter(
      new Request("https://sync.test/v1/auth/start", { method: "POST", body: flux, headers: { "content-type": "application/json" } }),
      b.env,
      { maintenant: () => new Date(), journal: () => {}, attendre: () => {} },
    );
    expect(r2.status).toBe(413);
    // La branche de l'en-tête : un content-length annoncé trop grand, corps court.
    const r3 = await traiter(
      new Request("https://sync.test/v1/auth/start", {
        method: "POST",
        body: '{"email":"a@exemple.fr"}',
        headers: { "content-type": "application/json", "content-length": "4097" },
      }),
      b.env,
      { maintenant: () => new Date(), journal: () => {}, attendre: () => {} },
    );
    expect(r3.status).toBe(413);
  });

  it("JSON exigé, objet exigé, schéma fermé, types stricts", async () => {
    const b = banc();
    const cas: [string | undefined, Record<string, string>, number][] = [
      ['{"email":"a@exemple.fr"}', { "content-type": "text/plain" }, 415],
      ['{"email":"a@exemple.fr"}', { "content-type": "application/x-www-form-urlencoded" }, 415],
      ["email=a@exemple.fr", {}, 400],
      ["[]", {}, 400],
      ['"a@exemple.fr"', {}, 400],
      ["null", {}, 400],
      ['{"email":"a@exemple.fr",}', {}, 400],
      ['{"email":"a@exemple.fr","account_id":"x"}', {}, 400],
      ['{"email":"a@exemple.fr","__proto__":{"admin":true}}', {}, 400],
      ['{"email":"a@exemple.fr","constructor":{}}', {}, 400],
      ['{"email":["a@exemple.fr"]}', {}, 400],
      ['{"email":{"$ne":null}}', {}, 400],
      ['{"email":"a@exemple.fr","lang":"de"}', {}, 400],
      ['{"email":"a\\u202e@exemple.fr"}', {}, 400],
      ["{}", {}, 400],
      ['\ufeff{"email":"a@exemple.fr"}', {}, 400],
      ['\u00a0{"email":"a@exemple.fr"}', {}, 400],
      ['{"email":"a@exemple.fr"}\u2003', {}, 400],
      ['{"email":"\\ud800x@exemple.fr"}', {}, 400],
    ];
    for (const [corps, h, attendu] of cas) {
      const r = await b.appel("POST", "/v1/auth/start", corps, { "content-type": "application/json", ...h });
      expect(r.status, corps).toBe(attendu);
    }
    // Des octets qui ne sont pas de l'UTF-8.
    const { traiter } = await import("../src/routes");
    const r = await traiter(
      new Request("https://sync.test/v1/auth/start", {
        method: "POST",
        body: new Uint8Array([0x7b, 0x22, 0xff, 0xfe, 0x22, 0x7d]),
        headers: { "content-type": "application/json" },
      }),
      b.env,
      { maintenant: () => new Date(), journal: () => {}, attendre: () => {} },
    );
    expect(r.status).toBe(400);
    // Rien de tout cela n'a ouvert de défi.
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM challenges").first<number>("n")).toBe(0);
  });

  it("verify : champs manquants, plateforme inconnue, nom d'appareil piégé", async () => {
    const b = banc();
    const base = { challenge_id: "A".repeat(22), code: "123456", ...APPAREIL };
    for (const corps of [
      { ...base, platform: "linux" },
      { ...base, device_name: "a\u202eb" },
      { ...base, device_name: "" },
      { ...base, extra: 1 },
      { ...base, code: 123456 },
      (({ platform: _, ...x }) => x)(base),
    ]) {
      const r = await b.appel("POST", "/v1/auth/verify", corps);
      expect(r.status, JSON.stringify(corps)).toBe(400);
    }
  });
});

describe("Y18 : surface", () => {
  it("aucun en-tête CORS, nosniff partout, OPTIONS est une route inconnue", async () => {
    const b = banc();
    const jeton = await connecter(b, "a@exemple.fr");
    const reponses = [
      await b.appel("POST", "/v1/auth/start", { email: "b@exemple.fr" }, { origin: "https://evil.example" }),
      await b.appel("GET", "/v1/sessions", undefined, { ...porteur(jeton), origin: "https://evil.example" }),
      await b.appel("OPTIONS", "/v1/auth/start", undefined, { origin: "https://evil.example", "access-control-request-method": "POST" }),
      await b.appel("GET", "/v1/inconnue"),
      await b.appel("GET", "/v1/sessions"),
    ];
    for (const r of reponses) {
      for (const [k] of r.headers) expect(k).not.toMatch(/^access-control-/);
      expect(r.headers.get("x-content-type-options")).toBe("nosniff");
      expect(r.headers.get("cache-control")).toBe("no-store");
    }
    expect(reponses[2]!.status).toBe(404);
  });

  it("route inconnue et mauvaise méthode : la même réponse, à l'octet", async () => {
    const b = banc();
    const a = await b.appel("GET", "/v1/auth/start");
    const c = await b.appel("GET", "/");
    const d = await b.appel("POST", "/v1/sessions", {});
    for (const r of [a, c, d]) {
      expect(r.status).toBe(404);
      expect(await r.text()).toBe('{"error":"not_found"}');
    }
  });

  it("wrangler.toml : ni workers.dev ni URL d'aperçu au réel ni à la racine, observabilité coupée partout", () => {
    const sections = sectionsToml(wranglerToml);
    expect(sections[""]!.workers_dev).toBe("false");
    expect(sections[""]!.preview_urls).toBe("false");
    expect(sections["env.reel"]!.workers_dev).toBe("false");
    expect(sections["env.reel"]!.preview_urls).toBe("false");
    expect(sections["env.sandbox"]!.preview_urls).toBe("false");
    for (const s of ["observability", "env.sandbox.observability", "env.reel.observability"]) expect(sections[s]!.enabled).toBe("false");
    expect(wranglerToml).not.toMatch(/head_sampling_rate|\[\[?(env\.\w+\.)?tail_consumers/);
  });
});

describe("Y20 : MODE absent ou configuration bancale, 503 partout", () => {
  it("chaque route, et le cron ne fait rien", async () => {
    for (const surcharge of [
      { MODE: undefined },
      { MODE: "prod" },
      { EMAIL: undefined },
      { EXPEDITEUR: "no-reply@ailleurs.example" },
      { CONDITIONS_VERSION: undefined },
      { ALERTE_DESTINATAIRE: "x" },
      { PHOTOS: undefined },
      { R2_ACCESS_KEY_ID: undefined },
      { R2_SECRET_ACCESS_KEY: "court" },
      { R2_ACCOUNT_ID: "pas-un-compte" },
      // Le sandbox qui signerait vers le bucket du réel.
      { R2_BUCKET: "booklibre-sync-reel" },
      { PURGE_ENABLED: undefined },
      { PURGE_ENABLED: "1" },
      { EMAILS_PAR_JOUR: undefined },
      { EMAILS_PAR_JOUR: "0" },
      { RAPPELS_PAR_JOUR: "beaucoup" },
      // À lui seul, plus que le quota du compte Cloudflare n'en laisse.
      { EMAILS_PAR_JOUR: "150", RAPPELS_PAR_JOUR: "40" },
      { ADRESSE_PUBLIQUE: undefined },
      { ADRESSE_PUBLIQUE: "https://ailleurs.example" },
    ]) {
      const b = banc(surcharge);
      for (const [m, p] of ROUTES) {
        const r = await b.appel(m, p, m === "GET" ? undefined : {});
        expect(r.status, `${JSON.stringify(surcharge)} ${m} ${p}`).toBe(503);
        expect(await r.text()).toBe('{"error":"unavailable"}');
      }
      await b.cron();
      expect(b.journal.at(-1)).toBe(JSON.stringify({ cron: "0 3 * * *", etat: "indisponible" }));
      await b.quart();
      expect(b.journal.at(-1)).toBe(JSON.stringify({ cron: "*/15 * * * *", etat: "indisponible" }));
    }
  });

  it("le niveau racine ne porte aucune variable ; sandbox et réel ne partagent ni base ni binding", () => {
    const s = sectionsToml(wranglerToml);
    expect(Object.keys(s).filter((k) => k === "vars")).toEqual([]);
    expect(wranglerToml).not.toMatch(/^\[\[d1_databases\]\]|^\[\[send_email\]\]|^\[vars\]/m);
    const bases = [...wranglerToml.matchAll(/database_name = "([^"]+)"\s*\ndatabase_id = "([^"]+)"/g)];
    expect(bases).toHaveLength(2);
    expect(bases[0]![1]).not.toBe(bases[1]![1]);
    expect(bases[0]![2]).not.toBe(bases[1]![2]);
    expect(s["env.sandbox.vars"]!.MODE).toBe('"sandbox"');
    expect(s["env.reel.vars"]!.MODE).toBe('"reel"');
    // Aucun secret dans les variables : le poivre et le jeton R2 ne vivent que dans `wrangler secret put`.
    expect(wranglerToml).not.toMatch(/CODE_PEPPER\s*=|R2_ACCESS_KEY_ID\s*=|R2_SECRET_ACCESS_KEY\s*=/);
    // Y25 : un bucket par environnement, juridiction eu, chacun nommé comme son R2_BUCKET.
    const buckets = [...wranglerToml.matchAll(/\[\[env\.(\w+)\.r2_buckets\]\]\nbinding = "(\w+)"\nbucket_name = "([^"]+)"\njurisdiction = "(\w+)"/g)];
    expect(buckets.map((x) => [x[1], x[2], x[3], x[4]])).toEqual([
      ["sandbox", "PHOTOS", "booklibre-sync-sandbox", "eu"],
      ["reel", "PHOTOS", "booklibre-sync-reel", "eu"],
    ]);
    expect(s["env.sandbox.vars"]!.R2_BUCKET).toBe('"booklibre-sync-sandbox"');
    expect(s["env.reel.vars"]!.R2_BUCKET).toBe('"booklibre-sync-reel"');
    expect(wranglerToml).not.toMatch(/^\[\[r2_buckets\]\]/m);
  });
});

describe("Y46 : la purge et le quota d'envoi dans wrangler.toml", () => {
  it("PURGE_ENABLED faux aux deux environnements ; moins de 200 e-mails par jour à eux deux", () => {
    const s = sectionsToml(wranglerToml);
    let total = 0;
    for (const e of ["env.sandbox.vars", "env.reel.vars"]) {
      expect(s[e]!.PURGE_ENABLED).toBe('"false"');
      total += Number(JSON.parse(s[e]!.EMAILS_PAR_JOUR!)) + Number(JSON.parse(s[e]!.RAPPELS_PAR_JOUR!));
    }
    expect(total).toBeLessThanOrEqual(170);
  });
});

describe("Y21 et Y22", () => {
  it(".dev.vars et .env sont ignorés par git", () => {
    const lignes = gitignore.split("\n");
    for (const l of [".dev.vars", ".dev.vars.*", ".env", ".env.*"]) expect(lignes).toContain(l);
  });

  it("un binding send_email par environnement, nommé EMAIL, au seul expéditeur no-reply@booklibre.app", () => {
    const blocs = [...wranglerToml.matchAll(/\[\[env\.(\w+)\.send_email\]\]\nname = "(\w+)"\nallowed_sender_addresses = (\[[^\]]*\])/g)];
    expect(blocs.map((b) => [b[1], b[2], b[3]])).toEqual([
      ["sandbox", "EMAIL", '["no-reply@booklibre.app"]'],
      ["reel", "EMAIL", '["no-reply@booklibre.app"]'],
    ]);
  });

  it("un envoi qui échoue ne change pas la réponse ; le journal ne garde que le code d'erreur", async () => {
    const b = banc({}, fauxEmail(true));
    const r = await b.appel("POST", "/v1/auth/start", { email: "a@exemple.fr" });
    expect(r.status).toBe(202);
    expect(b.journal).toContain(JSON.stringify({ evt: "email_echoue", genre: "code_connexion", code: "E_DAILY_LIMIT_EXCEEDED" }));
  });
});

describe("Y50 en avance : le journal ne porte ni e-mail, ni IP, ni jeton, ni code", () => {
  it("un parcours complet et des erreurs provoquées", async () => {
    const b = banc();
    const ip = "203.0.113.7";
    const jeton = await connecter(b, "camille.secret@exemple.fr");
    avancer(b, 61);
    const iphone = await connecter(b, "camille.secret@exemple.fr", { ...APPAREIL, device_name: "Appareil Intime" });
    await b.appel("GET", "/v1/sessions", undefined, porteur(jeton));
    await b.appel("POST", "/v1/sync/touch", {}, porteur(jeton));
    await b.appel("DELETE", "/v1/session", undefined, porteur(iphone));
    await b.appel("POST", "/v1/auth/verify", { challenge_id: "A".repeat(22), code: "123456", ...APPAREIL });
    await b.appel("POST", "/v1/auth/start", "pas du json");
    await b.appel("GET", `/v1/sessions?t=${jeton}`);
    await b.appel("GET", "/v1/sessions", undefined, { authorization: `Bearer ${jeton}x` });
    avancer(b, 61);
    const r = await b.appel("POST", "/v1/account/delete/start", {}, porteur(jeton));
    const { challenge_id } = (await r.json()) as { challenge_id: string };
    const code = b.dernierCode("camille.secret@exemple.fr");
    await b.appel("DELETE", "/v1/account", { challenge_id, code }, porteur(jeton));
    await b.cron();
    const tout = b.journal.join("\n");
    const codes = b.email.envoyes.map((m) => m.text.match(/\b\d{6}\b/)?.[0]).filter(Boolean) as string[];
    for (const interdit of ["camille", "secret@", "exemple.fr", ip, "203.0.113", jeton, jeton.slice(5), iphone.slice(5), "Appareil Intime", challenge_id, ...codes]) {
      expect(tout, interdit).not.toContain(interdit);
    }
    for (const l of b.journal) expect(() => JSON.parse(l)).not.toThrow();
  });
});

/** Un lecteur TOML minimal, juste assez pour wrangler.toml : sections et
 *  paires `clé = valeur` brutes. */
function sectionsToml(t: string): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = { "": {} };
  let courante = "";
  for (const brute of t.split("\n")) {
    const l = brute.trim();
    if (l === "" || l.startsWith("#")) continue;
    const s = l.match(/^\[\[?([^\]]+)\]\]?$/);
    if (s) {
      courante = s[1]!;
      out[courante] ??= {};
      continue;
    }
    const kv = l.match(/^([A-Za-z0-9_]+)\s*=\s*(.*)$/);
    if (kv) out[courante]![kv[1]!] = kv[2]!;
  }
  return out;
}
