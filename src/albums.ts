// Les albums d'un compte (S-s4, Y37 à Y44). Une version est immuable : ses
// octets en R2 sous une clé neuve (`cleAlbum`), ses métadonnées en D1. Une
// écriture dépose d'abord l'objet, puis gagne ou perd en **un** batch D1 dont la
// première instruction porte toutes les conditions (version attendue, photos
// prêtes, quota, nombre d'albums) : deux écritures concurrentes ne gagnent
// jamais ensemble, et celle qui perd reçoit 412 avec l'appareil et l'heure de
// la gagnante (Y39). Rien ne fusionne : c'est l'utilisateur qui choisit, et la
// version qu'il écarte reste 30 jours (Y42).

import { ALBUMS, PHOTOS } from "./config";
import { signalerAlertes, type Budget, type Session } from "./compte";
import { JOUR_S, plus, type Ctx } from "./contexte";
import { indisponible, introuvable, json, lireCorps, requeteInvalide, seulement, tropDeDemandes, vide } from "./http";
import { hex } from "./ident";
import { prendre } from "./plafonds";
import { compteurDuCompte } from "./photos";
import { cleAlbum, cleFinale, FORME_SHA256 } from "./stockage";

type Objet = Record<string, unknown>;
const estObjet = (v: unknown): v is Objet => typeof v === "object" && v !== null && !Array.isArray(v);

type Etat = "courante" | "remplacee" | "ecartee";
const ETAT_API: Record<Etat, string> = { courante: "current", remplacee: "replaced", ecartee: "discarded" };

// ---------------------------------------------------------------------------
// L'enveloppe (Y37, Y38)

export interface Enveloppe {
  schema: number;
  refs: string[];
  album: Objet;
  /** Le titre recopié dans la liste, borné. */
  titre: string;
}

/** Y38, aligné sur le garde-fou du moteur (`portable/tests.rs`,
 *  `sans_chemin_absolu`), à une différence près : la lettre de lecteur doit
 *  être suivie d'une barre (`C:\`, `D:/`), pour qu'une légende « Q: … » passe. */
export function cheminAbsolu(s: string): boolean {
  return s.startsWith("/") || s.startsWith("\\") || s.includes("/Users/") || s.includes("/home/") || s.includes(":\\") || /^[A-Za-z]:[\\/]/.test(s);
}

/** Où la personne écrit, emplacement par emplacement : `true`, un texte libre ;
 *  `chaque`, tout élément d'une liste ; `cle`, toute valeur d'un objet. */
type Libre = true | { champs: Map<string, Libre> } | { chaque: Libre } | { cle: Libre };
const champs = (o: Record<string, Libre>): Libre => ({ champs: new Map(Object.entries(o)) });

const CASE = champs({ caption: true, mention: true });
/** Une carte : ses titres, les lieux renommés ou annotés, les lieux ajoutés (schéma 9). */
const CARTE = champs({
  titre: true,
  sous_titre: true,
  lieux: { cle: champs({ nom: true, note: true }) },
  ajoutes: { chaque: champs({ nom: true }) },
});

/** Le texte de la personne n'est pas un chemin : « / un titre » se garde tel
 *  quel. Ce qui n'est pas nommé ici reste jugé, clés comprises : un champ neuf
 *  est strict tant que personne ne l'ajoute. Le client tient la même liste
 *  (`sync/enveloppe.rs`, `LIBRES`). */
const TEXTES_LIBRES = champs({
  title: true,
  cover: champs({ title: true, subtitle: true, back_text: true, photo: CASE, back_photo: champs({ photo: CASE }) }),
  spreads: {
    chaque: champs({
      caption: true,
      text: true,
      slots: { chaque: CASE },
      objets: { chaque: champs({ texte: true, reglages: CARTE }) },
    }),
  },
});

/** Une demi-paire de substitution seule : JSON.parse la laisse passer, serde
 *  la refuse ; l'album ne voyagerait pas. */
const SURROGAT_SEUL = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

function refuse(raison: "root" | "apercu" | "absolute_path"): Response {
  return json(400, { error: "album_refused", reason: raison });
}

/** Chaque chaîne de l'album, clés comprises, sans récursion (un album
 *  profond ne fait pas déborder la pile). Seuls les objets et les listes
 *  s'empilent : des millions de nombres ne coûtent rien. */
