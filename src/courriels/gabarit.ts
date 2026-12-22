// La coquille HTML des e-mails, dans la DA « La page calme » (DESIGN.md de
// l'app) : page blanche, encre chaude, un filet, la marque en deux carrés.
//
// HTML d'e-mail classique : tables de présentation, styles en ligne, 560 px,
// aucune image (la marque est dessinée en cellules : rien à charger, donc
// aucune requête qui dirait qu'un e-mail a été ouvert), aucun script, aucune
// police à télécharger. Le mode sombre passe par `color-scheme` et une feuille
// `prefers-color-scheme` ; un client qui l'ignore garde la version claire.
//
// Toute valeur variable passe par `echapper` avant d'entrer ici.

import type { Langue } from "../entrees";

/** Contrôles, formats (dont bidi et largeur nulle), demi-paires de
 *  substitution, séparateurs de ligne et de paragraphe. */
const INVISIBLES = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu;

/** Une valeur d'une ligne, sans caractère invisible : chacun devient U+FFFD,
 *  visible, pour qu'un nom d'appareil ne retourne jamais le texte qui suit. */
export function nettoyer(v: string): string {
  return v.replace(INVISIBLES, "�");
}

const ENTITES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

/** Une valeur variable, prête pour le texte ou un attribut HTML. */
export function echapper(v: string): string {
  return nettoyer(v).replace(/[&<>"']/g, (c) => ENTITES[c]!);
}

const MOIS: Record<Langue, readonly string[]> = {
  fr: ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"],
  en: ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
};

/** « 22 décembre 2027 », « 22 December 2027 » : depuis l'ISO, en UTC, sans
 *  données de locale. */
export function dateLongue(iso: string, langue: Langue): string {
  const [a, m, j] = [iso.slice(0, 4), Number(iso.slice(5, 7)), Number(iso.slice(8, 10))];
  return `${j} ${MOIS[langue][m - 1] ?? "?"} ${a}`;
}

/** La date longue pour le HTML : insécable, jamais coupée en fin de ligne. */
export function dateHtml(iso: string, langue: Langue): string {
  return dateLongue(iso, langue).replace(/ /g, "\u00a0");
}

/** « 22 décembre », sans l'année. */
export function dateCourte(iso: string, langue: Langue): string {
  return dateLongue(iso, langue).replace(/ \d{4}$/, "");
}

// Les couleurs : celles de DESIGN.md, contrastes tenus (encre 12:1, encre
// atténuée 5,3:1 sur blanc ; 13:1 et 6,6:1 sur le fond sombre).
export const C = {
  fond: "#ffffff",
  encre: "#37352f",
  attenue: "#6b6a65",
  filet: "#e9e9e7",
  action: "#191918",
  surAction: "#ffffff",
  terre: "#b04a1f",
  papier: "#f6f2e9",
  encrePapier: "#3a342c",
} as const;

export const POLICE = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif";

/** Le mode sombre : fond et encres de DESIGN.md (dark-*). Le papier du code
 *  ne change pas de thème, comme celui du livre. `[data-ogsc]` : Outlook.com. */
const FEUILLE = `
:root { color-scheme: light dark; supported-color-schemes: light dark; }
@media (prefers-color-scheme: dark) {
  .bl-fond { background-color: #191918 !important; }
  .bl-encre { color: #e6e5e1 !important; }
  .bl-attenue { color: #9b9a95 !important; }
  .bl-filet { border-color: #2f2f2d !important; }
  .bl-carre { background-color: #e6e5e1 !important; }
  .bl-bouton { background-color: #e6e5e1 !important; }
  .bl-bouton-texte { color: #191918 !important; }
}
[data-ogsc] .bl-encre { color: #e6e5e1 !important; }
[data-ogsc] .bl-attenue { color: #9b9a95 !important; }
[data-ogsc] .bl-carre { background-color: #e6e5e1 !important; }
[data-ogsb] .bl-bouton { background-color: #e6e5e1 !important; }
[data-ogsc] .bl-bouton-texte { color: #191918 !important; }
@media (max-width: 600px) { .bl-code { font-size: 30px !important; letter-spacing: 0.2em !important; } }
`;

export interface Page {
  langue: Langue;
  /** Le titre, déjà échappé (balise `title` et titre visible). */
  titre: string;
  /** La ligne d'aperçu de la boîte de réception, déjà échappée. */
  apercu: string;
  /** Le corps, en HTML déjà construit. */
  corps: string;
  /** Pourquoi on reçoit ce message, déjà échappé. */
  pourquoi: string;
}

/** Un paragraphe du corps. `attenue` : les notes en petit. */
export function para(html: string, attenue = false, marge = "0 0 16px"): string {
  return attenue
    ? `<p class="bl-attenue" style="margin:${marge};font-size:14px;line-height:1.5;color:${C.attenue};">${html}</p>`
    : `<p class="bl-encre" style="margin:${marge};font-size:16px;line-height:1.5;color:${C.encre};">${html}</p>`;
}

/** Le code à six chiffres, en grand, sur le papier crème : du texte, donc
 *  sélectionnable ; l'espacement est de la typographie, le copier rend les
 *  six chiffres collés. */
export function blocCode(code: string): string {
  return (
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 20px;border-collapse:collapse;">` +
    `<tr><td style="background-color:${C.papier};padding:18px 18px 18px 26px;">` +
    `<span class="bl-code" style="font-family:${POLICE};font-size:36px;line-height:1;font-weight:700;letter-spacing:0.25em;font-variant-numeric:tabular-nums;color:${C.encrePapier};-webkit-user-select:all;user-select:all;">${echapper(code)}</span>` +
    `</td></tr></table>`
  );
}

/** Un bouton : un lien en bloc, près du noir, un seul par e-mail. */
export function bouton(lien: string, libelle: string): string {
  return (
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0 12px;border-collapse:separate;">` +
    `<tr><td class="bl-bouton" style="background-color:${C.action};border-radius:6px;">` +
    `<a class="bl-bouton-texte" href="${echapper(lien)}" style="display:inline-block;padding:12px 20px;font-family:${POLICE};font-size:16px;font-weight:600;line-height:1.25;color:${C.surAction};text-decoration:none;border-radius:6px;">${libelle}</a>` +
    `</td></tr></table>`
  );
}

/** Des lignes entre deux filets (appareil, albums), comme une liste de l'app. */
export function lignes(rangs: { gauche: string; droite: string }[]): string {
  const tr = rangs
    .map(
      (r, i) =>
        `<tr><td class="bl-encre${i > 0 ? " bl-filet" : ""}" style="padding:10px 12px 10px 0;font-size:16px;line-height:1.4;color:${C.encre};overflow-wrap:anywhere;word-break:break-word;${i > 0 ? `border-top:1px solid ${C.filet};` : ""}">${r.gauche}</td>` +
        `<td class="bl-attenue${i > 0 ? " bl-filet" : ""}" align="right" style="padding:10px 0;font-size:14px;line-height:1.4;color:${C.attenue};font-variant-numeric:tabular-nums;white-space:nowrap;${i > 0 ? `border-top:1px solid ${C.filet};` : ""}">${r.droite}</td></tr>`,
    )
    .join("");
  return (
    `<table role="presentation" class="bl-filet" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 20px;border-collapse:collapse;border-top:1px solid ${C.filet};border-bottom:1px solid ${C.filet};">` +
    tr +
    `</table>`
  );
}

const PIED: Record<Langue, string> = {
  fr: "Booklibre, le logiciel libre d’albums photo. Une question&nbsp;: hello@booklibre.app",
  en: "Booklibre, the free photo-album app. Questions: hello@booklibre.app",
};

/** La page entière. */
export function page(p: Page): string {
  const marque =
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 28px;border-collapse:collapse;"><tr>` +
    `<td class="bl-carre" width="10" height="10" style="width:10px;height:10px;background-color:${C.encre};font-size:0;line-height:0;">&nbsp;</td>` +
    `<td width="3" style="width:3px;font-size:0;line-height:0;">&nbsp;</td>` +
    `<td width="10" height="10" style="width:10px;height:10px;background-color:${C.terre};font-size:0;line-height:0;">&nbsp;</td>` +
    `<td class="bl-encre" style="padding-left:8px;font-family:${POLICE};font-size:15px;line-height:1;font-weight:700;color:${C.encre};">Booklibre</td>` +
    `</tr></table>`;
  return (
    `<!DOCTYPE html>` +
    `<html lang="${p.langue}" dir="ltr"><head>` +
    `<meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<meta name="color-scheme" content="light dark">` +
    `<meta name="supported-color-schemes" content="light dark">` +
    `<meta name="format-detection" content="telephone=no, date=no, address=no">` +
    `<title>${p.titre}</title>` +
    `<style>${FEUILLE}</style>` +
    `</head>` +
    `<body class="bl-fond" style="margin:0;padding:0;background-color:${C.fond};">` +
    `<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all;font-size:1px;line-height:1px;">${p.apercu}</div>` +
    `<table role="presentation" class="bl-fond" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:${C.fond};border-collapse:collapse;">` +
    `<tr><td align="center" style="padding:32px 16px 40px;">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;border-collapse:collapse;">` +
    `<tr><td class="bl-encre" style="font-family:${POLICE};color:${C.encre};text-align:left;">` +
    marque +
    `<h1 class="bl-encre" style="margin:0 0 16px;font-family:${POLICE};font-size:22px;line-height:1.3;font-weight:700;letter-spacing:-0.01em;color:${C.encre};">${p.titre}</h1>` +
    p.corps +
    `<table role="presentation" class="bl-filet" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:32px 0 0;border-collapse:collapse;border-top:1px solid ${C.filet};">` +
    `<tr><td class="bl-attenue" style="padding-top:16px;font-family:${POLICE};font-size:13px;line-height:1.5;color:${C.attenue};">` +
    `${p.pourquoi}<br>${PIED[p.langue]}` +
    `</td></tr></table>` +
    `</td></tr></table>` +
    `</td></tr></table>` +
    `</body></html>`
  );
}
