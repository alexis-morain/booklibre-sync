// La liste blanche des signatures de fichier (Y30), alignée sur ce que lit le
// moteur de Booklibre. Relevé le 22/12 dans `booklibre` à `8a98412` :
//
// - `crates/booklibre-core/src/scan.rs` : `SUPPORTED = ["jpg", "jpeg", "png"]`,
//   `HEIC = ["heic", "heif"]` ;
// - `crates/booklibre-core/src/heic.rs` : la liste fermée des RAW,
//   `RAW = ["cr2", "cr3", "crw", "nef", "nrw", "arw", "dng", "raf", "orf",
//   "rw2", "pef", "3fr", "fff"]`, lus par le décodeur du système (ImageIO) ;
// - les signatures relevées sur les huit RAW de référence
//   (`docs/mesures/2026-09-03-le-raw.json`, `signatures`) : ORF `IIRO`,
//   RW2 `IIU\0`, RAF `FUJIFILM`, CR3 `ftyp crx`.
//
// Le moteur choisit par l'extension ; le serveur ne voit que des octets, et
// reconnaît le conteneur de chaque extension admise. Limite connue : CR2, NEF,
// NRW, ARW, DNG, PEF, 3FR et FFF sont des TIFF ; un TIFF quelconque passe donc
// aussi (même conteneur, rien de plus à lire sans décoder). Un PDF, un zip, un
// AVIF, une vidéo ou un exécutable ne passent pas.

export type Format = "jpeg" | "png" | "heif" | "cr3" | "tiff" | "orf" | "rw2" | "raf" | "crw";

/** Les octets de tête à lire pour décider. */
export const OCTETS_DE_TETE = 64;

const ascii = (t: Uint8Array, debut: number, n: number) => String.fromCharCode(...t.subarray(debut, debut + n));
const commence = (t: Uint8Array, octets: readonly number[]) => t.length >= octets.length && octets.every((o, i) => t[i] === o);

/** Les marques HEIF d'une photo fixe (ISO/IEC 23008-12) ; `mif1` et `msf1`
 *  sont génériques (AVIF les porte aussi) : elles ne suffisent qu'avec une
 *  marque HEVC parmi les compatibles. */
const MARQUES_HEVC = new Set(["heic", "heix", "heim", "heis", "hevc", "hevx", "hevm", "hevs"]);
const MARQUES_GENERIQUES = new Set(["mif1", "msf1"]);

function formatIsoBmff(t: Uint8Array): Format | null {
  if (t.length < 16 || ascii(t, 4, 4) !== "ftyp") return null;
  const majeure = ascii(t, 8, 4);
  if (majeure === "crx ") return "cr3";
  if (MARQUES_HEVC.has(majeure)) return "heif";
  if (!MARQUES_GENERIQUES.has(majeure)) return null;
  // Les marques compatibles suivent la version mineure, jusqu'à la fin de la boîte.
  const taille = ((t[0]! << 24) | (t[1]! << 16) | (t[2]! << 8) | t[3]!) >>> 0;
  const fin = Math.min(taille, t.length);
  for (let i = 16; i + 4 <= fin; i += 4) if (MARQUES_HEVC.has(ascii(t, i, 4))) return "heif";
  return null;
}

/** Le format reconnu à ces octets de tête, ou null. */
export function formatDe(t: Uint8Array): Format | null {
  if (commence(t, [0xff, 0xd8, 0xff])) return "jpeg";
  if (commence(t, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  const iso = formatIsoBmff(t);
  if (iso) return iso;
  if (t.length < 16) return null;
  const tete4 = ascii(t, 0, 4);
  // TIFF petit et grand boutiste : CR2, NEF, NRW, ARW, DNG, PEF, 3FR, FFF.
  if (tete4 === "II*\u0000" || tete4 === "MM\u0000*") return "tiff";
  if (tete4 === "IIRO" || tete4 === "IIRS" || tete4 === "MMOR") return "orf";
  if (tete4 === "IIU\u0000") return "rw2";
  if (ascii(t, 0, 15) === "FUJIFILMCCD-RAW") return "raf";
  if (commence(t, [0x49, 0x49, 0x1a, 0x00, 0x00, 0x00]) && ascii(t, 6, 8) === "HEAPCCDR") return "crw";
  return null;
}
