> Maintainer backlog, kept in French on purpose.

# Registre d'avancement — runner-ci

À jour de l'étiquette **v1.3.0** (04/12/2026).

Seule liste de ce qui reste à faire, à vérifier, à décider ou à surveiller (skill `passation`). Une ligne ne disparaît jamais : `fait vX.Y.Z`, `abandonné : raison` ou `fusionné → ID`. Priorités : P0 sécurité, P1 casse, P2 fiabilité, P3 confort.

## Carte des fichiers

| Fichier | Rôle |
|---|---|
| `dev/AVANCEMENT.md` | source : seule liste de ce qui reste à faire |
| `dev/CONTEXTE.md` | source : objet, décisions, savoir |
| `CHANGELOG.md`, `VERSION` | source : versions publiées |
| `GUIDE.md` | source : guide (blocs générés par `tools/guide.mjs`) |
| `README.md`, `SECURITY.md`, `CLAUDE.md` | source : présentation, signalement, consignes de session |
| `docker-compose.yml`, `.env.example`, `images/` | source : la pile publiée |
| `tools/`, `tests/`, `.github/`, `site/`, `docs/`, `renovate.json`, `package.json`, `package-lock.json`, `passation.conf`, `.gitignore` | source : outillage, contrôles, page web |

## Lignes

