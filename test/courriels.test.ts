// Les e-mails en HTML : la forme (multipart, aucune ressource, aucun lien
// dans les codes), l'échappement des valeurs variables, les rappels du
// cycle à six mois, et le rendu hors du chemin de la réponse (Y7).

import { describe, expect, it } from "vitest";
import { envoyer, rediger, type Courriel } from "../src/courriels";
import type { Langue } from "../src/entrees";
import { banc, connecter, fauxEmail } from "./aide";

const LIEN = "https://booklibre.app/garder?t=AbC-123_xyz";
const ALBUMS = [
  { titre: "Japon, juin 2019", photos: 300, octets: 1.1e9 },
  { titre: "Kyoto, les jardins", photos: 1142, octets: 7.2e8 },
];

const TOUS: Courriel[] = [
  { genre: "code_connexion", code: "042917" },
  { genre: "code_suppression", code: "042917" },
  { genre: "nouvel_appareil", appareil: "iPhone de Camille", plateforme: "ios", quand: "2026-12-22T10:01:00.000Z" },
  { genre: "rappel_j30", depuis: "2027-06-22T08:00:00.000Z", echeance: "2027-12-22T00:00:00.000Z", dernierRappel: "2027-12-15T00:00:00.000Z", lien: LIEN, albums: ALBUMS },
  { genre: "rappel_j7", echeance: "2027-12-22T00:00:00.000Z", lien: LIEN, albums: ALBUMS },
  { genre: "copie_effacee", compteSupprimeLe: "2028-01-21T00:00:00.000Z" },
  { genre: "suspension", motif: "Contenu signalé & <vérifié>", depuis: "2027-01-10T00:00:00.000Z" },
];
const LANGUES: Langue[] = ["fr", "en"];
const BIDI = /[‎‏‪-‮⁦-⁩]/;

