// Ce que toute synchronisation remet à zéro (Y45). `purge_le` n'y est pas : un
// effacement commencé va à son terme, la synchronisation suivante repart. Ni
// `videe_mail_du` : la copie effacée s'annonce même si l'app est revenue avant. Seul
// dans son fichier : scripts/compte.mjs le lit aussi, sans le reste du Worker.
export const REARME =
  "j30_le = NULL, j7_le = NULL, echeance_le = NULL, envoi_pris_le = NULL, envoi_essais = 0, envoi_echec_le = NULL, videe_le = NULL";
