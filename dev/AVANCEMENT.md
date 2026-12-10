> Maintainer backlog, kept in French on purpose.

# Registre d'avancement — runner-ci

À jour de l'étiquette **v1.3.6** (10/12/2026).

Seule liste de ce qui reste à faire, à vérifier, à décider ou à surveiller (skill `passation`). Une ligne ne disparaît jamais : `fait vX.Y.Z`, `abandonné : raison` ou `fusionné → ID`, et la demande qui la ferme la déplace en tête de `dev/AVANCEMENT-clos.md` (contrôlé par `tests/handover.test.mjs`). Priorités : P0 sécurité, P1 casse, P2 fiabilité, P3 confort.

## Carte des fichiers

| Fichier | Rôle |
|---|---|
| `dev/AVANCEMENT.md` | source : seule liste de ce qui reste à faire |
| `dev/AVANCEMENT-clos.md` | archive : lignes closes du registre, plus récentes en tête |
| `dev/CONTEXTE.md` | source : objet, décisions, savoir |
| `CHANGELOG.md`, `VERSION` | source : versions publiées |
| `GUIDE.md` | source : guide (blocs générés par `tools/guide.mjs`) |
| `README.md`, `SECURITY.md`, `CLAUDE.md` | source : présentation, signalement, consignes de session |
| `docker-compose.yml`, `.env.example`, `images/` | source : la pile publiée |
| `tools/`, `tests/`, `.github/`, `site/`, `docs/`, `renovate.json`, `package.json`, `package-lock.json`, `passation.conf`, `.gitignore` | source : outillage, contrôles, page web |

## Lignes

