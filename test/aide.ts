// Les outils des tests : un faux binding `send_email` qui relève ses envois,
// une horloge réglable, un journal relu, et l'appel d'une route.

import { env } from "cloudflare:test";
import type { Env } from "../src/config";
import { passageDuJour, passageDuQuart } from "../src/crons";
import { traiter } from "../src/routes";

export interface Envoye {
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
}

/** Une fausse liaison `send_email` : elle garde ce qu'on lui envoie. */
export function fauxEmail(echoue = false): SendEmail & { envoyes: Envoye[] } {
  const envoyes: Envoye[] = [];
  return {
    envoyes,
    send: async (m: unknown) => {
      if (echoue) throw Object.assign(new Error("refus simulé"), { code: "E_DAILY_LIMIT_EXCEEDED" });
      envoyes.push(m as Envoye);
      return { messageId: `faux-${envoyes.length}` };
    },
  } as unknown as SendEmail & { envoyes: Envoye[] };
}

export const TABLES = ["liens_garde", "sessions", "challenges", "envois", "album_versions", "albums", "photos", "accounts", "compteurs", "suppressions", "alertes"];

/** Vide la base et le bucket local. */
export async function viderBase(): Promise<void> {
  await env.DB.batch(TABLES.map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
  for (;;) {
    const l = await env.PHOTOS!.list({ limit: 1000 });
    if (l.objects.length === 0) break;
    await env.PHOTOS!.delete(l.objects.map((o) => o.key));
  }
}

/** Le faux S3 : miniflare n'a que la liaison R2. Il ne sait que la copie
 *  (`x-amz-copy-source`, `x-amz-copy-source-if-match`), sur la liaison, et
 *  exige une requête signée vers l'hôte `eu` du bucket du sandbox. */
export interface FauxS3 {
  transport: typeof fetch;
  copies: number;
  /** Rend cette réponse au lieu de copier. */
  panne: number | null;
  /** Appelé juste avant la copie (pour glisser un PUT concurrent). */
  avant: (() => Promise<void>) | null;
}

export function fauxS3(bucket: R2Bucket): FauxS3 {
  const f: FauxS3 = {
    copies: 0,
    panne: null,
    avant: null,
    transport: async (input, init) => {
      const req = input instanceof Request ? input : new Request(input, init);
      const u = new URL(req.url);
      if (!req.headers.get("authorization")?.startsWith("AWS4-HMAC-SHA256 ")) return new Response("", { status: 403 });
      if (u.hostname !== `${env.R2_ACCOUNT_ID}.eu.r2.cloudflarestorage.com`) return new Response("", { status: 403 });
      const [, nom, ...reste] = u.pathname.split("/");
      const source = req.headers.get("x-amz-copy-source");
      if (nom !== env.R2_BUCKET || req.method !== "PUT" || !source?.startsWith(`/${nom}/`)) return new Response("", { status: 400 });
      if (f.avant) await f.avant();
      if (f.panne !== null) return new Response("<Error><Code>InternalError</Code></Error>", { status: f.panne });
      const o = await bucket.get(source.slice(nom!.length + 2));
      if (!o) return new Response("<Error><Code>NoSuchKey</Code></Error>", { status: 404 });
      if (req.headers.get("x-amz-copy-source-if-match") !== `"${o.etag}"`) {
        await o.body.cancel();
        return new Response("<Error><Code>PreconditionFailed</Code></Error>", { status: 412 });
      }
      await bucket.put(reste.join("/"), await o.arrayBuffer());
      f.copies++;
      return new Response("<CopyObjectResult><ETag>&quot;x&quot;</ETag></CopyObjectResult>", { status: 200 });
    },
  };
  return f;
}

export interface Banc {
  env: Env;
  email: SendEmail & { envoyes: Envoye[] };
  journal: string[];
  /** L'heure de la prochaine requête ; avance à la main. */
  horloge: { maintenant: Date };
  appel: (methode: string, chemin: string, corps?: unknown, entetes?: Record<string, string>) => Promise<Response>;
  /** Attend le travail laissé à `ctx.waitUntil`. */
  regler: () => Promise<void>;
  cron: () => Promise<void>;
  /** Le cron des 15 minutes. */
  quart: () => Promise<void>;
  s3: FauxS3;
  /** Le dernier code envoyé à cette adresse, lu dans l'e-mail. */
  dernierCode: (a: string) => string;
}

export function banc(surcharge: Partial<Record<keyof Env, unknown>> = {}, emailBinding = fauxEmail()): Banc {
  const journal: string[] = [];
  const attentes: Promise<unknown>[] = [];
  const horloge = { maintenant: new Date("2026-12-22T10:00:00.000Z") };
  const e = { ...env, EMAIL: emailBinding, ...surcharge } as Env;
  const s3 = fauxS3(env.PHOTOS!);
  const deps = {
    maintenant: () => new Date(horloge.maintenant),
    journal: (l: string) => void journal.push(l),
    attendre: (p: Promise<unknown>) => void attentes.push(p),
    transportR2: s3.transport,
  };
  const b: Banc = {
    env: e,
    email: emailBinding,
    journal,
    horloge,
    appel: async (methode, chemin, corps, entetes = {}) => {
      const init: RequestInit = { method: methode, headers: { "cf-connecting-ip": "203.0.113.7", ...entetes } };
      if (corps !== undefined) {
        init.body = typeof corps === "string" ? corps : JSON.stringify(corps);
        (init.headers as Record<string, string>)["content-type"] ??= "application/json";
      }
      const r = await traiter(new Request(`https://sync.test${chemin}`, init), e, deps);
      await b.regler();
      return r;
    },
    regler: async () => {
      while (attentes.length) await attentes.shift();
    },
    cron: async () => {
      await passageDuJour(e, deps);
      await b.regler();
    },
    quart: async () => {
      await passageDuQuart(e, deps);
      await b.regler();
    },
    s3,
    dernierCode: (a) => {
      const m = [...emailBinding.envoyes].reverse().find((x) => x.to === a);
      const code = m?.text.match(/\b(\d{6})\b/)?.[1];
      if (!code) throw new Error("aucun code envoyé à cette adresse");
      return code;
    },
  };
  return b;
}

export const APPAREIL = { device_name: "Mac d'essai", platform: "macos", accept_terms: "2026-12-23", lang: "fr" };

/** Une connexion complète : start, code lu dans l'e-mail, verify. Rend le jeton. */
export async function connecter(b: Banc, a: string, appareil: Record<string, string> = APPAREIL, ip = "203.0.113.7"): Promise<string> {
  const s = await b.appel("POST", "/v1/auth/start", { email: a }, { "cf-connecting-ip": ip });
  if (s.status !== 202) throw new Error(`start : ${s.status}`);
  const { challenge_id } = (await s.json()) as { challenge_id: string };
  const v = await b.appel("POST", "/v1/auth/verify", { challenge_id, code: b.dernierCode(a), ...appareil }, { "cf-connecting-ip": ip });
  if (v.status !== 200) throw new Error(`verify : ${v.status}`);
  return ((await v.json()) as { token: string }).token;
}

export function porteur(jeton: string): Record<string, string> {
  return { authorization: `Bearer ${jeton}` };
}

/** Avance l'horloge de tant de secondes. */
export function avancer(b: Banc, secondes: number): void {
  b.horloge.maintenant = new Date(b.horloge.maintenant.getTime() + secondes * 1000);
}

/** Des octets de photo : une signature de format, puis du bruit déterministe.
 *  Le serveur ne décode rien : seule la tête compte (Y30). */
export function octets(n: number, graine: number, tete: readonly number[] = [0xff, 0xd8, 0xff, 0xe0]): Uint8Array {
  const o = new Uint8Array(n);
  let x = (graine * 2654435761) >>> 0 || 1;
  for (let i = 0; i < n; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    o[i] = x & 0xff;
  }
  o.set(tete.slice(0, n));
  return o;
}

export async function empreinte(o: Uint8Array): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", o))].map((x) => x.toString(16).padStart(2, "0")).join("");
}