function verifierChaines(racine: Objet): Response | null {
  const pile: [object, Libre | undefined][] = [[racine, TEXTES_LIBRES]];
  const voir = (v: unknown, l: Libre | undefined): Response | null => {
    if (typeof v === "string") {
      if (l !== true && cheminAbsolu(v)) return refuse("absolute_path");
      if (SURROGAT_SEUL.test(v)) return requeteInvalide();
    } else if (typeof v === "object" && v !== null) pile.push([v, l]);
    return null;
  };
  while (pile.length) {
    const [v, l] = pile.pop()!;
    if (Array.isArray(v)) {
      const suite = typeof l === "object" && "chaque" in l ? l.chaque : undefined;
      for (const x of v) {
        const r = voir(x, suite);
        if (r) return r;
      }
    } else {
      for (const [k, x] of Object.entries(v)) {
        const suite = typeof l !== "object" ? undefined : "champs" in l ? l.champs.get(k) : "cle" in l ? l.cle : undefined;
        const r = voir(k, undefined) ?? voir(x, suite);
        if (r) return r;
      }
    }
  }
  return null;
}

function schemaRefuse(): Response {
  return json(400, { error: "unsupported_schema", min_schema: ALBUMS.schemaMin, max_schema: ALBUMS.schemaMax });
}

/** Lit l'enveloppe fermée `{ schema, refs, album }` d'un album `albumId`. */
export function lireEnveloppe(v: unknown, albumId: string): Enveloppe | Response {
  if (!estObjet(v) || !seulement(v, ["schema", "refs", "album"])) return requeteInvalide();
  const { schema, refs, album } = v;
  if (typeof schema !== "number" || !Number.isInteger(schema) || schema < ALBUMS.schemaMin || schema > ALBUMS.schemaMax) return schemaRefuse();
  if (!Array.isArray(refs) || !estObjet(album)) return requeteInvalide();
  if (refs.length > ALBUMS.refsMax) return json(413, { error: "too_many_refs", max_refs: ALBUMS.refsMax });
  const vus = new Set<string>();
  for (const r of refs) {
    if (typeof r !== "string" || !FORME_SHA256.test(r) || vus.has(r)) return requeteInvalide();
    vus.add(r);
  }
  if (album.version !== schema) return schemaRefuse();
  if (album.album_id !== albumId) return requeteInvalide();
  // La racine d'une machine et l'aperçu publié ne voyagent jamais (Y38).
  if (Object.hasOwn(album, "root")) return refuse("root");
  if (Object.hasOwn(album, "apercu")) return refuse("apercu");
  const mauvaise = verifierChaines(album);
  if (mauvaise) return mauvaise;
  // Chaque photo que l'album nomme est dans `refs` : c'est `refs` que le
  // serveur vérifie (Y40), il ne doit rien laisser hors de sa vue.
  if (album.photos !== undefined) {
    if (!estObjet(album.photos)) return requeteInvalide();
    for (const sha of Object.values(album.photos)) {
      if (typeof sha !== "string" || !vus.has(sha)) return json(400, { error: "refs_incomplete" });
    }
  }
  const titre = typeof album.title === "string" ? Array.from(album.title).slice(0, ALBUMS.titreListe).join("") : "";
  return { schema, refs: [...vus], album, titre };
}

// ---------------------------------------------------------------------------
// Lecture de l'état

interface LigneAlbum {
  version: number;
  derniere: number;
  supprime_le: string | null;
}

async function lireAlbum(c: Ctx, accountId: string, albumId: string): Promise<LigneAlbum | null> {
  return c.db
    .prepare("SELECT version, derniere, supprime_le FROM albums WHERE account_id = ? AND album_id = ?")
    .bind(accountId, albumId)
    .first<LigneAlbum>();
}

interface Meta {
  version: number;
  device_name: string;
  platform: string;
  saved_at: string;
}

async function meta(c: Ctx, accountId: string, albumId: string, version: number): Promise<Meta | null> {
  const r = await c.db
    .prepare("SELECT version, appareil, plateforme, cree_le FROM album_versions WHERE account_id = ? AND album_id = ? AND version = ?")
    .bind(accountId, albumId, version)
    .first<{ version: number; appareil: string; plateforme: string; cree_le: string }>();
  return r ? { version: r.version, device_name: r.appareil, platform: r.plateforme, saved_at: r.cree_le } : null;
}

/** 412 : la version courante, son appareil et son heure, de quoi faire
 *  choisir (Y39, Q17). */
async function conflit(c: Ctx, accountId: string, albumId: string, version: number): Promise<Response> {
  return json(412, { error: "version_conflict", current: await meta(c, accountId, albumId, version) });
}

