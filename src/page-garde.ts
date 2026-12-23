// La page « Garder ma copie » (Y64), servie par le Worker : aucun script,
// aucune ressource, aucune donnée du compte. Le GET lit, le POST agit.

import { garder, lireGarde, type EtatGarde } from "./cycle";
import type { Ctx } from "./contexte";
import { dateHtml } from "./courriels/gabarit";
import type { Langue } from "./entrees";
import { base64url } from "./ident";

const STYLE = `
:root{color-scheme:light dark}
*{box-sizing:border-box}
body{margin:0;background:#fff;color:#37352f;font:17px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif}
main{max-width:32rem;margin:0 auto;padding:3rem 1.25rem}
.marque{display:flex;align-items:center;gap:3px;margin:0 0 2.5rem;font-size:15px;font-weight:700}
.marque i{width:10px;height:10px;background:#37352f}
.marque i+i{background:#b04a1f;margin-right:5px}
h1{margin:0 0 1rem;font-size:26px;line-height:1.25;letter-spacing:-.01em}
p{margin:0 0 1.25rem}
button{min-height:44px;padding:.65rem 1.25rem;border:0;border-radius:6px;background:#191918;color:#fff;font:600 17px/1.25 inherit;font-family:inherit;cursor:pointer}
button:focus-visible{outline:3px solid #b04a1f;outline-offset:3px}
.note{color:#6b6a65;font-size:15px}
@media (prefers-color-scheme:dark){body{background:#191918;color:#e6e5e1}.marque i{background:#e6e5e1}button{background:#e6e5e1;color:#191918}.note{color:#9b9a95}}
`;

const TEXTES = {
  fr: {
    garder: {
      titre: "Garder la copie de vos albums ?",
      corps: `<p>La copie gardée sur nos serveurs y restera 6&nbsp;mois de plus.</p><form method="post"><button type="submit">Garder ma copie</button></form>`,
      note: "Si vous n’en voulez plus, fermez cette page. Vos appareils gardent leurs albums.",
    },
    gardee: (d: string) => ({ titre: "Votre copie est gardée", corps: `<p>Elle reste sur nos serveurs jusqu’au <strong>${d}</strong>.</p>`, note: "Chaque synchronisation repousse cette date de 6&nbsp;mois. Vous pouvez fermer cette page." }),
    perime: {
      titre: "Ce lien ne sert plus",
      corps: "<p>Pour garder une copie de vos albums sur nos serveurs, ouvrez Booklibre et synchronisez un appareil.</p>",
      note: "Vos appareils gardent leurs albums. Une question&nbsp;: hello@booklibre.app",
    },
  },
  en: {
    garder: {
      titre: "Keep the copy of your albums?",
      corps: `<p>The copy on our servers will stay there 6&nbsp;more months.</p><form method="post"><button type="submit">Keep my copy</button></form>`,
      note: "If you no longer want it, close this page. Your devices keep their albums.",
    },
    gardee: (d: string) => ({ titre: "Your copy is kept", corps: `<p>It stays on our servers until <strong>${d}</strong>.</p>`, note: "Each sync moves this date 6&nbsp;months later. You can close this page." }),
    perime: {
      titre: "This link no longer works",
      corps: "<p>To keep a copy of your albums on our servers, open Booklibre and sync a device.</p>",
      note: "Your devices keep their albums. Questions: hello@booklibre.app",
    },
  },
} as const;

async function rendre(e: EtatGarde, langue: Langue): Promise<Response> {
  const t = TEXTES[langue];
  const { titre, corps, note } = e.etat === "a_garder" ? t.garder : e.etat === "gardee" ? t.gardee(dateHtml(e.jusqu, langue)) : t.perime;
  const html =
    `<!DOCTYPE html><html lang="${langue}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<meta name="robots" content="noindex"><title>${titre} · Booklibre</title><style>${STYLE}</style></head>` +
    `<body><main><div class="marque"><i></i><i></i>Booklibre</div><h1>${titre}</h1>${corps}<p class="note">${note}</p></main></body></html>`;
  const empreinte = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(STYLE)));
  // CSP veut du base64 ordinaire, avec son remplissage.
  const b64 = `${base64url(empreinte).replace(/-/g, "+").replace(/_/g, "/")}=`;
  return new Response(html, {
    status: e.etat === "perime" ? 404 : 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": `default-src 'none'; style-src 'sha256-${b64}'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      "x-robots-tag": "noindex",
    },
  });
}

export const montrerGarde = async (c: Ctx, jeton: string, langue: Langue) => rendre(await lireGarde(c, jeton), langue);
export const confirmerGarde = async (c: Ctx, jeton: string, langue: Langue) => rendre(await garder(c, jeton), langue);