| ID | P | Quoi | Statut |
|---|---|---|---|
| RC-46 | P1 | Première publication par la voie sans code du dépôt (RC-43, v1.3.6) : jamais jouée sur main (une demande ne pousse rien) ; le geste de poussée (skopeo, empreintes, connexion par `docker login`) n'est essayé qu'en local contre un registre | ouverte : constater sur la CI de main de v1.3.6 images poussées aux empreintes annoncées, attestations, version GitHub et fichiers, branche `deploy`, page, tailles ; sinon corriger en avant |
| RC-45 | P3 | Le ruleset du dépôt (28730909) exige `checks` et `images`, pas `check` (RC-44) : à fondre dans le ruleset d'organisation qui exigera `check`, puis à retirer ; tant qu'il reste, garder ces deux noms de jobs | ouverte : geste du mainteneur (rulesets), avec la pose du ruleset d'organisation |
| RC-7 | P2 | Jobs `publish` et `weekly-scan` jamais joués : vérifier la première publication (images, attestation, version GitHub avec compose épinglé) et le premier passage hebdomadaire (rapports SARIF écrits par Trivy sous l'utilisateur appelant, envoi à l'onglet Security) | ouverte : publication vérifiée le 04/12 (v1.0.0 immuable, compose épinglé, attestation) ; premier passage hebdomadaire du 07/12 en échec à l'envoi SARIF (deux rapports Trivy sous une même catégorie, refusé par `upload-sarif`), étapes suivantes sautées ; correctif fusionné le 08/12 (#20 : un rapport et un envoi par image, étapes suivantes jouées même après un échec) ; reste : constater un passage réussi (lancement manuel ou lundi 14/12) |
| RC-10 | P3 | Améliorations de l'audit du 04/12 : couches réutilisables d'une version à l'autre, `gh` et rustup épinglés avec empreinte, scanner SBOM épinglé, étiquettes OCI de version, hadolint, `gnupg` sans usage connu dans l'image (clé apt en `.asc`), squid avec `email_err_data off` et `USER` explicite ; repris de RC-13 : `/opt/runner-image` en root (copie de démarrage), `externals` lié plutôt que copié | ouverte : couches réutilisables entre versions construites le même jour (5 h-5 h UTC) faites en v1.3.2 (RC-31), d'un jour à l'autre l'image est reconstruite exprès ; le reste à faire |
| RC-12 | P3 | Contrôle du guide : forme encore admise sans alerte : un fichier téléchargé comme clé apt (cité par `signed-by`) puis copié ailleurs ; le contrôle vise la dérive, pas la malveillance (le dépôt est de confiance) | ouverte |
| RC-14 | P3 | Job `images` de la CI : 9 min 31 s sur ubuntu-26.04 (04/12), dont un miroir apt lent et ~55 s d'export de Docker 29 ; pistes : cache buildx (`type=gha`), zstd | ouverte |
| RC-21 | P2 | Mesurer au premier essai sur l'hôte : durée du redémarrage d'un runner éphémère, part des dépendances téléchargées par job, durées face aux runners GitHub ; un cache local à l'hôte seulement si les dépendances pèsent (décision du mainteneur du 04/12 : runner éphémère gardé) ; s'y ajoutent : premier job accepté par le script avant job avec `ALLOWED_ACTORS` rempli (marqueur `RUNNER_CI_HOOK` reçu), permission « Self-hosted runners » suffisante pour le mode organisation, réponse de l'API des dates de fin de vie (`deprecations`) et `DisableUpdate` du `.runner` d'une configuration juste-à-temps | ouverte ; essai du 05/12 : inscription acceptée (« Self-hosted runners » seul), choix 6 s, un job admis par le script (`ALLOWED_ACTORS` rempli) en 91 s contre 135 s chez GitHub, un autre en échec (RC-26) ; repos ≈ 250 Mo ; reste : relance en v1.3.1, redémarrage, fin de vie |
| RC-33 | P3 | « Publié = testé » repose sur le cache local du constructeur de la publication (conception d'origine) ; contrôle mécanique possible : comparer l'empreinte de configuration de l'image testée à celle de l'image poussée (constat de la vérification de #15) | ouverte |
| RC-35 | P4 | Suites de la vérification de #15 (nettoyage des runners hors ligne) : la sélection ne regarde que le préfixe (deux hôtes au même préfixe sur une organisation pourraient s'effacer leurs runners libres après une coupure réseau de plus de 2 min : capacité réduite un moment, aucun job cassé) ; seule la première page de 100 runners est lue | ouverte : filtrer aussi le suffixe `-[0-9a-f]{6}` et l'étiquette `docker`, paginer |
| RC-36 | P3 | Suite de RC-34 : après le redéploiement en v1.3.2, 2 runners de l'ancienne version restent « Offline ». Le tri unique au démarrage ne retenait que les runners déjà hors ligne à cet instant ; ceux arrêtés pendant le redéploiement paraissent encore en ligne quelques instants et y échappaient | ouverte : livré en v1.3.3 (tri toutes les 2 min, runners de la pile hors ligne et libres vus aux deux derniers passages, jamais le sien ; essai `sweep` de tests/token-test.sh) ; reste : constater la page Runners propre après un redéploiement |
| RC-38 | P2 | L'image du runner garde la base .NET de l'image officielle du runner (`runtime-deps:8.0-noble` à 2.338.2), or .NET 8 n'est plus maintenu depuis le 10/11/2026 (index des versions .NET) : quand l'image officielle passe à une autre majeure, approuver depuis le tableau de bord la majeure de `runtime-deps` tenue par RC-37 | ouverte : à chaque montée du runner, lire la ligne `FROM` de `images/Dockerfile` du dépôt officiel |
| RC-40 | P2 | Les versions publiques de l'image jusqu'à 1.3.4 contiennent Google Chrome (redistribution non permise, RC-39) et restent tirables sans jeton | ouverte : une fois 1.3.5 déployée et constatée, le mainteneur efface ces versions du paquet `runner-ci` (GitHub, paquet, versions) ; elles servent de retour arrière jusque-là |
| RC-41 | P3 | Chromium vient de Linux Mint (RC-39) : aucun outil ne signale son retard sur les correctifs de sécurité (Trivy ne connaît pas ce paquet), le dépôt est servi en HTTP sans date de validité (un index ancien signé peut être rejoué, comme pour l'archive Ubuntu) et son script d'installation tourne en root à la construction | ouverte : piste simple, comparer dans le job hebdomadaire la version de Chromium à celle de Chrome relevée sur ubuntu-latest ; piste forte, à décider par le mainteneur : paquet épinglé par empreinte SHA-256 dans le dépôt, monté par demande à chaque version de Chromium (≈ chaque semaine) |