/** Les empreintes de `refs` qui ne sont pas des photos prêtes du compte. */
async function manquantes(c: Ctx, accountId: string, refsJson: string): Promise<string[]> {
  const r = await c.db
    .prepare(
      `SELECT j.value AS sha256 FROM json_each(?2) j
       WHERE NOT EXISTS (SELECT 1 FROM photos p WHERE p.account_id = ?1 AND p.sha256 = j.value)`,
    )
    .bind(accountId, refsJson)
    .all<{ sha256: string }>();
  return r.results.map((x) => x.sha256);
}

// ---------------------------------------------------------------------------
// Préconditions (Y39)

type Pre = { creer: true } | { creer: false; version: number };

function precondition(req: Request, creationPermise: boolean): Pre | Response {
  const im = req.headers.get("if-match");
  const inm = req.headers.get("if-none-match");
  if (im === null && inm === null) return json(428, { error: "precondition_required" });
  if (im !== null && inm !== null) return requeteInvalide();
  if (inm !== null) return creationPermise && inm === "*" ? { creer: true } : requeteInvalide();
  const m = /^"([1-9][0-9]{0,14})"$/.exec(im!);
  return m ? { creer: false, version: Number(m[1]) } : requeteInvalide();
}

async function prendreEcriture(c: Ctx, s: Session): Promise<Response | null> {
  const p = await prendre(c.db, [await compteurDuCompte(c, "albums-ecritures", s.accountId, ALBUMS.ecrituresHeure, 1)], c.maintenant);
  return p.ok ? null : tropDeDemandes();
}

function entetesVersion(r: Response, version: number): Response {
  r.headers.set("etag", `"${version}"`);
  return r;
}

const gardeJ = (iso: string) => plus(new Date(iso), ALBUMS.gardeJ * JOUR_S);

// ---------------------------------------------------------------------------
// L'écriture d'une version

type Mode = "courante" | "ecartee";
type Issue = { ok: true; version: number } | { ok: false; reponse: Response };

/**
 * Écrit une version : courante (PUT) ou écartée d'emblée (le contenu local
 * que l'utilisateur n'a pas gardé, Q17). L'objet R2 d'abord, puis le batch ;
 * si la première instruction ne change rien, l'objet s'efface et la cause se
 * relit. Une écriture qui ne perd que parce qu'un écart concurrent a pris le
 * numéro suivant (la version courante n'a pas bougé) se refait, deux fois au
 * plus.
 */
