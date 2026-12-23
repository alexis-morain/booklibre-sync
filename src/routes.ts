// Les huit routes du compte (S-s2), les quatre des photos (S-s3), les six des
// albums (S-s4) et la page « Garder ma copie » (S-s5).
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
import { FORME_JETON_GARDE, synchronise } from "./cycle";
import { confirmerGarde, montrerGarde } from "./page-garde";
import * as photos from "./photos";
import * as albums from "./albums";
import { FORME_ALBUM } from "./stockage";
import { lireAppareil, lireLangue, lirePlateforme, normaliserEmail } from "./entrees";
import { codeRefuse, compteSuspendu, indisponible, introuvable, json, lireCorps, nonAuthentifie, Refus, requeteInvalide, seulement, vide } from "./http";
import { compteNeuf, jetonPresente } from "./ident";

/** `id` : l'album ou le jeton du chemin, déjà passé à son motif ; `recherche` : la
 *  chaîne de requête, permise à la seule route qui la lit. */
interface Params {
  id: string;
  recherche: string;
}
type Geste = (c: Ctx, req: Request, p: Params) => Promise<Response>;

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
    .prepare("SELECT account_id, state, gele_le FROM accounts WHERE email = ?")
    .bind(essai.email)
    .first<{ account_id: string; state: string; gele_le: string | null }>();
  const nouveau = !existant || existant.state !== "actif";
  // Le code se sert d'abord (une seule vérification passe, Y8), puis la
  // création se compte (Y10) : au plafond, le code est perdu et il faudra en
  // redemander un, mais une course ne prend jamais plusieurs places.
  if (!(await essai.marquer())) return codeRefuse();
  // Dit seulement à qui détient la boîte (Y7) : le code vient d'être vérifié.
  if (existant && !nouveau && existant.gele_le !== null) return compteSuspendu();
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
        `INSERT INTO accounts (account_id, email, cree_le, last_sync_at, state, conditions_version, conditions_acceptees_le, langue)
         VALUES (?, ?, ?, NULL, 'actif', ?, ?, ?) ON CONFLICT (email) DO NOTHING`,
      )
      .bind(compteNeuf(), essai.email, c.iso, c.cfg.conditionsVersion, c.iso, langue)
      .run();
    const cree = await c.db.prepare("SELECT account_id, state FROM accounts WHERE email = ?").bind(essai.email).first<{ account_id: string; state: string }>();
    if (!cree || cree.state !== "actif") return indisponible();
    accountId = cree.account_id;
  } else {
    accountId = existant.account_id;
    await c.db.batch([
      c.db
        .prepare("UPDATE accounts SET conditions_version = ?, conditions_acceptees_le = ? WHERE account_id = ? AND conditions_version <> ?")
        .bind(c.cfg.conditionsVersion, c.iso, accountId, c.cfg.conditionsVersion),
      c.db.prepare("UPDATE accounts SET langue = ?, connecte_le = ? WHERE account_id = ?").bind(langue, c.iso, accountId),
    ]);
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

/** Y52 : la session part, le compte garde la date. */
const deconnexion = (c: Ctx, s: Session) => c.db.prepare("UPDATE accounts SET connecte_le = ? WHERE account_id = ?").bind(c.iso, s.accountId);

/** DELETE /v1/session : cette session seule. */
const finirSession: Geste = async (c, req) => {
  const s = await authentifier(c, req);
  if (!s) return nonAuthentifie();
  await c.db.batch([deconnexion(c, s), c.db.prepare("DELETE FROM sessions WHERE jeton_sha256 = ?").bind(s.jetonSha256)]);
  return vide();
};

/** DELETE /v1/sessions : toutes les sessions du compte, celle-ci comprise. */
const finirSessions: Geste = async (c, req) => {
  const s = await authentifier(c, req);
  if (!s) return nonAuthentifie();
  await c.db.batch([deconnexion(c, s), c.db.prepare("DELETE FROM sessions WHERE account_id = ?").bind(s.accountId)]);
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
  // Une suspension arrivée depuis l'authentification l'emporte (Y47).
  const demandee = await c.db
    .prepare("UPDATE accounts SET state = 'suppression_demandee', suppression_demandee_le = ? WHERE account_id = ? AND gele_le IS NULL")
    .bind(c.iso, s.accountId)
    .run();
  if (!demandee.meta.changes) return compteSuspendu();
  await c.db.prepare("DELETE FROM sessions WHERE account_id = ?").bind(s.accountId).run();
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
  await synchronise(c, s.accountId);
  return json(200, { last_sync_at: c.iso });
};

/** Les routes de photos et d'albums : une session, la synchronisation, puis le
 *  geste, à l'abri de l'effacement (Y45). */
function avecSession(geste: (c: Ctx, s: Session, req: Request, p: Params) => Promise<Response>): Geste {
  return async (c, req, p) => {
    const s = await authentifier(c, req);
    if (!s) return nonAuthentifie();
    await synchronise(c, s.accountId);
    return geste(c, s, req, p);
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
  "GET /v1/albums": avecSession((c, s) => albums.liste(c, s)),
  "GET /v1/albums/{id}": avecSession((c, s, _req, p) => albums.lire(c, s, p.id, p.recherche)),
  "PUT /v1/albums/{id}": avecSession((c, s, req, p) => albums.ecrireAlbum(c, s, p.id, req)),
  "DELETE /v1/albums/{id}": avecSession((c, s, req, p) => albums.supprimerAlbum(c, s, p.id, req)),
  "GET /v1/albums/{id}/versions": avecSession((c, s, _req, p) => albums.versions(c, s, p.id)),
  "POST /v1/albums/{id}/ecarter": avecSession((c, s, req, p) => albums.ecarter(c, s, p.id, req)),
  // La page « Garder ma copie » (Y64) : le jeton est tout ce qu'elle demande.
  "GET /garder/{jeton}": (c, _req, p) => montrerGarde(c, p.id, "fr"),
  "POST /garder/{jeton}": (c, _req, p) => confirmerGarde(c, p.id, "fr"),
  "GET /keep/{jeton}": (c, _req, p) => montrerGarde(c, p.id, "en"),
  "POST /keep/{jeton}": (c, _req, p) => confirmerGarde(c, p.id, "en"),
};

/** La seule route qui lit une chaîne de requête (`?version=n`). */
const AVEC_RECHERCHE = new Set(["GET /v1/albums/{id}"]);

/** Le nom de la route d'un chemin : tel quel, ou `{id}` à la place d'un
 *  `album_id` bien formé (un identifiant hors motif est une route inconnue,
 *  et le journal ne porte jamais l'identifiant, Y50). */
function resoudre(methode: string, chemin: string): { nom: string; id: string } {
  const m = /^\/v1\/albums\/([^/]+)(\/versions|\/ecarter)?$/.exec(chemin);
  if (m && FORME_ALBUM.test(m[1]!)) return { nom: `${methode} /v1/albums/{id}${m[2] ?? ""}`, id: m[1]! };
  const g = /^\/(garder|keep)\/([^/]+)$/.exec(chemin);
  if (g && FORME_JETON_GARDE.test(g[2]!)) return { nom: `${methode} /${g[1]}/{jeton}`, id: g[2]! };
  return { nom: `${methode} ${chemin}`, id: "" };
}

/** Une requête : le contrôle de cohérence (Y20), la route, une ligne de
 *  journal qui ne porte que la route et le statut (Y50). */
export async function traiter(req: Request, env: Env, deps: Dependances): Promise<Response> {
  const url = new URL(req.url);
  const { nom, id } = resoudre(req.method, url.pathname);
  const geste = Object.hasOwn(ROUTES, nom) ? ROUTES[nom] : undefined;
  const route = geste ? nom : "inconnue";
  const cfg = lireConfig(env);
  let reponse: Response;
  if (!cfg) {
    reponse = indisponible();
  } else if (!geste || (url.search !== "" && !AVEC_RECHERCHE.has(nom))) {
    reponse = introuvable();
  } else {
    try {
      reponse = await geste(creerCtx(cfg, env.DB, deps), req, { id, recherche: url.search });
    } catch (e) {
      if (e instanceof Refus) reponse = e.reponse;
      else {
        deps.journal(JSON.stringify({ route, evt: "exception" }));
        reponse = json(500, { error: "internal" });
      }
    }
  }
  deps.journal(JSON.stringify({ route, statut: reponse.status }));
  return reponse;
}