export interface Annonce {
  sha256: string;
  state: "present" | "upload";
  upload_id?: string;
  url?: string;
  headers?: Record<string, string>;
  expires_at?: string;
}

/** Le PUT présigné du client, simulé : l'URL est relue (hôte, bucket, durée,
 *  en-têtes signés), puis les octets vont dans le bucket local à la clé
 *  qu'elle désigne. */
export async function deposer(a: Annonce, corps: Uint8Array): Promise<string> {
  const u = new URL(a.url!);
  if (u.hostname !== `${env.R2_ACCOUNT_ID}.eu.r2.cloudflarestorage.com`) throw new Error("hôte");
  if (u.searchParams.get("X-Amz-Expires") !== "1800") throw new Error("durée");
  if (u.searchParams.get("X-Amz-SignedHeaders") !== "content-length;content-type;host") throw new Error("en-têtes signés");
  const [, nom, ...reste] = u.pathname.split("/");
  if (nom !== env.R2_BUCKET) throw new Error("bucket");
  const cle = reste.join("/");
  await env.PHOTOS!.put(cle, corps);
  return cle;
}

/** Un compte et son jeton, prêt pour les photos. */
export async function compteAvecPhotos(b: Banc, a = "a@exemple.fr", ip = "203.0.113.7"): Promise<{ jeton: string; id: string }> {
  const jeton = await connecter(b, a, APPAREIL, ip);
  const id = (await env.DB.prepare("SELECT account_id FROM accounts WHERE email = ?").bind(a).first<string>("account_id"))!;
  return { jeton, id };
}