async function ecrire(c: Ctx, s: Session, albumId: string, pre: Pre, env: Enveloppe, mode: Mode): Promise<Issue> {
  const texte = JSON.stringify({ schema: env.schema, refs: env.refs, album: env.album });
  const octets = new TextEncoder().encode(texte);
  const taille = octets.byteLength;
  const refsJson = JSON.stringify(env.refs);
  for (let essai = 0; essai < 3; essai++) {
    const ligne = await lireAlbum(c, s.accountId, albumId);
    const vivant = ligne !== null && ligne.supprime_le === null;
    if (pre.creer) {
      if (vivant) return { ok: false, reponse: await conflit(c, s.accountId, albumId, ligne.version) };
    } else {
      if (!vivant) return { ok: false, reponse: introuvable() };
      if (ligne.version !== pre.version) return { ok: false, reponse: await conflit(c, s.accountId, albumId, ligne.version) };
    }
    const manque = await manquantes(c, s.accountId, refsJson);
    if (manque.length) return { ok: false, reponse: json(409, { error: "photos_manquantes", missing: manque }) };
    const occupe = (await c.db.prepare("SELECT octets_utilises + octets_reserves AS n FROM accounts WHERE account_id = ?").bind(s.accountId).first<number>("n")) ?? 0;
    if (occupe + taille > PHOTOS.quotaCompte) {
      return { ok: false, reponse: json(507, { error: "quota_exceeded", available_bytes: Math.max(0, PHOTOS.quotaCompte - occupe), requested_bytes: taille }) };
    }
    // Y33 : les albums comptent dans le plafond global, comme les photos.
    const global = (await c.db.prepare("SELECT COALESCE(SUM(octets_utilises + octets_reserves), 0) AS n FROM accounts").first<number>("n")) ?? 0;
    if (global + taille > PHOTOS.plafondGlobal) {
      await signalerAlertes(c, ["stockage_global"]);
      return { ok: false, reponse: indisponible() };
    }
    if (pre.creer) {
      const n = (await c.db.prepare("SELECT COUNT(*) AS n FROM albums WHERE account_id = ? AND supprime_le IS NULL").bind(s.accountId).first<number>("n")) ?? 0;
      if (n >= ALBUMS.parCompte) return { ok: false, reponse: json(507, { error: "album_limit", max_albums: ALBUMS.parCompte }) };
    }

    const ancienne = ligne?.derniere ?? 0;
    const numero = ancienne + 1;
    const alea = hex(crypto.getRandomValues(new Uint8Array(16)));
    const cle = cleAlbum(s.accountId, albumId, numero, alea);
    await c.stockage.ecrire(cle, octets);

    // ?1 compte, ?2 album, ?3 jeton (l'aléa), ?4 numéro, ?5 refs, ?6 nombre de
    // refs, ?7 taille, ?8 quota, ?9 instant, puis ce qui est propre au geste ;
    // le plafond global est écrit en clair (une constante).
    const conditions = `(SELECT COUNT(*) FROM photos WHERE account_id = ?1 AND sha256 IN (SELECT value FROM json_each(?5))) = ?6
      AND (SELECT octets_utilises + octets_reserves FROM accounts WHERE account_id = ?1 AND state = 'actif' AND gele_le IS NULL AND purge_le IS NULL) + ?7 <= ?8
      AND (SELECT COALESCE(SUM(octets_utilises + octets_reserves), 0) FROM accounts) + ?7 <= ${PHOTOS.plafondGlobal}`;
    const communs = [s.accountId, albumId, alea, numero, refsJson, env.refs.length, taille, PHOTOS.quotaCompte, c.iso] as const;
    let premiere: D1PreparedStatement;
    if (mode === "courante" && pre.creer) {
      premiere = c.db
        .prepare(
          `INSERT INTO albums (account_id, album_id, version, derniere, jeton, cree_le, supprime_le)
           SELECT ?1, ?2, ?4, ?4, ?3, ?9, NULL
           WHERE ${conditions} AND (SELECT COUNT(*) FROM albums WHERE account_id = ?1 AND supprime_le IS NULL) < ?10
           ON CONFLICT (account_id, album_id) DO UPDATE
             SET version = excluded.version, derniere = excluded.derniere, jeton = excluded.jeton, supprime_le = NULL
             WHERE albums.supprime_le IS NOT NULL AND albums.derniere = ?11`,
        )
        .bind(...communs, ALBUMS.parCompte, ancienne);
    } else {
      const attendue = pre.creer ? -1 : pre.version;
      const courante = mode === "courante" ? "version = ?4, " : "";
      premiere = c.db
        .prepare(
          `UPDATE albums SET ${courante}derniere = ?4, jeton = ?3
           WHERE account_id = ?1 AND album_id = ?2 AND supprime_le IS NULL AND version = ?10 AND derniere = ?11 AND ${conditions}`,
        )
        .bind(...communs, attendue, ancienne);
    }
    const gagne = "EXISTS (SELECT 1 FROM albums WHERE account_id = ?1 AND album_id = ?2 AND jeton = ?3)";
    const r = await c.db.batch([
      premiere,
      ...(mode === "courante"
        ? [
            c.db
              .prepare(`UPDATE album_versions SET etat = 'remplacee', fin_le = ?4 WHERE account_id = ?1 AND album_id = ?2 AND etat = 'courante' AND ${gagne}`)
              .bind(s.accountId, albumId, alea, c.iso),
          ]
        : []),
      c.db
        .prepare(
          `INSERT INTO album_versions (account_id, album_id, version, alea, taille, titre, appareil, plateforme, cree_le, etat, fin_le, refs)
           SELECT ?1, ?2, ?4, ?3, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12 WHERE ${gagne}`,
        )
        .bind(s.accountId, albumId, alea, numero, taille, env.titre, s.appareil, s.plateforme, c.iso, mode, mode === "ecartee" ? c.iso : null, refsJson),
      c.db.prepare(`UPDATE accounts SET octets_utilises = octets_utilises + ?4 WHERE account_id = ?1 AND ${gagne}`).bind(s.accountId, albumId, alea, taille),
      c.db
        .prepare(`UPDATE photos SET refs_n = refs_n + 1, liberee_le = NULL WHERE account_id = ?1 AND sha256 IN (SELECT value FROM json_each(?4)) AND ${gagne}`)
        .bind(s.accountId, albumId, alea, refsJson),
    ]);
    if (r[0]!.meta.changes === 1) {
      await borner(c, s.accountId, albumId);
      return { ok: true, version: numero };
    }
    // Perdu : l'objet ne reste pas (le cron du jour ramasse ce qui échapperait).
    await c.stockage.supprimer([cle]);
  }
  return { ok: false, reponse: json(503, { error: "unavailable" }) };
}

