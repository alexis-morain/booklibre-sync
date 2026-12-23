// Les réponses et la lecture stricte des corps (Y13, Y18) : JSON seulement,
// 4 Ko au plus, schéma fermé, aucun en-tête CORS.

export const CORPS_MAX = 4096;

const ENTETES = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
} as const;

export function json(statut: number, corps: unknown): Response {
  return new Response(JSON.stringify(corps), { status: statut, headers: ENTETES });
}

export function vide(): Response {
  return new Response(null, { status: 204, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } });
}

/** Route inconnue, méthode inconnue, objet d'un autre compte : la même
 *  réponse, à l'octet (Y19). */
export function introuvable(): Response {
  return json(404, { error: "not_found" });
}

/** Jeton absent, mal formé, inconnu, expiré, ou compte qui n'est plus actif :
 *  la même réponse, à l'octet. */
export function nonAuthentifie(): Response {
  return json(401, { error: "unauthenticated" });
}

/** Mauvais code, défi inconnu, expiré, épuisé ou déjà servi : la même
 *  réponse, à l'octet (Y12). */
export function codeRefuse(): Response {
  return json(400, { error: "invalid_code" });
}

export function requeteInvalide(): Response {
  return json(400, { error: "invalid_request" });
}

export function tropDeDemandes(): Response {
  return json(429, { error: "too_many_requests" });
}

export function indisponible(): Response {
  return json(503, { error: "unavailable" });
}

/** Un compte suspendu sur signalement (Y47) : l'app doit pouvoir le dire. */
export function compteSuspendu(): Response {
  return json(403, { error: "account_suspended" });
}

/** Une réponse levée depuis l'authentification : `traiter` la rend telle quelle. */
export class Refus extends Error {
  constructor(readonly reponse: Response) {
    super("refus");
  }
}

export type Lu = { ok: true; corps: Record<string, unknown> } | { ok: false; reponse: Response };

/** Lit un corps JSON : `application/json` exigé (415), 4 Ko au plus (413 ;
 *  les lots de photos ont leur propre borne, `max`),
 *  un objet JSON en UTF-8 valide (400), sans BOM ni blanc autre que ceux de
 *  JSON (pas de `.trim()`, qui avalerait une espace insécable). Une clé en
 *  double garde la dernière valeur (JSON.parse) : le schéma fermé borne l'effet. `__proto__` reste une clé propre
 *  (JSON.parse ne touche pas au prototype) et `seulement` la refuse. Un corps vide
 *  vaut `{}`. */
export async function lireCorps(req: Request, max = CORPS_MAX): Promise<Lu> {
  const type = req.headers.get("content-type") ?? "";
  if (!/^application\/json\s*(;\s*charset=utf-8\s*)?$/i.test(type)) {
    return { ok: false, reponse: json(415, { error: "json_required" }) };
  }
  const annonce = Number(req.headers.get("content-length") ?? "0");
  if (!(annonce <= max)) return { ok: false, reponse: json(413, { error: "body_too_large" }) };
  const morceaux: Uint8Array[] = [];
  let total = 0;
  if (req.body) {
    const lecteur = req.body.getReader();
    for (;;) {
      const { done, value } = await lecteur.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) {
        await lecteur.cancel();
        return { ok: false, reponse: json(413, { error: "body_too_large" }) };
      }
      morceaux.push(value);
    }
  }
  const octets = new Uint8Array(total);
  let i = 0;
  for (const m of morceaux) {
    octets.set(m, i);
    i += m.byteLength;
  }
  let texte: string;
  try {
    texte = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(octets);
  } catch {
    return { ok: false, reponse: requeteInvalide() };
  }
  if (texte.length === 0) return { ok: true, corps: {} };
  try {
    const v: unknown = JSON.parse(texte);
    if (typeof v === "object" && v !== null && !Array.isArray(v)) {
      return { ok: true, corps: v as Record<string, unknown> };
    }
  } catch {
    // tombe dans le refus ci-dessous
  }
  return { ok: false, reponse: requeteInvalide() };
}

/** Vrai si l'objet n'a que des clés permises (schéma fermé, Y13). */
export function seulement(o: Record<string, unknown>, permis: readonly string[]): boolean {
  return Object.keys(o).every((k) => permis.includes(k));
}
