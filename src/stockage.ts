// Le bucket des photos (Y25 à Y28). Les URL présignées et la copie vers la
// clé finale passent par l'API S3 (`aws4fetch`, jeton R2 limité au bucket),
// comme le relais (`booklibre-relais/src/stockage.ts`) ; la lecture, la liste
// et la suppression passent par la liaison. Le Worker n'est sur le chemin des
// octets qu'au `commit`, pour les relire et les vérifier.

import { AwsClient } from "aws4fetch";
import { PHOTOS, type ConfigR2 } from "./config";

export const FORME_SHA256 = /^[0-9a-f]{64}$/;
export const FORME_ENVOI = /^[0-9a-f]{32}$/;
const FORME_COMPTE = /^[0-9a-f]{32}$/;

/** Les clés ne se construisent qu'ici, depuis des identifiants déjà passés
 *  à leur motif (Y27) : aucune ne vient du client telle quelle. */
export function cleFinale(accountId: string, sha256: string): string {
  if (!FORME_COMPTE.test(accountId) || !FORME_SHA256.test(sha256)) throw new Error("clé finale mal formée");
  return `a/${accountId}/p/${sha256}`;
}
export function cleProvisoire(accountId: string, uploadId: string): string {
  if (!FORME_COMPTE.test(accountId) || !FORME_ENVOI.test(uploadId)) throw new Error("clé provisoire mal formée");
  return `u/${accountId}/${uploadId}`;
}
/** L'`album_id` du schéma 7 : un UUID v4 en minuscules. */
export const FORME_ALBUM = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/** Une version d'album, immuable : son numéro et un aléa, pour qu'une écriture
 *  qui perd ne touche jamais l'objet de celle qui gagne (Y39). */
export function cleAlbum(accountId: string, albumId: string, version: number, alea: string): string {
  if (!FORME_COMPTE.test(accountId) || !FORME_ALBUM.test(albumId) || !Number.isSafeInteger(version) || version < 1 || !FORME_ENVOI.test(alea)) {
    throw new Error("clé d'album mal formée");
  }
  return `a/${accountId}/alb/${albumId}/${version}-${alea}.json`;
}
export function prefixeCompte(accountId: string): [string, string] {
  if (!FORME_COMPTE.test(accountId)) throw new Error("compte mal formé");
  return [`a/${accountId}/`, `u/${accountId}/`];
}

export type IssueCopie = "ok" | "precondition" | "absent" | "erreur";

export interface Televersement {
  url: string;
  /** Les en-têtes que le PUT doit porter tels quels : ils sont signés. */
  entetes: Record<string, string>;
}

export interface ObjetListe {
  cle: string;
  octets: number;
  depose: Date;
}

export interface Stockage {
  urlPut(cle: string, octets: number): Promise<Televersement>;
  urlGet(cle: string): Promise<string>;
  lire(cle: string): Promise<R2ObjectBody | null>;
  /** Dépose des octets par la liaison (les versions d'album). */
  ecrire(cle: string, octets: Uint8Array): Promise<void>;
  /** Copie côté serveur, seulement si la source a encore cet ETag. */
  copier(source: string, destination: string, etag: string): Promise<IssueCopie>;
  supprimer(cles: string[]): Promise<void>;
  lister(prefixe: string, curseur?: string): Promise<{ objets: ObjetListe[]; curseur: string | null }>;
}

/** L'hôte S3 du bucket : la juridiction `eu` a le sien. */
export function origineS3(r2: ConfigR2): string {
  return `https://${r2.accountId}.eu.r2.cloudflarestorage.com`;
}

export function creerStockage(binding: R2Bucket, r2: ConfigR2, transport: typeof fetch = fetch): Stockage {
  const aws = new AwsClient({ accessKeyId: r2.accessKeyId, secretAccessKey: r2.secretAccessKey, service: "s3", region: "auto" });
  const urlObjet = (cle: string) => `${origineS3(r2)}/${r2.bucket}/${cle}`;

  async function presigner(cle: string, methode: string, duree: number, entetes: Record<string, string>): Promise<string> {
    const u = new URL(urlObjet(cle));
    u.searchParams.set("X-Amz-Expires", String(duree));
    // `allHeaders` : aws4fetch tient `content-length` pour insignable et
    // l'écarterait sans lui. Seuls les en-têtes posés ici sont signés.
    const signee = await aws.sign(new Request(u.toString(), { method: methode, headers: entetes }), {
      aws: { signQuery: true, allHeaders: true },
    });
    return signee.url;
  }

  return {
    async urlPut(cle, octets) {
      // Y28 : la taille et le type sont signés. Ce que R2 en applique se
      // mesure au sandbox (`scripts/mesure-presigne.mjs`) ; le `commit` ne
      // s'y fie pas et revérifie tout.
      const entetes = { "content-length": String(octets), "content-type": "application/octet-stream" };
      return { url: await presigner(cle, "PUT", PHOTOS.urlPutS, entetes), entetes };
    },
    urlGet: (cle) => presigner(cle, "GET", PHOTOS.urlGetS, {}),
    lire: (cle) => binding.get(cle),
    async ecrire(cle, octets) {
      await binding.put(cle, octets, { httpMetadata: { contentType: "application/json" } });
    },
    async copier(source, destination, etag) {
      let r: Response;
      try {
        const req = await aws.sign(
          new Request(urlObjet(destination), {
            method: "PUT",
            headers: { "x-amz-copy-source": `/${r2.bucket}/${source}`, "x-amz-copy-source-if-match": `"${etag}"` },
          }),
        );
        r = await transport(req);
      } catch {
        return "erreur";
      }
      const corps = await r.text().catch(() => "");
      if (r.status === 412) return "precondition";
      if (r.status === 404) return "absent";
      // S3 peut rendre 200 avec une erreur dans le corps d'une copie.
      if (r.status === 200 && corps.includes("<CopyObjectResult") && !corps.includes("<Error")) return "ok";
      return "erreur";
    },
    async supprimer(cles) {
      // R2 supprime 1 000 clés au plus par appel.
      for (let i = 0; i < cles.length; i += 1000) await binding.delete(cles.slice(i, i + 1000));
    },
    async lister(prefixe, curseur) {
      const r = await binding.list({ prefix: prefixe, limit: 1000, ...(curseur ? { cursor: curseur } : {}) });
      return {
        objets: r.objects.map((o) => ({ cle: o.key, octets: o.size, depose: o.uploaded })),
        curseur: r.truncated ? r.cursor : null,
      };
    },
  };
}
