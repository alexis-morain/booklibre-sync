// Y30 : la liste blanche des signatures, alignée sur les formats du moteur.

import { describe, expect, it } from "vitest";
import { formatDe } from "../src/signatures";

const t = (s: string) => [...s].map((c) => c.charCodeAt(0));
/** Une tête de 64 octets : la signature, puis des zéros. */
const tete = (o: number[]) => {
  const x = new Uint8Array(64);
  x.set(o);
  return x;
};
/** Une boîte `ftyp` : marque majeure, version, marques compatibles. */
const ftyp = (majeure: string, compatibles: string[]) => {
  const corps = [...t("ftyp"), ...t(majeure), 0, 0, 0, 0, ...compatibles.flatMap(t)];
  const n = corps.length + 4;
  return tete([0, 0, 0, n, ...corps]);
};

describe("Y30 : les formats lus par le moteur passent", () => {
  const admis: [string, Uint8Array, string][] = [
    ["JPEG", tete([0xff, 0xd8, 0xff, 0xe1]), "jpeg"],
    ["PNG", tete([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), "png"],
    ["HEIC d'iPhone", ftyp("heic", ["mif1", "heic"]), "heif"],
    ["HEIF générique à marque HEVC", ftyp("mif1", ["mif1", "heic"]), "heif"],
    ["HEIF séquence", ftyp("msf1", ["msf1", "hevc"]), "heif"],
    ["CR3", ftyp("crx ", ["crx ", "isom"]), "cr3"],
    ["TIFF petit boutiste (CR2, NEF, ARW, DNG…)", tete([...t("II*"), 0, 8, 0, 0, 0, ...t("CR")]), "tiff"],
    ["TIFF grand boutiste (NEF anciens, PEF…)", tete([...t("MM"), 0, 0x2a]), "tiff"],
    ["ORF", tete(t("IIRO")), "orf"],
    ["ORF (IIRS)", tete(t("IIRS")), "orf"],
    ["RW2", tete([...t("IIU"), 0]), "rw2"],
    ["RAF", tete(t("FUJIFILMCCD-RAW 0201")), "raf"],
    ["CRW", tete([...t("II"), 0x1a, 0, 0, 0, ...t("HEAPCCDR")]), "crw"],
  ];
  for (const [nom, octets, format] of admis) it(nom, () => expect(formatDe(octets)).toBe(format));
});

describe("Y30 : le reste ne passe pas", () => {
  const refuses: [string, Uint8Array][] = [
    ["PDF", tete(t("%PDF-1.7"))],
    ["zip", tete([0x50, 0x4b, 0x03, 0x04])],
    ["AVIF", ftyp("avif", ["avif", "mif1", "miaf"])],
    ["mif1 sans marque HEVC (AVIF)", ftyp("mif1", ["mif1", "avif"])],
    ["MP4", ftyp("isom", ["isom", "iso2", "mp41"])],
    ["MOV", ftyp("qt  ", ["qt  "])],
    ["GIF", tete(t("GIF89a"))],
    ["WebP", tete([...t("RIFF"), 0, 0, 0, 0, ...t("WEBP")])],
    ["ELF", tete([0x7f, ...t("ELF")])],
    ["Mach-O", tete([0xcf, 0xfa, 0xed, 0xfe])],
    ["HTML", tete(t("<!doctype html>"))],
    ["vide", new Uint8Array(0)],
    ["JPEG tronqué à deux octets", new Uint8Array([0xff, 0xd8])],
    ["TIFF trop court pour juger", new Uint8Array(t("II*\u0000"))],
    ["zéros", tete([])],
  ];
  for (const [nom, octets] of refuses) it(nom, () => expect(formatDe(octets)).toBeNull());
});
