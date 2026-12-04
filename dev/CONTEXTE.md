> Handover notes for maintainers, kept in French on purpose.

# Contexte — runner-ci

À jour de l'étiquette **v1.2.0** (04/12/2026).

## Objet
Pile Docker Compose d'un runner GitHub Actions auto-hébergé, éphémère et durci, pour des dépôts **privés** : un service runner par dépôt servi (`repo-1`, `repo-2`), chacun sur son réseau interne, sortie Internet par un proxy squid (`egress`) qui refuse le réseau local. Images publiées par la CI sur GHCR ; la version GitHub joint un `docker-compose.yml` où les images sont désignées par version **et** empreinte ; la CI écrit ensuite ce compose sur la branche `deploy`, que Dockhand suit en pile Git (variables `REPO_1`, `PAT_1` saisies dans Dockhand, jeton en secret).

## Décisions
- Dépôt public : anglais, aucune donnée personnelle (ni nom, ni dépôt privé servi, ni projet sans rapport), messages de commit et corps de demande compris. Ces notes restent en français (lues par `passation.sh`).
- Jamais de runner auto-hébergé sur ce dépôt (test `workflows` de `tests/compose.test.mjs`). L'entrée du runner refuse un dépôt public.
- Aucune commande sur l'hôte : tout se fait depuis l'interface de Dockhand (pile Git sur `deploy`, variables de la pile). La fusion d'une demande est la seule validation : Dockhand redéploie seul dans les 15 min qui suivent la publication.
- Fusion jamais automatique ; workflows, droits et réglages = propriétaire.
- Passation obligatoire et contrôlée (04/12, après une dérive : notes restées à v1.0.0 depuis v1.1.0, demande de notes #7 comprise, et RC-13 « en cours » après la publication de v1.2.0, que `passation.sh --strict` ne voyait pas faute de `LIVRABLES`, absents par choix sur un dépôt fusionné par squash) : `tests/handover.test.mjs` refuse en CI des notes qui n'annoncent pas `VERSION` et une ligne « en cours » d'une version déjà posée ; une montée de `VERSION` exige aussi une ligne du registre modifiée (`tools/check-version.sh`) et la carte des fichiers couvre tout fichier suivi (même test) ; la passe ligne à ligne reste un geste du mainteneur avant chaque fusion.
- Outils de passation (`tools/passation.sh`, `tools/verifier-memoires.sh`, `tools/hooks/`) posés à chaque session depuis les skills des mainteneurs et ignorés par git : le script de référence cite un prénom, interdit dans ce dépôt public.
- Mémoire des runners sans swap (`memswap_limit` = `mem_limit`, v1.2.0) : rien d'un job (code, secrets, caches) n'atteint le disque de l'hôte ; un job qui dépasse `MEMORY_MAX` est tué au lieu de ralentir. Journaux Docker en pilote `local` (5 × 20 Mo compressés par conteneur). Seuls les Node embarqués ≥ 24 restent dans l'image (Node 20 retiré des runners GitHub).
- Mise à jour automatique du runner gardée (pas de `--disableupdate`, audit C1 du 04/12 écarté) : GitHub coupe un runner qui n'a pas installé une version sous 30 jours, et sur-le-champ après une version de sécurité critique (changelog GitHub du 2026-06-12) ; l'image ne suit qu'au rythme de Renovate et des fusions. Coût accepté : entre une sortie du runner et la nouvelle image, chaque job retélécharge ~228 Mo et la mémoire de travail porte deux runners (~0,7 Go de plus) : `WORK_SIZE` passé à 4 Go et `MEMORY_MAX` à 7 Go par défaut en v1.1.0, un job Rust lourd mesurant ~2,4 Go avec la copie du runner de 1.0.0. À revoir si un job échoue par manque de mémoire pendant une telle fenêtre, ou si Renovate et la fusion suivent chaque sortie sous 3 jours ; retour : ajouter `--disableupdate` à `config.sh` dans `images/runner/entrypoint.sh`.

## Savoir
- Docker ≥ 28 requis sur l'hôte : en dessous, l'isolement des réseaux internes ne protège pas l'hôte ; le runner le détecte au démarrage et refuse de s'inscrire. vérifié 04/12/2026
- « %{ » dans un `dockerfile_inline` casse la construction de Compose v5 (bake). vérifié 04/12/2026
- Un redéploiement Dockhand à version inchangée ne reconstruit ni ne retire rien : seul un compose à nouvelle empreinte change l'image. Webhook de Dockhand inutilisable avec GitHub (réponse coupée à 10 s ; Finsys/dockhand #1356, #1900) : sondage seulement. vérifié 04/12/2026
- L'image officielle du runner embarque un node20 et son npm (failles critiques) : le Dockerfile retire tout Node embarqué de version < 24. Trivy tourne sous l'utilisateur appelant, sinon son cache root bloque le nettoyage. vérifié 04/12/2026
- Les paquets GHCR publiés par la CI de ce dépôt public sont nés publics (page « currently public », pull anonyme accepté), contrairement à la doc générale ; un paquet public ne redevient pas privé. vérifié 04/12/2026
- `GUIDE.md` est la seule source du guide : ses blocs générés (version, contenu des images, variables, règles du proxy) sont écrits par `node tools/guide.mjs` et contrôlés par les tests ; la prose se met à jour dans la demande qui change la pile. vérifié 04/12/2026
- `tools/guide.mjs` refuse ce qu'il ne sait pas décrire (installation hors apt autre que Playwright et rustup, règle `http_access` retirée) et lit l'étage final d'un Dockerfile multi-étage ; une variable nouvelle reçoit « TODO », refusé par le test. vérifié 04/12/2026
- Page web : `tools/site.mjs`, blocs de `site/` (adaptation anglaise des blocs de la skill `document-versionne`, à reprendre à la main quand elle change), schémas de `docs/` ; publiée sur Pages par le job `site` à chaque poussée sur `main`. vérifié 04/12/2026
