// Les e-mails du cycle de vie à six mois (Y46, Y64), d'après les maquettes
// 9g et 9j : rappel à J-30, dernier rappel à J-7, puis « copie effacée ».
// Envoyés par `src/cycle.ts`, avec le lien « Garder ma copie » (Y64 : une page
// qui demande un clic, jamais un GET qui agit).

import type { Langue } from "../entrees";
import { bouton, dateCourte, dateHtml, dateLongue, echapper, lignes, nettoyer, page, para } from "./gabarit";

export interface AlbumRappel {
  titre: string;
  photos: number;
  octets: number;
}

export type Rappel =
  | {
      genre: "rappel_j30";
      /** La dernière synchronisation (ISO). */
      depuis: string;
      /** Le jour de l'effacement (ISO). */
      echeance: string;
      /** Le jour du dernier rappel, J-7 (ISO). */
      dernierRappel: string;
      /** La page « Garder ma copie ». */
      lien: string;
      albums?: AlbumRappel[];
    }
  | { genre: "rappel_j7"; echeance: string; lien: string; albums?: AlbumRappel[] }
  | {
      genre: "copie_effacee";
      /** Le jour où le compte vidé sera supprimé sans connexion d'ici là (Y52). */
      compteSupprimeLe: string;
    };

/** Le lien du bouton : https, sans espace ni guillemet ni caractère hors
 *  ASCII imprimable. Un lien qui ne passe pas fait échouer le rendu (et
 *  `envoyer` le journalise), plutôt que de partir de travers. */