describe("la forme du HTML", () => {
  for (const c of TOUS) {
    for (const l of LANGUES) {
      it(`${c.genre} (${l}) : page d'e-mail autonome`, () => {
        const { subject, text, html } = rediger(c, l);
        expect(subject.length).toBeGreaterThan(10);
        expect(text.length).toBeGreaterThan(40);
        expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
        expect(html).toContain(`<html lang="${l}" dir="ltr">`);
        expect(html).toContain('<meta name="color-scheme" content="light dark">');
        expect(html).toContain("prefers-color-scheme: dark");
        expect(html).toContain("max-width:560px");
        // Rien à charger, rien à exécuter : ni image, ni script, ni feuille
        // externe, ni police web, ni donnée en base64.
        expect(html).not.toMatch(/<img|<script|<link|<iframe|<object|<form|@import|@font-face|url\(|base64|src=/i);
        expect(html).not.toMatch(/<[^>]*\son[a-z]+=/i);
        // Le pied : qui écrit, l'adresse de contact, pourquoi ce message.
        expect(html).toContain("hello@booklibre.app");
        expect(html).toMatch(l === "fr" ? /Vous recevez ce message/ : /You get this message/);
        // Les seuls liens : le bouton des rappels.
        const liens = html.match(/<a\s/g) ?? [];
        expect(liens).toHaveLength(c.genre === "rappel_j30" || c.genre === "rappel_j7" ? 1 : 0);
      });
    }
  }

  it("le code : en grand, en texte, d'un seul tenant, avec sa durée ; aucun lien (Q13)", () => {
    for (const genre of ["code_connexion", "code_suppression"] as const) {
      for (const l of LANGUES) {
        const { text, html } = rediger({ genre, code: "042917" }, l);
        expect(html).toMatch(/font-size:36px[^>]*>042917<\/span>/);
        expect(html).toContain("10 minutes");
        expect(html).toContain(l === "fr" ? "Si vous n’avez rien demandé, ignorez ce message" : "If you did not ask for it, ignore this message");
        expect(html).not.toMatch(/https?:|www\.|href=|mailto:/);
        expect(text).not.toMatch(/https?:|www\./);
      }
    }
  });

  it("la suspension se conteste à security@, en texte comme en HTML (Y47)", () => {
    for (const l of LANGUES) {
      const { text, html } = rediger({ genre: "suspension", motif: "motif", depuis: "2027-01-10T00:00:00.000Z" }, l);
      expect(text).toContain("security@booklibre.app");
      expect(text).not.toContain("hello@");
      expect(html).toContain("security@booklibre.app");
      // `hello@` reste le contact du pied, une seule fois.
      expect(html.split("hello@")).toHaveLength(2);
    }
  });

  it("le texte brut des e-mails de compte ne bouge pas", () => {
    const { text } = rediger({ genre: "code_connexion", code: "042917" }, "fr");
    expect(text).toBe(
      "Votre code pour vous connecter à la synchronisation Booklibre :\n\n    042917\n\n" +
        "Il sert une fois, pendant 10 minutes. Tapez-le dans l'app ; ne le donnez à personne.\n\n" +
        "Si vous n'avez rien demandé, ignorez ce message : personne ne peut se connecter sans ce code.\n\nBooklibre\n",
    );
  });
});

describe("l'échappement des valeurs variables", () => {
  const PIEGES = [
    "<script>alert(1)</script>",
    '"><img src=x onerror=alert(1)>',
    "Mac‮gnp.exe",
    "⁦iPhone⁩ de‏ Camille",
    "A & B's 'Mac'",
  ];

  for (const appareil of PIEGES) {
    it(`nom d'appareil ${JSON.stringify(appareil)}`, () => {
      for (const l of LANGUES) {
        const { text, html } = rediger({ genre: "nouvel_appareil", appareil, plateforme: "macos", quand: "2026-12-22T10:01:00.000Z" }, l);
        expect(html).not.toMatch(/<script|<img|<\/script/i);
        expect(html).not.toMatch(/<[^>]*\son[a-z]+=/i);
        expect(html).not.toMatch(BIDI);
        expect(text).not.toMatch(BIDI);
        // Le nom est bien là, échappé et isolé.
        expect(html).toMatch(/<strong><bdi>[^<]*<\/bdi><\/strong>/);
      }
    });
  }

  it("les entités attendues", () => {
    const { html } = rediger({ genre: "nouvel_appareil", appareil: '"><img src=x onerror=alert(1)>', plateforme: "<b>", quand: "2026-12-22T10:01:00.000Z" }, "fr");
    expect(html).toContain("<bdi>&quot;&gt;&lt;img src=x onerror=alert(1)&gt;</bdi>");
    expect(html).toContain("&lt;b&gt;");
    const bidi = rediger({ genre: "nouvel_appareil", appareil: "Mac‮gnp.exe", plateforme: "macos", quand: "2026-12-22T10:01:00.000Z" }, "en");
    expect(bidi.html).toContain("<bdi>Mac�gnp.exe</bdi>");
    expect(bidi.text).toContain("Mac�gnp.exe (Mac)");
  });

  it("un titre d'album piégé, dans les rappels", () => {
    const { text, html } = rediger(
      { genre: "rappel_j7", echeance: "2027-12-22T00:00:00.000Z", lien: LIEN, albums: [{ titre: '<script>x</script>"‮', photos: 1, octets: 5e6 }] },
      "fr",
    );
    expect(html).toContain("&lt;script&gt;x&lt;/script&gt;&quot;�");
    expect(html).not.toMatch(/<script/);
    expect(text).not.toMatch(BIDI);
    expect(html).toContain("1 photo, 5 Mo");
  });
});

describe("les rappels", () => {
  it("J-30 : dates en clair, un seul bouton vers la page de confirmation", () => {
    const { subject, text, html } = rediger(TOUS[3]!, "fr");
    expect(subject).toBe("Vos albums quitteront nos serveurs le 22 décembre");
    expect(html).toContain(`href="${LIEN}"`);
    expect(html).toContain(">Garder ma copie</a>");
    expect(html).toContain("<strong>22\u00a0décembre\u00a02027</strong>");
    expect(html).toContain("depuis le 22\u00a0juin\u00a02027");
    expect(html).toContain("Un dernier rappel partira le 15 décembre.");
    expect(html).toContain("1 142 photos, 0,7 Go");
    expect(text).toContain(`    ${LIEN}\n`);
  });

  it("J-7 en anglais", () => {
    const { subject, html } = rediger(TOUS[4]!, "en");
    expect(subject).toBe("Last reminder: your albums leave our servers in 7 days");
    expect(html).toContain(">Keep my copy</a>");
    expect(html).toContain("<strong>In 7 days, on 22\u00a0December\u00a02027</strong>");
    expect(html).toContain("1,142 photos, 0.7 GB");
  });

  it("sans liste d'albums, la phrase se termine", () => {
    const { text, html } = rediger({ genre: "rappel_j7", echeance: "2027-12-22T00:00:00.000Z", lien: LIEN }, "fr");
    expect(text).toContain("s'effacera de nos serveurs.\n\n");
    expect(html).toContain("s’effacera de nos serveurs.</p>");
  });

  it("un lien douteux ne part pas : le rendu échoue, l'envoi le journalise", async () => {
    for (const lien of ['https://booklibre.app/" onclick="x', "javascript:alert(1)", "http://booklibre.app/garder", "https://booklibre.app/a b"]) {
      expect(() => rediger({ genre: "rappel_j7", echeance: "2027-12-22T00:00:00.000Z", lien }, "fr")).toThrow("lien de rappel invalide");
    }
    const email = fauxEmail();
    const journal: string[] = [];
    await envoyer(
      { binding: email, de: "hello@booklibre.app", mode: "sandbox", journal: (l) => void journal.push(l) },
      "a@exemple.fr",
      { genre: "rappel_j7", echeance: "2027-12-22T00:00:00.000Z", lien: "javascript:x" },
      "fr",
    );
    expect(email.envoyes).toHaveLength(0);
    expect(journal).toEqual([JSON.stringify({ evt: "email_echoue", genre: "rappel_j7", code: "exception" })]);
  });
});

describe("l'envoi", () => {
  it("multipart : texte et HTML, le sujet du sandbox garde son préfixe", async () => {
    const b = banc();
    await connecter(b, "a@exemple.fr");
    const m = b.email.envoyes[0]!;
    expect(Object.keys(m).sort()).toEqual(["from", "html", "subject", "text", "to"]);
    expect(m.subject).toMatch(/^\[sandbox\] Votre code de connexion Booklibre : \d{6}$/);
    const code = m.text.match(/\b(\d{6})\b/)![1]!;
    expect(m.html).toContain(`>${code}</span>`);
  });

  it("Y7 : le rendu n'a pas lieu pendant l'appel, seulement dans le travail laissé à waitUntil", async () => {
    let lu = false;
    const c = {
      genre: "code_connexion" as const,
      get code() {
        lu = true;
        return "042917";
      },
    };
    const email = fauxEmail();
    const p = envoyer({ binding: email, de: "no-reply@booklibre.app", mode: "reel", journal: () => {} }, "a@exemple.fr", c, "fr");
    await Promise.resolve();
    expect(lu).toBe(false);
    await p;
    expect(lu).toBe(true);
    expect(email.envoyes).toHaveLength(1);
  });
});