/** Y41 : 100 versions gardées par album, la courante jamais comptée parmi
 *  celles qui tombent ; les remplacées tombent avant les écartées (Y42). */
async function borner(c: Ctx, accountId: string, albumId: string): Promise<void> {
  const trop = await c.db
    .prepare(
      `SELECT account_id, album_id, version, alea FROM album_versions
       WHERE account_id = ?1 AND album_id = ?2 AND etat <> 'courante'
       ORDER BY etat = 'ecartee', version
       LIMIT MAX(0, (SELECT COUNT(*) FROM album_versions WHERE account_id = ?1 AND album_id = ?2) - ?3)`,
    )
    .bind(accountId, albumId, ALBUMS.versionsGardees)
    .all<VersionAPurger>();
  if (trop.results.length) await purgerVersions(c, trop.results);
}

/** Rien ne s'efface d'un compte suspendu (Y47). */
const NON_GELE = "account_id NOT IN (SELECT account_id FROM accounts WHERE gele_le IS NOT NULL)";

export interface VersionAPurger {
  account_id: string;
  album_id: string;
  version: number;
  alea: string;
}

/**
 * Purge des versions non courantes (la courante ne tombe jamais, Y41) : pour
 * chacune, en un batch, les photos qu'elle citait perdent une référence (et
 * notent l'instant où plus rien ne les cite, Y44), le compte rend sa taille,
 * la ligne s'en va ; puis les objets. Un objet qui resterait (R2 en panne) n'a
 * plus de ligne : la réconciliation du jour le ramasse. Rend le nombre purgé.
 */
export async function purgerVersions(c: Ctx, lignes: readonly VersionAPurger[]): Promise<number> {
  let n = 0;
  for (let i = 0; i < lignes.length; i += 50) {
    const lot = lignes.slice(i, i + 50);
    // Relu dans le batch : une suspension arrivée entre-temps garde tout (Y47).
    const garde = `account_id = ?1 AND album_id = ?2 AND version = ?3 AND etat <> 'courante' AND ${NON_GELE}`;
    const r = await c.db.batch(
      lot.flatMap((l) => [
        c.db
          .prepare(
            `UPDATE photos SET refs_n = MAX(0, refs_n - 1), liberee_le = CASE WHEN refs_n <= 1 THEN ?4 ELSE liberee_le END
             WHERE account_id = ?1 AND sha256 IN (SELECT value FROM json_each((SELECT refs FROM album_versions WHERE ${garde})))`,
          )
          .bind(l.account_id, l.album_id, l.version, c.iso),
        c.db
          .prepare(`UPDATE accounts SET octets_utilises = MAX(0, octets_utilises - COALESCE((SELECT taille FROM album_versions WHERE ${garde}), 0)) WHERE account_id = ?1`)
          .bind(l.account_id, l.album_id, l.version),
        c.db.prepare(`DELETE FROM album_versions WHERE ${garde}`).bind(l.account_id, l.album_id, l.version),
      ]),
    );
    const cles = lot.filter((_, j) => r[3 * j + 2]!.meta.changes === 1).map((l) => cleAlbum(l.account_id, l.album_id, l.version, l.alea));
    n += cles.length;
    if (cles.length) await c.stockage.supprimer(cles);
  }
  return n;
}

// ---------------------------------------------------------------------------
// Les routes

/** GET /v1/albums : les albums vivants (id, titre, version, appareil, date),
 *  et ceux supprimés dont les versions restent, pour qu'un autre appareil
 *  sache qu'ils l'ont été. */
export async function liste(c: Ctx, s: Session): Promise<Response> {
  const r = await c.db
    .prepare(
      `SELECT a.album_id, a.version, a.supprime_le, v.titre, v.appareil, v.plateforme, v.cree_le
       FROM albums a LEFT JOIN album_versions v ON v.account_id = a.account_id AND v.album_id = a.album_id AND v.version = a.version
       WHERE a.account_id = ? ORDER BY a.album_id`,
    )
    .bind(s.accountId)
    .all<{ album_id: string; version: number; supprime_le: string | null; titre: string | null; appareil: string | null; plateforme: string | null; cree_le: string | null }>();
  return json(200, {
    albums: r.results
      .filter((x) => x.supprime_le === null)
      .map((x) => ({ album_id: x.album_id, title: x.titre ?? "", version: x.version, device_name: x.appareil, platform: x.plateforme, saved_at: x.cree_le })),
    deleted: r.results.filter((x) => x.supprime_le !== null).map((x) => ({ album_id: x.album_id, version: x.version, deleted_at: x.supprime_le })),
  });
}