| ID | P | Quoi | Statut |
|---|---|---|---|
| RC-1 | P1 | Essais Docker (`tests/network-test.sh`, `tests/token-test.sh`) jamais joués sur la version anglaise : à faire passer par la CI de la première demande | fait 04/12 : demande #1, CI verte à la tête 535d886 (réseau et jeton `0 mismatch`, Trivy sans critique corrigée) après deux correctifs (npm du node20 retiré de l'image, Trivy lancé sous l'utilisateur appelant) |
| RC-6 | P2 | L'image du runner garde dockerd, containerd, runc et buildx de l'image officielle (failles HIGH comptées par Trivy) alors que les jobs n'ont pas accès à Docker : surface inutile à retirer, en vérifiant que le runner n'en dépend pas | fusionné → RC-9 (v1.1.0 : base .NET sans moteur Docker) |
| RC-7 | P2 | Jobs `publish` et `weekly-scan` jamais joués : vérifier la première publication (images, attestation, version GitHub avec compose épinglé) et le premier passage hebdomadaire (rapports SARIF écrits par Trivy sous l'utilisateur appelant, envoi à l'onglet Security) | publication vérifiée le 04/12 (v1.0.0 immuable, compose épinglé, attestation) ; passage hebdomadaire à vérifier au premier lundi |
| RC-2 | P1 | Paquets `runner-ci` et `runner-ci-egress` à passer en public après la première publication (geste du propriétaire, irréversible) | abandonné : déjà publics dès la publication (04/12, pull anonyme accepté) |
| RC-3 | P2 | Réglages du dépôt : ruleset de `main`, Actions limitées aux actions épinglées, versions immuables, signalement privé de vulnérabilités (gestes du propriétaire) | fait 04/12 (posés et relus) ; Pages en source « GitHub Actions » ajouté pour RC-8 |
| RC-4 | P2 | Mode « runner d'organisation » : un service et un jeton pour tous les dépôts privés d'une organisation, en gardant le refus des dépôts publics (groupe de runners limité aux privés, runners de dépôt désactivés) | fait v1.3.0 (#10) : `ORG_x`, groupe de runners contrôlé à chaque démarrage ; premier dépôt servi transféré dans l'organisation le 04/12 |
| RC-5 | P3 | Poser les outils de la skill `outils-versionnement` dans `tools/` à la première reprise (`passation.sh --maj-outils`) | fait 04/12 : demande #9 ; arrivé : dev/CONTEXTE.md (Décisions : outils posés à chaque session et ignorés par git, commande dans `CLAUDE.md`) |
| RC-8 | P2 | Guide tenu à jour mécaniquement : blocs générés de `GUIDE.md` contrôlés par les tests, page web publiée sur GitHub Pages par la CI | fait (demande #2) ; page en ligne en v1.1.0 (job `site` du 04/12, déploiement signalé réussi) |
| RC-9 | P2 | Audit des images du 04/12 : image du runner allégée (build multi-étage sans le moteur Docker ni la copie de la base), copie de démarrage élaguée, sudo retiré, alertes Trivy des en-têtes du noyau écartées avec justification, image construite une seule fois par fusion, un seul `apt-get update` | fait (v1.1.0, #3) : image compressée 1063 Mo contre 1648 Mo en v1.0.0 (−35 %), 2,81 Go décompressés contre 4,55, copie de démarrage 299 Mo contre 683 ; 0 critique |
| RC-10 | P3 | Améliorations de l'audit du 04/12 : couches réutilisables d'une version à l'autre, `gh` et rustup épinglés avec empreinte, scanner SBOM épinglé, étiquettes OCI de version, hadolint, `gnupg` sans usage connu dans l'image (clé Chrome en `.asc`), squid avec `email_err_data off` et `USER` explicite ; repris de RC-13 : `/opt/runner-image` en root (copie de démarrage), `externals` lié plutôt que copié | ouverte |
| RC-11 | P2 | Mise à jour continue : Dockhand suit en pile Git la branche `deploy`, écrite par le job `publish` après chaque publication (`tools/deploy-branch.sh`) ; `deploy` protégé (suppression, réécriture) par le ruleset `deploy` | fait (v1.1.0, #3) : `deploy` écrit par le job publish (524b568), ruleset 28738279 actif |
| RC-12 | P3 | Contrôle du guide : forme encore admise sans alerte : un fichier téléchargé comme clé apt (cité par `signed-by`) puis copié ailleurs ; le contrôle vise la dérive, pas la malveillance (le dépôt est de confiance) | ouverte |
| RC-13 | P2 | Seconde passe d'optimisation du 04/12 (regard neuf) : pas de swap, journaux Docker tournants, Node le plus récent seul, arrêt de squid en 1 s, preuves réseau (nom public vers adresse privée, aucune résolution sans proxy), images des tests suivies par Renovate ; reste en amélioration : zstd des images, `/opt/runner-image` en root, `externals` lié plutôt que copié | fait v1.2.0 (#8) : image 1026 Mo compressés ; les trois pistes restantes passent à RC-14 (zstd) et RC-10 |
| RC-14 | P3 | Job `images` de la CI : 9 min 31 s sur ubuntu-26.04 (04/12), dont un miroir apt lent et ~55 s d'export de Docker 29 ; pistes : cache buildx (`type=gha`), zstd | ouverte |
| RC-15 | P2 | Passation obligatoire et contrôlée : notes restées à v1.0.0 depuis v1.1.0 (y compris après la demande de notes #7) et RC-13 « en cours » après la publication de v1.2.0, non vus par `passation.sh --strict` (pas de `LIVRABLES` sur ce dépôt squash) ; `tests/handover.test.mjs` refuse en CI des notes en retard sur `VERSION`, `CLAUDE.md` rend la passe obligatoire avant chaque fusion, carte des fichiers ajoutée | fait 04/12 : demande #9 ; arrivé : dev/CONTEXTE.md (Décisions, « Passation obligatoire et contrôlée ») |
| RC-16 | P2 | Job de choix des dépôts servis (≈ 1 min par passage sur un runner GitHub) : le raccourcir ou envoyer par défaut sur le runner auto-hébergé, avec repli ; mesurer le gain de vitesse réel du runner auto-hébergé face aux runners GitHub | en cours : décidé le 04/12 par le mainteneur : job de choix gardé (repli automatique sur GitHub), sur `ubuntu-slim` (coût divisé par 3) ; variable tenue par le runner écartée (geste manuel si l'hôte tombe) ; guide (étape 2) et schémas à jour en v1.3.0 ; prochain geste : workflows des dépôts servis |
| RC-17 | P3 | Comparer la pile aux projets tiers de runners auto-hébergés éphémères (ce qu'ils font mieux), et aux protections contre les demandes venues de forks pour servir un dépôt public | fait 04/12 : recherche rendue (aucun projet Docker mieux durci ; dépôt public : non par défaut, runners GitHub gratuits et plus gros) ; arrivé : RC-18 à RC-20 |
| RC-18 | P3 | Inscription « just in time » (`generate-jitconfig` puis `run.sh --jitconfig`) à la place de `config.sh` : une seule exécution par jeton, même permission ; à reprendre de l'étude des projets tiers (RC-17) | fait v1.3.0 (#10) |
| RC-19 | P2 | Plafond de durée d'un job sur le runner (GitHub admet 5 jours en auto-hébergé) : arrêt du conteneur au-delà d'une durée réglable | fait v1.3.0 (#10) : `JOB_TIMEOUT_MINUTES`, 360 par défaut |
| RC-20 | P2 | Script avant job (`ACTIONS_RUNNER_HOOK_JOB_STARTED`) qui refuse un job venu d'un fork ou d'un acteur inconnu, défense en profondeur que le workflow ne peut pas modifier | fait v1.3.0 (#10) : `job-started.sh`, `ALLOWED_ACTORS` ; lecture de `GITHUB_ACTOR` par le script à confirmer au premier job sur l'hôte (RC-21) |
| RC-21 | P2 | Mesurer au premier essai sur l'hôte : durée du redémarrage d'un runner éphémère, part des dépendances téléchargées par job, durées face aux runners GitHub ; un cache local à l'hôte seulement si les dépendances pèsent (décision du mainteneur du 04/12 : runner éphémère gardé) ; s'y ajoutent : premier job accepté par le script avant job avec `ALLOWED_ACTORS` rempli, permission « Self-hosted runners » suffisante pour le mode organisation | ouverte |
