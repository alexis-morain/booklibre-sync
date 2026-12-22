// Les huit routes du compte (S-s2) et les quatre des photos (S-s3) ; les
// albums viendront en S-s4.
// Aucun CORS (Y18) : une requête OPTIONS est une route inconnue.

import { lireConfig, PHOTOS, type Env } from "./config";
import { creerCtx, type Ctx, type Dependances } from "./contexte";
import {
  authentifier,
  demanderCode,
  effacerCompte,
  essayerCode,
  etapesEffacement,
  ipDe,
  ouvrirSession,
  prendreCreation,
  prendreVerification,
  signalerNouvelAppareil,
  type Session,
} from "./compte";
import * as photos from "./photos";
import { lireAppareil, lireLangue, lirePlateforme, normaliserEmail } from "./entrees";
import { codeRefuse, indisponible, introuvable, json, lireCorps, nonAuthentifie, requeteInvalide, seulement, vide } from "./http";
import { compteNeuf, jetonPresente } from "./ident";

type Geste = (c: Ctx, req: Request) => Promise<Response>;

/** POST /v1/auth/start : `202 { challenge_id }`, que le compte existe ou non
 *  (Y7). Le compte naît à la première vérification réussie. */
const start: Geste = async (c, req) => {
  const lu = await lireCorps(req);
  if (!lu.ok) return lu.reponse;
  if (!seulement(lu.corps, ["email", "lang"])) return requeteInvalide();
  const email = normaliserEmail(lu.corps.email);
  const langue = lireLangue(lu.corps.lang);
  if (!email || !langue) return requeteInvalide();
  const r = await demanderCode(c, "connexion", email, langue, ipDe(req));
  return r instanceof Response ? r : json(202, { challenge_id: r.challengeId });
};

/** POST /v1/auth/verify : le code contre un jeton de session. L'app qui se
 *  reconnecte présente son ancien jeton en `Authorization` : il est révoqué. */
const verify: Geste = async (c, req) => {
  const lu = await lireCorps(req);
  if (!lu.ok) return lu.reponse;
  const b = lu.corps;
  if (!seulement(b, ["challenge_id", "code", "device_name", "platform", "accept_terms", "lang"])) return requeteInvalide();
  const appareil = lireAppareil(b.device_name);
  const plateforme = lirePlateforme(b.platform);
  const langue = lireLangue(b.lang);
  if (!appareil || !plateforme || !langue || typeof b.accept_terms !== "string") return requeteInvalide();
  // Les conditions en vigueur, acceptées dans l'app (Y14).
  if (b.accept_terms !== c.cfg.conditionsVersion) return json(400, { error: "terms_not_accepted", terms_version: c.cfg.conditionsVersion });
  const ip = ipDe(req);
  const plafond = await prendreVerification(c, ip);
  if (plafond) return plafond;
  const essai = await essayerCode(c, "connexion", b.challenge_id, b.code);
  if (essai instanceof Response) return essai;

  const existant = await c.db
    .prepare("SELECT account_id, state FROM accounts WHERE email = ?")
    .bind(essai.email)
    .first<{ account_id: string; state: string }>();
  const nouveau = !existant || existant.state !== "actif";
  // Le code se sert d'abord (une seule vérification passe, Y8), puis la
  // création se compte (Y10) : au plafond, le code est perdu et il faudra en
  // redemander un, mais une course ne prend jamais plusieurs places.
  if (!(await essai.marquer())) return codeRefuse();
  if (nouveau) {
    const creation = await prendreCreation(c, ip);
    if (!creation.ok) return creation.reponse;
  }

  let accountId: string;
  if (nouveau) {
    // Un compte dont la suppression attend son effacement : il s'efface
    // d'abord, puis l'adresse recommence à zéro.
    if (existant) {
      // L'effacement R2 d'un gros compte peut demander plusieurs passages :
      // tant qu'il n'est pas fini, l'adresse attend (503), le cron avance.
      try {
        await effacerCompte(c.db, c.cfg.poivre, existant.account_id, c.iso, etapesEffacement(c.stockage, { restant: PHOTOS.operationsR2ParPassage }));
      } catch {
        return indisponible();
      }
    }
    await c.db
      .prepare(
        `INSERT INTO accounts (account_id, email, cree_le, last_sync_at, state, conditions_version, conditions_acceptees_le)
         VALUES (?, ?, ?, NULL, 'actif', ?, ?) ON CONFLICT (email) DO NOTHING`,
      )
      .bind(compteNeuf(), essai.email, c.iso, c.cfg.conditionsVersion, c.iso)
      .run();
    const cree = await c.db.prepare("SELECT account_id, state FROM accounts WHERE email = ?").bind(essai.email).first<{ account_id: string; state: string }>();
    if (!cree || cree.state !== "actif") return indisponible();
    accountId = cree.account_id;
  } else {
    accountId = existant.account_id;
    await c.db
      .prepare("UPDATE accounts SET conditions_version = ?, conditions_acceptees_le = ? WHERE account_id = ? AND conditions_version <> ?")
      .bind(c.cfg.conditionsVersion, c.iso, accountId, c.cfg.conditionsVersion)
      .run();
  }
  const jeton = await ouvrirSession(c, accountId, appareil, plateforme, jetonPresente(req));
  if (!nouveau) await signalerNouvelAppareil(c, essai.email, appareil, plateforme, langue);
  return json(200, { token: jeton, new_account: nouveau });
};