/** GET /v1/albums/{id}[?version=n] : la courante, ou une version gardée
 *  (remplacée ou écartée) ; l'enveloppe telle qu'écrite, et qui l'a écrite. */
export async function lire(c: Ctx, s: Session, albumId: string, recherche: string): Promise<Response> {
  let demandee: number | null = null;
  if (recherche !== "") {
    const m = /^\?version=([1-9][0-9]{0,14})$/.exec(recherche);
    if (!m) return requeteInvalide();
    demandee = Number(m[1]);
  }
  const ligne = await lireAlbum(c, s.accountId, albumId);
  if (!ligne || ligne.supprime_le !== null) return introuvable();
  const version = demandee ?? ligne.version;
  const v = await c.db
    .prepare("SELECT version, alea, etat, appareil, plateforme, cree_le, fin_le FROM album_versions WHERE account_id = ? AND album_id = ? AND version = ?")
    .bind(s.accountId, albumId, version)
    .first<{ version: number; alea: string; etat: Etat; appareil: string; plateforme: string; cree_le: string; fin_le: string | null }>();
  if (!v) return introuvable();
  const objet = await c.stockage.lire(cleAlbum(s.accountId, albumId, v.version, v.alea));
  if (!objet) {
    c.deps.journal(JSON.stringify({ evt: "album_sans_objet" }));
    return json(503, { error: "unavailable" });
  }
  const texte = await objet.text();
  const tete = JSON.stringify({
    album_id: albumId,
    version: v.version,
    state: ETAT_API[v.etat],
    device_name: v.appareil,
    platform: v.plateforme,
    saved_at: v.cree_le,
    kept_until: v.fin_le ? gardeJ(v.fin_le) : null,
  });
  // L'enveloppe a été relue et resérialisée à l'écriture : elle se recolle
  // telle quelle, sans la reparser.
  const r = new Response(`${tete.slice(0, -1)},"envelope":${texte}}`, {
    status: 200,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });
  return entetesVersion(r, v.version);
}

/** GET /v1/albums/{id}/versions : les versions gardées, de la plus récente à
 *  la plus ancienne, avec leur état et la date jusqu'à laquelle elles restent. */
export async function versions(c: Ctx, s: Session, albumId: string): Promise<Response> {
  const ligne = await lireAlbum(c, s.accountId, albumId);
  if (!ligne || ligne.supprime_le !== null) return introuvable();
  const r = await c.db
    .prepare("SELECT version, etat, taille, titre, appareil, plateforme, cree_le, fin_le FROM album_versions WHERE account_id = ? AND album_id = ? ORDER BY version DESC")
    .bind(s.accountId, albumId)
    .all<{ version: number; etat: Etat; taille: number; titre: string; appareil: string; plateforme: string; cree_le: string; fin_le: string | null }>();
  return json(200, {
    album_id: albumId,
    current: ligne.version,
    versions: r.results.map((x) => ({
      version: x.version,
      state: ETAT_API[x.etat],
      title: x.titre,
      size_bytes: x.taille,
      device_name: x.appareil,
      platform: x.plateforme,
      saved_at: x.cree_le,
      ended_at: x.fin_le,
      kept_until: x.fin_le ? gardeJ(x.fin_le) : null,
    })),
  });
}

/** PUT /v1/albums/{id} : création (`If-None-Match: *`, 201) ou mise à jour
 *  (`If-Match: "<n>"`, 200) ; sans l'un ni l'autre, 428 (Y39). */
export async function ecrireAlbum(c: Ctx, s: Session, albumId: string, req: Request): Promise<Response> {
  const pre = precondition(req, true);
  if (pre instanceof Response) return pre;
  const plafond = await prendreEcriture(c, s);
  if (plafond) return plafond;
  const lu = await lireCorps(req, ALBUMS.octetsMax);
  if (!lu.ok) return lu.reponse;
  const env = lireEnveloppe(lu.corps, albumId);
  if (env instanceof Response) return env;
  const issue = await ecrire(c, s, albumId, pre, env, "courante");
  if (!issue.ok) return issue.reponse;
  return entetesVersion(json(pre.creer ? 201 : 200, { album_id: albumId, version: issue.version, saved_at: c.iso }), issue.version);
}