export async function annoncer(b: Banc, jeton: string, photos: { sha256: string; size: number }[]): Promise<Response> {
  return b.appel("POST", "/v1/photos/begin", { photos }, porteur(jeton));
}

/** begin, PUT, commit d'une liste de corps ; rend les issues du commit. */
export async function monter(b: Banc, jeton: string, corps: Uint8Array[]): Promise<{ upload_id: string; state: string; reason?: string; sha256?: string }[]> {
  const items = await Promise.all(corps.map(async (o) => ({ sha256: await empreinte(o), size: o.byteLength })));
  const r = await annoncer(b, jeton, items);
  if (r.status !== 200) throw new Error(`begin : ${r.status} ${await r.text()}`);
  const { photos } = (await r.json()) as { photos: Annonce[] };
  const ids: string[] = [];
  for (let i = 0; i < photos.length; i++) {
    if (photos[i]!.state !== "upload") continue;
    await deposer(photos[i]!, corps[i]!);
    ids.push(photos[i]!.upload_id!);
  }
  if (ids.length === 0) return [];
  const c = await b.appel("POST", "/v1/photos/commit", { upload_ids: ids }, porteur(jeton));
  if (c.status !== 200) throw new Error(`commit : ${c.status}`);
  return ((await c.json()) as { results: { upload_id: string; state: string }[] }).results;
}

/** Un `album_id` de schéma 7 (UUID v4). */
export const ALBUM_ID = "6f1c2b3a-1d2e-4f5a-8b6c-7d8e9f0a1b2c";

/** Une enveloppe `{ schema, refs, album }` qui cite ces photos. */
export function enveloppe(refs: string[], album: Record<string, unknown> = {}, id = ALBUM_ID): { schema: number; refs: string[]; album: Record<string, unknown> } {
  return {
    schema: 8,
    refs,
    album: {
      version: 8,
      album_id: id,
      title: "Corse, juin 2026",
      trim_mm: { w: 210, h: 210 },
      bleed_mm: 3,
      spreads: [{ layout: "p1", slots: refs.map((_, i) => ({ src: `photos/p${i}.jpg`, caption: "Q: où ? Ajaccio, 1/2" })) }],
      photos: Object.fromEntries(refs.map((r, i) => [`photos/p${i}.jpg`, r])),
      ...album,
    },
  };
}

/** Un PUT d'album : `creer` pose `If-None-Match: *`, un nombre `If-Match`. */
export async function poserAlbum(b: Banc, jeton: string, env: unknown, pre: "creer" | number | null, id = ALBUM_ID): Promise<Response> {
  const entetes: Record<string, string> = { ...porteur(jeton) };
  if (pre === "creer") entetes["if-none-match"] = "*";
  else if (pre !== null) entetes["if-match"] = `"${pre}"`;
  return b.appel("PUT", `/v1/albums/${id}`, env, entetes);
}

/** Des photos prêtes du compte : leurs empreintes. */
export async function photosPretes(b: Banc, jeton: string, n: number, graine = 1): Promise<string[]> {
  const corps = Array.from({ length: n }, (_, i) => octets(2000 + i, graine * 1000 + i));
  const r = await monter(b, jeton, corps);
  if (r.some((x) => x.state !== "ready")) throw new Error("photos pas prêtes");
  return Promise.all(corps.map(empreinte));
}