/** GET /v1/sessions : les appareils connectés au compte (Y16). */
const sessions: Geste = async (c, req) => {
  const s = await authentifier(c, req);
  if (!s) return nonAuthentifie();
  const r = await c.db
    .prepare("SELECT jeton_sha256, appareil, plateforme, cree_le, last_used FROM sessions WHERE account_id = ? ORDER BY last_used DESC")
    .bind(s.accountId)
    .all<{ jeton_sha256: string; appareil: string; plateforme: string; cree_le: string; last_used: string }>();
  return json(200, {
    sessions: r.results.map((x) => ({
      device_name: x.appareil,
      platform: x.plateforme,
      created_at: x.cree_le,
      last_used_at: x.last_used,
      current: x.jeton_sha256 === s.jetonSha256,
    })),
  });
};

/** DELETE /v1/session : cette session seule. */
const finirSession: Geste = async (c, req) => {
  const s = await authentifier(c, req);
  if (!s) return nonAuthentifie();
  await c.db.prepare("DELETE FROM sessions WHERE jeton_sha256 = ?").bind(s.jetonSha256).run();
  return vide();
};

/** DELETE /v1/sessions : toutes les sessions du compte, celle-ci comprise. */
const finirSessions: Geste = async (c, req) => {
  const s = await authentifier(c, req);
  if (!s) return nonAuthentifie();
  await c.db.prepare("DELETE FROM sessions WHERE account_id = ?").bind(s.accountId).run();
  return vide();
};

/** POST /v1/account/delete/start : un code de type `suppression` vers
 *  l'adresse du compte (Y24). */
const suppressionStart: Geste = async (c, req) => {
  const s = await authentifier(c, req);
  if (!s) return nonAuthentifie();
  const lu = await lireCorps(req);
  if (!lu.ok) return lu.reponse;
  if (!seulement(lu.corps, ["lang"])) return requeteInvalide();
  const langue = lireLangue(lu.corps.lang);
  if (!langue) return requeteInvalide();
  const r = await demanderCode(c, "suppression", s.email, langue, ipDe(req));
  return r instanceof Response ? r : json(202, { challenge_id: r.challengeId });
};

/** DELETE /v1/account : effet immédiat (Y24). Le compte passe en
 *  `suppression_demandee`, ses sessions meurent, et l'effacement part après
 *  la réponse ; le cron du jour le reprend s'il échoue. */