/**
 * POST /v1/albums/{id}/ecarter, après le choix d'un conflit (Q17, Y42) :
 * - `{ version: n }` : l'utilisateur a gardé sa version locale (déjà envoyée
 *   par un PUT) ; la version n, qu'il n'a pas gardée, passe « écartée » et
 *   reste 30 jours à compter d'ici ;
 * - `{ envelope: {…} }` avec `If-Match: "<courante>"` : il a gardé celle du
 *   serveur ; son contenu local est gardé 30 jours comme version écartée,
 *   sans jamais devenir la courante.
 */
export async function ecarter(c: Ctx, s: Session, albumId: string, req: Request): Promise<Response> {
  const plafond = await prendreEcriture(c, s);
  if (plafond) return plafond;
  const lu = await lireCorps(req, ALBUMS.octetsMax + 64);
  if (!lu.ok) return lu.reponse;
  const b = lu.corps;
  if (Object.keys(b).length !== 1) return requeteInvalide();

  if ("version" in b) {
    const n = b.version;
    if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 1) return requeteInvalide();
    const ligne = await lireAlbum(c, s.accountId, albumId);
    if (!ligne || ligne.supprime_le !== null) return introuvable();
    if (n === ligne.version) return json(409, { error: "version_is_current" });
    const r = await c.db
      .prepare(
        `UPDATE album_versions SET etat = 'ecartee', fin_le = CASE WHEN etat = 'ecartee' THEN fin_le ELSE ?4 END
         WHERE account_id = ?1 AND album_id = ?2 AND version = ?3 AND etat <> 'courante'
         RETURNING fin_le`,
      )
      .bind(s.accountId, albumId, n, c.iso)
      .first<string>("fin_le");
    if (!r) {
      // Inconnue, purgée, ou devenue courante entre-temps.
      const v = await lireAlbum(c, s.accountId, albumId);
      return v && v.version === n ? json(409, { error: "version_is_current" }) : introuvable();
    }
    return json(200, { album_id: albumId, version: n, state: "discarded", kept_until: gardeJ(r) });
  }

  if ("envelope" in b) {
    const pre = precondition(req, false);
    if (pre instanceof Response) return pre;
    const env = lireEnveloppe(b.envelope, albumId);
    if (env instanceof Response) return env;
    const issue = await ecrire(c, s, albumId, pre, env, "ecartee");
    if (!issue.ok) return issue.reponse;
    return json(201, { album_id: albumId, version: issue.version, state: "discarded", kept_until: gardeJ(c.iso) });
  }
  return requeteInvalide();
}

/** DELETE /v1/albums/{id} avec `If-Match: "<n>"` : l'album sort de la liste,
 *  ses versions (la courante comprise, désormais remplacée) restent 30 jours. */
export async function supprimerAlbum(c: Ctx, s: Session, albumId: string, req: Request): Promise<Response> {
  const pre = precondition(req, false);
  if (pre instanceof Response) return pre;
  if (pre.creer) return requeteInvalide();
  const plafond = await prendreEcriture(c, s);
  if (plafond) return plafond;
  const jeton = hex(crypto.getRandomValues(new Uint8Array(16)));
  const r = await c.db.batch([
    c.db
      .prepare("UPDATE albums SET supprime_le = ?4, jeton = ?3 WHERE account_id = ?1 AND album_id = ?2 AND version = ?5 AND supprime_le IS NULL")
      .bind(s.accountId, albumId, jeton, c.iso, pre.version),
    c.db
      .prepare(
        `UPDATE album_versions SET etat = 'remplacee', fin_le = ?4 WHERE account_id = ?1 AND album_id = ?2 AND etat = 'courante'
         AND EXISTS (SELECT 1 FROM albums WHERE account_id = ?1 AND album_id = ?2 AND jeton = ?3)`,
      )
      .bind(s.accountId, albumId, jeton, c.iso),
  ]);
  if (r[0]!.meta.changes !== 1) {
    const ligne = await lireAlbum(c, s.accountId, albumId);
    if (!ligne || ligne.supprime_le !== null) return introuvable();
    return conflit(c, s.accountId, albumId, ligne.version);
  }
  return vide();
}

// ---------------------------------------------------------------------------
// Le cron du jour (Y41, Y44)

