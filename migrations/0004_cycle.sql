-- Le cycle de vie d'une copie serveur (S-s5, Y45 à Y47, Y52, Y64). Tous les
-- repères partent de la dernière synchronisation (`last_sync_at`, ou `cree_le`
-- tant que rien n'a voyagé) ; toute synchronisation les remet à zéro dans la
-- même instruction (`REARME`, src/cycle.ts).

-- La langue des e-mails que personne n'a demandés : celle de la dernière connexion.
ALTER TABLE accounts ADD COLUMN langue TEXT NOT NULL DEFAULT 'fr' CHECK (langue IN ('fr', 'en'));

-- Les rappels partis pour de bon (l'envoi a été accepté), et le jour annoncé
-- de l'effacement. Aucun effacement sans les trois.
ALTER TABLE accounts ADD COLUMN j30_le TEXT;
ALTER TABLE accounts ADD COLUMN j7_le TEXT;
ALTER TABLE accounts ADD COLUMN echeance_le TEXT;

-- L'e-mail en vol : un passage le prend avant d'envoyer, le rend après. Un
-- e-mail pris et jamais rendu (isolat tué) a peut-être été envoyé : il ne
-- repart pas, il s'alerte.
ALTER TABLE accounts ADD COLUMN envoi_pris_le TEXT;
ALTER TABLE accounts ADD COLUMN envoi_essais INTEGER NOT NULL DEFAULT 0;
ALTER TABLE accounts ADD COLUMN envoi_echec_le TEXT;

-- L'effacement en cours (un bail, à l'instant du passage qui le tient) : la
-- synchronisation attend (503). Puis la copie effacée, et son e-mail encore dû
-- (l'instant de l'effacement, jusqu'à la prise de l'envoi).
ALTER TABLE accounts ADD COLUMN purge_le TEXT;
ALTER TABLE accounts ADD COLUMN videe_le TEXT;
ALTER TABLE accounts ADD COLUMN videe_mail_du TEXT;

-- La dernière connexion ou déconnexion d'un appareil : la ligne de `sessions`
-- disparaît à la déconnexion, le compte vidé doit s'en souvenir (Y52).
ALTER TABLE accounts ADD COLUMN connecte_le TEXT;

-- La suspension (Y47), posée par scripts/compte.mjs : le compte ne sert plus,
-- et rien ne l'efface.
ALTER TABLE accounts ADD COLUMN gele_le TEXT;
ALTER TABLE accounts ADD COLUMN gele_motif TEXT CHECK (length(gele_motif) <= 500);
ALTER TABLE accounts ADD COLUMN gele_mail_le TEXT;

-- Les liens « Garder ma copie » (Y64) : le SHA-256 du jeton, le compte, et la
-- synchronisation qu'il prolonge. Dès que celle-ci a changé, le lien n'a plus
-- d'effet.
CREATE TABLE liens_garde (
  jeton_sha256 TEXT PRIMARY KEY CHECK (length(jeton_sha256) = 64),
  account_id TEXT NOT NULL REFERENCES accounts (account_id) ON DELETE CASCADE,
  base TEXT NOT NULL,
  cree_le TEXT NOT NULL
);
CREATE INDEX liens_garde_compte ON liens_garde (account_id);