const supprimer: Geste = async (c, req) => {
  const s = await authentifier(c, req);
  if (!s) return nonAuthentifie();
  const lu = await lireCorps(req);
  if (!lu.ok) return lu.reponse;
  if (!seulement(lu.corps, ["challenge_id", "code"])) return requeteInvalide();
  const plafond = await prendreVerification(c, ipDe(req));
  if (plafond) return plafond;
  const essai = await essayerCode(c, "suppression", lu.corps.challenge_id, lu.corps.code);
  if (essai instanceof Response) return essai;
  if (essai.email !== s.email || !(await essai.marquer())) return codeRefuse();
  await c.db.batch([
    c.db
      .prepare("UPDATE accounts SET state = 'suppression_demandee', suppression_demandee_le = ? WHERE account_id = ?")
      .bind(c.iso, s.accountId),
    c.db.prepare("DELETE FROM sessions WHERE account_id = ?").bind(s.accountId),
  ]);
  c.deps.attendre(
    effacerCompte(c.db, c.cfg.poivre, s.accountId, c.iso, etapesEffacement(c.stockage, { restant: PHOTOS.operationsR2ParPassage })).catch(() => c.deps.journal(JSON.stringify({ evt: "effacement_reporte" }))),
  );
  return json(202, { state: "deletion_requested" });
};

/** POST /v1/sync/touch : une synchronisation (Q24), une fois par jour quand
 *  la sync est active. */
const toucher: Geste = async (c, req) => {
  const s = await authentifier(c, req);
  if (!s) return nonAuthentifie();
  const lu = await lireCorps(req);
  if (!lu.ok) return lu.reponse;
  if (!seulement(lu.corps, [])) return requeteInvalide();
  await c.db.prepare("UPDATE accounts SET last_sync_at = ? WHERE account_id = ?").bind(c.iso, s.accountId).run();
  return json(200, { last_sync_at: c.iso });
};

/** Les routes de photos : une session, puis le geste (`photos.ts`). */
function avecSession(geste: (c: Ctx, s: Session, req: Request) => Promise<Response>): Geste {
  return async (c, req) => {
    const s = await authentifier(c, req);
    if (!s) return nonAuthentifie();
    return geste(c, s, req);
  };
}

const ROUTES: Record<string, Geste> = {
  "POST /v1/auth/start": start,
  "POST /v1/auth/verify": verify,
  "GET /v1/sessions": sessions,
  "DELETE /v1/session": finirSession,
  "DELETE /v1/sessions": finirSessions,
  "POST /v1/account/delete/start": suppressionStart,
  "DELETE /v1/account": supprimer,
  "POST /v1/sync/touch": toucher,
  "POST /v1/photos/begin": avecSession(photos.begin),
  "POST /v1/photos/commit": avecSession(photos.commit),
  "POST /v1/photos/urls": avecSession(photos.urls),
  "GET /v1/quota": avecSession((c, s) => photos.quota(c, s)),
};

/** Une requête : le contrôle de cohérence (Y20), la route, une ligne de
 *  journal qui ne porte que la route et le statut (Y50). */
export async function traiter(req: Request, env: Env, deps: Dependances): Promise<Response> {
  const url = new URL(req.url);
  const nom = `${req.method} ${url.pathname}`;
  const geste = Object.hasOwn(ROUTES, nom) ? ROUTES[nom] : undefined;
  const route = geste ? nom : "inconnue";
  const cfg = lireConfig(env);
  let reponse: Response;
  if (!cfg) {
    reponse = indisponible();
  } else if (!geste || url.search !== "") {
    reponse = introuvable();
  } else {
    try {
      reponse = await geste(creerCtx(cfg, env.DB, deps), req);
    } catch {
      deps.journal(JSON.stringify({ route, evt: "exception" }));
      reponse = json(500, { error: "internal" });
    }
  }
  deps.journal(JSON.stringify({ route, statut: reponse.status }));
  return reponse;
}