export interface PassageAlbums {
  versions: number;
  albums: number;
  photos: number;
}

/**
 * Les versions remplacées ou écartées depuis plus de 30 jours, purgées ; les
 * albums supprimés sans plus aucune version, oubliés ; les photos qu'aucune
 * version gardée ne cite depuis 30 jours (ou jamais citées, déposées il y a
 * plus de 30 jours), ramassées. Un compte suspendu garde tout ; dégelé, ce
 * qui a passé ses 30 jours part au cron suivant. Une photo dont un envoi est en cours ne se
 * ramasse pas (le `commit` la recrée) ; le `DELETE` relit ses conditions dans
 * le batch, donc une écriture d'album qui vient de la citer la garde.
 */
export async function passageAlbums(c: Ctx, budget: Budget): Promise<PassageAlbums> {
  const limite = plus(c.maintenant, -ALBUMS.gardeJ * JOUR_S);
  // Un appel R2 par lot de 50 versions : la purge ne prend que ce que le budget laisse.
  const purges = Math.min(ALBUMS.purgesParPassage, Math.max(0, budget.restant - 2) * 50);
  const vieilles = await c.db
    .prepare(`SELECT account_id, album_id, version, alea FROM album_versions WHERE etat <> 'courante' AND fin_le <= ? AND ${NON_GELE} ORDER BY fin_le LIMIT ?`)
    .bind(limite, purges)
    .all<VersionAPurger>();
  budget.restant -= Math.ceil(vieilles.results.length / 50);
  const versionsPurgees = await purgerVersions(c, vieilles.results);

  const albums =
    (
      await c.db
        .prepare(
          `DELETE FROM albums WHERE supprime_le IS NOT NULL AND ${NON_GELE}
           AND NOT EXISTS (SELECT 1 FROM album_versions v WHERE v.account_id = albums.account_id AND v.album_id = albums.album_id)`,
        )
        .run()
    ).meta.changes ?? 0;

  const libre = `refs_n = 0 AND ${NON_GELE} AND COALESCE(liberee_le, cree_le) <= ?2
    AND NOT EXISTS (SELECT 1 FROM envois e WHERE e.account_id = photos.account_id AND e.sha256 = photos.sha256)`;
  const candidates = await c.db
    .prepare(`SELECT account_id, sha256 FROM photos WHERE ${libre.replaceAll("?2", "?1")} LIMIT ?2`)
    .bind(limite, ALBUMS.ramassagesParPassage)
    .all<{ account_id: string; sha256: string }>();
  const parCompte = new Map<string, string[]>();
  for (const x of candidates.results) parCompte.set(x.account_id, [...(parCompte.get(x.account_id) ?? []), x.sha256]);
  let photos = 0;
  for (const [compte, shas] of parCompte) {
    if (budget.restant < 2) break;
    const cond = `account_id = ?1 AND sha256 IN (SELECT value FROM json_each(?3)) AND ${libre}`;
    const liste = JSON.stringify(shas);
    const r = await c.db.batch<{ sha256: string }>([
      c.db
        .prepare(`UPDATE accounts SET octets_utilises = MAX(0, octets_utilises - (SELECT COALESCE(SUM(taille), 0) FROM photos WHERE ${cond})) WHERE account_id = ?1`)
        .bind(compte, limite, liste),
      c.db.prepare(`DELETE FROM photos WHERE ${cond} RETURNING sha256`).bind(compte, limite, liste),
    ]);
    const parties = r[1]!.results.map((x) => x.sha256);
    if (parties.length === 0) continue;
    // Une photo renvoyée entre le batch et ici (nouvel envoi ou nouvelle
    // ligne) garde son objet.
    const revenues = await c.db
      .prepare(
        `SELECT j.value AS sha256 FROM json_each(?2) j WHERE EXISTS (SELECT 1 FROM photos p WHERE p.account_id = ?1 AND p.sha256 = j.value)
           OR EXISTS (SELECT 1 FROM envois e WHERE e.account_id = ?1 AND e.sha256 = j.value)`,
      )
      .bind(compte, JSON.stringify(parties))
      .all<{ sha256: string }>();
    const garder = new Set(revenues.results.map((x) => x.sha256));
    const cles = parties.filter((x) => !garder.has(x)).map((x) => cleFinale(compte, x));
    budget.restant -= 1;
    await c.stockage.supprimer(cles);
    photos += parties.length;
  }
  return { versions: versionsPurgees, albums, photos };
}
