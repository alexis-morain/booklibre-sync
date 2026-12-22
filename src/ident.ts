// Les identifiants, les codes, les jetons et les empreintes : WebCrypto seul
// (décision §2 de la note S-s0, pas de dépendance).

const encodeur = new TextEncoder();

export function base64url(octets: Uint8Array): string {
  let s = "";
  for (const o of octets) s += String.fromCharCode(o);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function hex(octets: ArrayBuffer | Uint8Array): string {
  return [...(octets instanceof Uint8Array ? octets : new Uint8Array(octets))].map((o) => o.toString(16).padStart(2, "0")).join("");
}

function depuisHex(h: string): Uint8Array {
  const o = new Uint8Array(h.length / 2);
  for (let i = 0; i < o.length; i++) o[i] = parseInt(h.slice(2 * i, 2 * i + 2), 16);
  return o;
}

/** Un `account_id` : 128 bits d'aléa en hexadécimal minuscule. */
export function compteNeuf(): string {
  return hex(crypto.getRandomValues(new Uint8Array(16)));
}

/** Un `challenge_id` : 128 bits d'aléa en base64url, 22 caractères. */
export function defiNeuf(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(16)));
}

export const FORME_DEFI = /^[A-Za-z0-9_-]{22}$/;
export const FORME_CODE = /^[0-9]{6}$/;

/** Un code à six chiffres, uniforme sur 000000–999999 (Y8) : tirage par
 *  rejet sur 32 bits, jamais un modulo biaisé. */
export function codeNeuf(): string {
  const borne = Math.floor(0x1_0000_0000 / 1_000_000) * 1_000_000;
  for (;;) {
    const x = crypto.getRandomValues(new Uint32Array(1))[0]!;
    if (x < borne) return String(x % 1_000_000).padStart(6, "0");
  }
}

export const PREFIXE_JETON = "bls1_";
/** Un jeton de session : `bls1_` et 256 bits d'aléa en base64url (Y15). */
export function jetonNeuf(): string {
  return PREFIXE_JETON + base64url(crypto.getRandomValues(new Uint8Array(32)));
}
export const FORME_JETON = /^bls1_[A-Za-z0-9_-]{43}$/;

/** Le jeton présenté dans `Authorization: Bearer`, ou null. Jamais lu
 *  ailleurs : ni cookie, ni URL (Y15). */
export function jetonPresente(req: Request): string | null {
  const m = req.headers.get("authorization")?.match(/^Bearer (\S+)$/);
  return m && FORME_JETON.test(m[1]!) ? m[1]! : null;
}

export async function sha256Hex(texte: string): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", encodeur.encode(texte)));
}

async function cleHmac(cle: Uint8Array | string): Promise<CryptoKey> {
  const brute = typeof cle === "string" ? encodeur.encode(cle) : cle;
  return crypto.subtle.importKey("raw", brute, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}

export async function hmac(cle: Uint8Array | string, message: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.sign("HMAC", await cleHmac(cle), encodeur.encode(message)));
}

/** Une sous-clé du poivre, étiquetée : le code, les compteurs du jour et la
 *  trace des comptes effacés ne partagent jamais la même clé. */
export function sousCle(poivre: string, etiquette: string): Promise<Uint8Array> {
  return hmac(poivre, `booklibre-sync/${etiquette}`);
}

/** Le HMAC d'un code (Y11) : `challenge_id ‖ email ‖ code`. L'identifiant a
 *  22 caractères et le code 6 : la concaténation est sans ambiguïté. */
export async function hmacCode(poivre: string, defi: string, email: string, code: string): Promise<string> {
  return hex(await hmac(await sousCle(poivre, "code"), `${defi}|${email}|${code}`));
}

/** Compare deux empreintes hexadécimales de 64 caractères en temps constant.
 *  Une empreinte mal formée vaut zéro, après le même travail. */
export function egauxEnTempsConstant(a: string, b: string): boolean {
  const ok = /^[0-9a-f]{64}$/.test(a) && /^[0-9a-f]{64}$/.test(b);
  const x = depuisHex(ok ? a : "0".repeat(64));
  const y = depuisHex(ok ? b : "f".repeat(64));
  return crypto.subtle.timingSafeEqual(x, y) && ok;
}

/** L'IP telle que les compteurs la comptent : une IPv4 telle quelle, une
 *  IPv6 ramenée à son /64 (Y9). Un texte qui n'est ni l'une ni l'autre reste
 *  tel quel. Repris du relais (`ident.ts`). */
export function ipComptee(ip: string): string {
  if (!ip.includes(":")) return ip;
  const groupes = groupesIpv6(ip.toLowerCase());
  if (!groupes) return ip;
  return `${groupes.slice(0, 4).map((g) => g.padStart(4, "0")).join(":")}::/64`;
}

function groupesIpv6(ip: string): string[] | null {
  let texte = ip;
  const v4 = texte.match(/^(.*:)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const o = v4.slice(2).map(Number);
    if (o.some((x) => x > 255)) return null;
    texte = `${v4[1]}${((o[0]! << 8) | o[1]!).toString(16)}:${((o[2]! << 8) | o[3]!).toString(16)}`;
  }
  const moities = texte.split("::");
  if (moities.length > 2) return null;
  const lire = (m: string) => (m === "" ? [] : m.split(":"));
  const avant = lire(moities[0]!);
  const apres = moities.length === 2 ? lire(moities[1]!) : [];
  const manquants = 8 - avant.length - apres.length;
  if (moities.length === 2 ? manquants < 1 : manquants !== 0) return null;
  const tous = [...avant, ...Array<string>(moities.length === 2 ? manquants : 0).fill("0"), ...apres];
  return tous.every((g) => /^[0-9a-f]{1,4}$/.test(g)) ? tous : null;
}

/** La clé d'un compteur : HMAC salé du jour (Y9). Le sel dérive du poivre et
 *  du jour UTC : un sel tiré du seul jour se retrouverait en parcourant les
 *  IPv4. Ni IP ni e-mail n'entre en clair dans `compteurs`. */
export async function cleDuJour(poivre: string, jour: string, quoi: string): Promise<string> {
  const sel = await sousCle(poivre, `jour/${jour}`);
  return hex(await hmac(sel, quoi));
}

/** La trace d'un compte effacé : HMAC de son identifiant, clé fixe. */
export async function traceSuppression(poivre: string, accountId: string): Promise<string> {
  return hex(await hmac(await sousCle(poivre, "suppressions"), accountId));
}