export function lienValide(lien: string): string {
  if (!/^https:\/\/[a-z0-9.-]+(?::\d{1,5})?\/[!#$%&()*+,\-./0-9:;=?@A-Z_a-z~]*$/.test(lien) || lien.length > 512) {
    throw new Error("lien de rappel invalide");
  }
  return lien;
}

function nombre(n: number, langue: Langue): string {
  const s = String(Math.max(0, Math.trunc(n)));
  return s.replace(/\B(?=(\d{3})+(?!\d))/g, langue === "fr" ? " " : ",");
}

function taille(octets: number, langue: Langue): string {
  const go = octets / 1e9;
  const [v, u] = go >= 0.1 ? [go.toFixed(1), langue === "fr" ? "Go" : "GB"] : [Math.max(1, Math.round(octets / 1e6)).toString(), langue === "fr" ? "Mo" : "MB"];
  return `${langue === "fr" ? v.replace(".", ",") : v} ${u}`;
}

function photos(n: number, langue: Langue): string {
  return `${nombre(n, langue)} photo${n > 1 ? "s" : ""}`;
}

/** La liste des albums en texte brut. */
function albumsTexte(albums: AlbumRappel[] | undefined, langue: Langue): string {
  if (!albums?.length) return "";
  return albums.map((a) => `    ${nettoyer(a.titre)} : ${photos(a.photos, langue)}, ${taille(a.octets, langue)}\n`).join("") + "\n";
}

function albumsHtml(albums: AlbumRappel[] | undefined, langue: Langue): string {
  if (!albums?.length) return "";
  return lignes(albums.map((a) => ({ gauche: echapper(a.titre), droite: `${photos(a.photos, langue)}, ${taille(a.octets, langue)}` })));
}

export function redigerRappel(r: Rappel, langue: Langue): { subject: string; text: string; html: string } {
  return langue === "en" ? anglais(r) : francais(r);
}

function francais(r: Rappel): { subject: string; text: string; html: string } {
  const L: Langue = "fr";
  const pourquoi = "Vous recevez ce message parce que votre compte Booklibre garde une copie de vos albums sur nos serveurs.";
  switch (r.genre) {
    case "rappel_j30": {
      const lien = lienValide(r.lien);
      const subject = `Vos albums quitteront nos serveurs le ${dateCourte(r.echeance, L)}`;
      const liste = r.albums?.length ? " :" : ".";
      return {
        subject,
        text:
          `Bonjour,\n\n` +
          `Aucun de vos appareils ne s'est synchronisé depuis le ${dateLongue(r.depuis, L)}. Comme prévu, la copie gardée ` +
          `sur nos serveurs s'effacera le ${dateLongue(r.echeance, L)}${liste}\n\n` +
          albumsTexte(r.albums, L) +
          `Ce qui est sur votre iPhone, votre Mac ou votre PC ne bouge pas. Seule la copie sur nos serveurs part.\n\n` +
          `Pour la garder 6 mois de plus, ouvrez ce lien, puis confirmez d'un clic sur la page :\n\n    ${lien}\n\n` +
          `Il ne demande ni code ni mot de passe. Synchroniser un appareil depuis Booklibre suffit aussi ; l'app demandera sans doute de vous reconnecter.\n\n` +
          `Rien à faire si vous n'en voulez plus. Un dernier rappel partira le ${dateCourte(r.dernierRappel, L)}.\n\n` +
          `Booklibre\n`,
        html: page({
          langue: L,
          titre: echapper(subject),
          apercu: echapper(`Sans synchronisation d’ici là, la copie sur nos serveurs s’efface le ${dateHtml(r.echeance, L)}.`),
          corps:
            para("Bonjour,") +
            para(
              `Aucun de vos appareils ne s’est synchronisé depuis le ${dateHtml(r.depuis, L)}. Comme prévu, la copie gardée sur nos serveurs s’effacera le <strong>${dateHtml(r.echeance, L)}</strong>${liste === "." ? "." : "&nbsp;:"}`,
            ) +
            albumsHtml(r.albums, L) +
            para("<strong>Ce qui est sur votre iPhone, votre Mac ou votre PC ne bouge pas.</strong> Seule la copie sur nos serveurs part.") +
            bouton(lien, "Garder ma copie") +
            para(
              "Le bouton ouvre une page de booklibre.app où un clic confirme&nbsp;: la copie est alors gardée 6 mois de plus. Il ne demande ni code ni mot de passe. Synchroniser un appareil depuis Booklibre suffit aussi&nbsp;; l’app demandera sans doute de vous reconnecter.",
              true,
              "0 0 12px",
            ) +
            para(`Rien à faire si vous n’en voulez plus. Un dernier rappel partira le ${dateCourte(r.dernierRappel, L)}.`, true, "0"),
          pourquoi,
        }),
      };
    }
    case "rappel_j7": {
      const lien = lienValide(r.lien);
      const subject = "Dernier rappel : vos albums quittent nos serveurs dans 7 jours";
      const liste = r.albums?.length ? " :" : ".";
      return {
        subject,
        text:
          `Bonjour,\n\n` +
          `C'est le dernier rappel. Dans 7 jours, le ${dateLongue(r.echeance, L)}, la copie de vos albums s'effacera de nos serveurs${liste}\n\n` +
          albumsTexte(r.albums, L) +
          `Vos appareils gardent leurs albums. Si l'un d'eux se synchronise plus tard, la copie repartira sur nos serveurs : ` +
          `rien n'est perdu tant qu'un appareil les garde.\n\n` +
          `Pour garder la copie, ouvrez ce lien, puis confirmez d'un clic sur la page :\n\n    ${lien}\n\n` +
          `Aucun autre e-mail ne suivra.\n\n` +
          `Booklibre\n`,
        html: page({
          langue: L,
          titre: "Dernier rappel&nbsp;: vos albums quittent nos serveurs dans 7&nbsp;jours",
          apercu: echapper(`Le ${dateHtml(r.echeance, L)}, la copie de vos albums s’effacera de nos serveurs.`),
          corps:
            para("Bonjour,") +
            para(
              `C’est le dernier rappel. <strong>Dans 7 jours, le ${dateHtml(r.echeance, L)}</strong>, la copie de vos albums s’effacera de nos serveurs${liste === "." ? "." : "&nbsp;:"}`,
            ) +
            albumsHtml(r.albums, L) +
            para(
              "<strong>Vos appareils gardent leurs albums.</strong> Si l’un d’eux se synchronise plus tard, la copie repartira sur nos serveurs&nbsp;: rien n’est perdu tant qu’un appareil les garde.",
            ) +
            bouton(lien, "Garder ma copie") +
            para("Un clic sur la page qui s’ouvre confirme. Aucun autre e&#8209;mail ne suivra.", true, "0"),
          pourquoi,
        }),
      };
    }
    case "copie_effacee": {
      const subject = "La copie de vos albums a quitté nos serveurs";
      return {
        subject,
        text:
          `Bonjour,\n\n` +
          `Comme annoncé, la copie de vos albums gardée sur nos serveurs a été effacée : aucun de vos appareils ` +
          `ne s'était synchronisé depuis 6 mois.\n\n` +
          `Rien n'est perdu sur vos appareils : vos albums et leurs photos y sont toujours.\n\n` +
          `Si l'un d'eux se synchronise d'ici le ${dateLongue(r.compteSupprimeLe, L)}, il remettra la copie sur nos serveurs. ` +
          `Sinon, le compte lui-même sera supprimé ce jour-là ; il suffira d'en créer un nouveau pour synchroniser.\n\n` +
          `Booklibre\n`,
        html: page({
          langue: L,
          titre: echapper(subject),
          apercu: "Rien n’est perdu sur vos appareils.",
          corps:
            para("Bonjour,") +
            para(
              "Comme annoncé, la copie de vos albums gardée sur nos serveurs a été effacée&nbsp;: aucun de vos appareils ne s’était synchronisé depuis 6 mois.",
            ) +
            para("<strong>Rien n’est perdu sur vos appareils.</strong> Vos albums et leurs photos y sont toujours.") +
            para(
              `Si l’un d’eux se synchronise d’ici le ${dateHtml(r.compteSupprimeLe, L)}, il remettra la copie sur nos serveurs. Sinon, le compte lui-même sera supprimé ce jour-là&nbsp;; il suffira d’en créer un nouveau pour synchroniser.`,
              true,
              "0",
            ),
          pourquoi: "Vous recevez ce message parce que votre compte Booklibre gardait une copie de vos albums sur nos serveurs.",
        }),
      };
    }
  }
}

function anglais(r: Rappel): { subject: string; text: string; html: string } {
  const L: Langue = "en";
  const pourquoi = "You get this message because your Booklibre account keeps a copy of your albums on our servers.";
  switch (r.genre) {
    case "rappel_j30": {
      const lien = lienValide(r.lien);
      const subject = `Your albums will leave our servers on ${dateCourte(r.echeance, L)}`;
      const liste = r.albums?.length ? ":" : ".";
      return {
        subject,
        text:
          `Hello,\n\n` +
          `None of your devices has synced since ${dateLongue(r.depuis, L)}. As planned, the copy kept on our servers ` +
          `will be erased on ${dateLongue(r.echeance, L)}${liste}\n\n` +
          albumsTexte(r.albums, L) +
          `What is on your iPhone, your Mac or your PC does not move. Only the copy on our servers goes.\n\n` +
          `To keep it 6 more months, open this link, then confirm with one click on the page:\n\n    ${lien}\n\n` +
          `It asks for no code and no password. Syncing a device from Booklibre works too; the app will probably ask you to sign in again.\n\n` +
          `Nothing to do if you no longer want it. A last reminder will go out on ${dateCourte(r.dernierRappel, L)}.\n\n` +
          `Booklibre\n`,
        html: page({
          langue: L,
          titre: echapper(subject),
          apercu: echapper(`Without a sync by then, the copy on our servers is erased on ${dateHtml(r.echeance, L)}.`),
          corps:
            para("Hello,") +
            para(
              `None of your devices has synced since ${dateHtml(r.depuis, L)}. As planned, the copy kept on our servers will be erased on <strong>${dateHtml(r.echeance, L)}</strong>${liste}`,
            ) +
            albumsHtml(r.albums, L) +
            para("<strong>What is on your iPhone, your Mac or your PC does not move.</strong> Only the copy on our servers goes.") +
            bouton(lien, "Keep my copy") +
            para(
              "The button opens a page on booklibre.app where one click confirms: the copy is then kept 6 more months. It asks for no code and no password. Syncing a device from Booklibre works too; the app will probably ask you to sign in again.",
              true,
              "0 0 12px",
            ) +
            para(`Nothing to do if you no longer want it. A last reminder will go out on ${dateCourte(r.dernierRappel, L)}.`, true, "0"),
          pourquoi,
        }),
      };
    }
    case "rappel_j7": {
      const lien = lienValide(r.lien);
      const subject = "Last reminder: your albums leave our servers in 7 days";
      const liste = r.albums?.length ? ":" : ".";
      return {
        subject,
        text:
          `Hello,\n\n` +
          `This is the last reminder. In 7 days, on ${dateLongue(r.echeance, L)}, the copy of your albums will be erased from our servers${liste}\n\n` +
          albumsTexte(r.albums, L) +
          `Your devices keep their albums. If one of them syncs later, the copy goes back to our servers: ` +
          `nothing is lost as long as a device keeps them.\n\n` +
          `To keep the copy, open this link, then confirm with one click on the page:\n\n    ${lien}\n\n` +
          `No other e-mail will follow.\n\n` +
          `Booklibre\n`,
        html: page({
          langue: L,
          titre: echapper(subject),
          apercu: echapper(`On ${dateHtml(r.echeance, L)}, the copy of your albums will be erased from our servers.`),
          corps:
            para("Hello,") +
            para(
              `This is the last reminder. <strong>In 7 days, on ${dateHtml(r.echeance, L)}</strong>, the copy of your albums will be erased from our servers${liste}`,
            ) +
            albumsHtml(r.albums, L) +
            para(
              "<strong>Your devices keep their albums.</strong> If one of them syncs later, the copy goes back to our servers: nothing is lost as long as a device keeps them.",
            ) +
            bouton(lien, "Keep my copy") +
            para("One click on the page that opens confirms. No other e&#8209;mail will follow.", true, "0"),
          pourquoi,
        }),
      };
    }
    case "copie_effacee": {
      const subject = "The copy of your albums has left our servers";
      return {
        subject,
        text:
          `Hello,\n\n` +
          `As announced, the copy of your albums kept on our servers has been erased: none of your devices ` +
          `had synced for 6 months.\n\n` +
          `Nothing is lost on your devices: your albums and their photos are still there.\n\n` +
          `If one of them syncs by ${dateLongue(r.compteSupprimeLe, L)}, it will put the copy back on our servers. ` +
          `If not, the account itself will be deleted that day; creating a new one is enough to sync again.\n\n` +
          `Booklibre\n`,
        html: page({
          langue: L,
          titre: echapper(subject),
          apercu: "Nothing is lost on your devices.",
          corps:
            para("Hello,") +
            para("As announced, the copy of your albums kept on our servers has been erased: none of your devices had synced for 6 months.") +
            para("<strong>Nothing is lost on your devices.</strong> Your albums and their photos are still there.") +
            para(
              `If one of them syncs by ${dateHtml(r.compteSupprimeLe, L)}, it will put the copy back on our servers. If not, the account itself will be deleted that day; creating a new one is enough to sync again.`,
              true,
              "0",
            ),
          pourquoi: "You get this message because your Booklibre account kept a copy of your albums on our servers.",
        }),
      };
    }
  }
}
