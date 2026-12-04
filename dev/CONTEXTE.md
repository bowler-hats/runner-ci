> Handover notes for maintainers, kept in French on purpose.

# Contexte — runner-ci

À jour de l'étiquette **v1.0.0** (04/12/2026).

## Objet
Pile Docker Compose d'un runner GitHub Actions auto-hébergé, éphémère et durci, pour des dépôts **privés** : un service runner par dépôt servi (`repo-1`, `repo-2`), chacun sur son réseau interne, sortie Internet par un proxy squid (`egress`) qui refuse le réseau local. Images publiées par la CI sur GHCR ; la version GitHub joint un `docker-compose.yml` où les images sont désignées par version **et** empreinte ; la CI écrit ensuite ce compose sur la branche `deploy`, que Dockhand suit en pile Git (variables `REPO_1`, `PAT_1` saisies dans Dockhand, jeton en secret).

## Décisions
- Dépôt public : anglais, aucune donnée personnelle (ni nom, ni dépôt privé servi, ni projet sans rapport), messages de commit et corps de demande compris. Ces notes restent en français (lues par `passation.sh`).
- Jamais de runner auto-hébergé sur ce dépôt (test `workflows` de `tests/compose.test.mjs`). L'entrée du runner refuse un dépôt public.
- Aucune commande sur l'hôte : tout se fait depuis l'interface de Dockhand (pile Git sur `deploy`, variables de la pile). La fusion d'une demande est la seule validation : Dockhand redéploie seul dans les 15 min qui suivent la publication.
- Fusion jamais automatique ; workflows, droits et réglages = propriétaire.
- Mise à jour automatique du runner gardée (pas de `--disableupdate`, audit C1 du 04/12 écarté) : GitHub coupe un runner qui n'a pas installé une version sous 30 jours, et sur-le-champ après une version de sécurité critique (changelog GitHub du 2026-06-12) ; l'image ne suit qu'au rythme de Renovate et des fusions. Coût accepté : entre une sortie du runner et la nouvelle image, chaque job retélécharge ~228 Mo et la mémoire de travail porte deux runners (~0,7 Go de plus) : `WORK_SIZE` passé à 4 Go et `MEMORY_MAX` à 7 Go par défaut en v1.1.0, un job Rust lourd mesurant ~2,4 Go avec la copie du runner de 1.0.0. À revoir si un job échoue par manque de mémoire pendant une telle fenêtre, ou si Renovate et la fusion suivent chaque sortie sous 3 jours ; retour : ajouter `--disableupdate` à `config.sh` dans `images/runner/entrypoint.sh`.

## Savoir
- Docker ≥ 28 requis sur l'hôte : en dessous, l'isolement des réseaux internes ne protège pas l'hôte ; le runner le détecte au démarrage et refuse de s'inscrire.
- Pièges : « %{ » dans un `dockerfile_inline` casse la construction de Compose v5 (bake) ; un redéploiement Dockhand à version inchangée ne reconstruit ni ne retire rien : seul un compose à nouvelle empreinte change l'image. Le webhook de Dockhand n'est pas utilisable avec GitHub (réponse après le déploiement, coupée à 10 s ; issues Finsys/dockhand #1356 et #1900, ouvertes au 04/12) : sondage seulement.
- L'image officielle du runner embarque un node20 avec un npm jamais appelé, porteur de failles critiques corrigées en amont : le Dockerfile le retire. Le conteneur Trivy doit tourner sous l'utilisateur appelant, sinon son cache root bloque le nettoyage du script.
- Les paquets GHCR publiés par la CI de ce dépôt public sont nés publics (constaté le 04/12/2026 : page « currently public », pull anonyme accepté), contrairement à la doc générale ; un paquet public ne redevient pas privé.
- Guide : `GUIDE.md` est la seule source. Ses blocs `<!-- BEGIN GENERATED: … -->` (version, contenu des images, variables, règles du proxy) sont écrits par `node tools/guide.mjs` depuis les fichiers de la pile ; la colonne Description des variables reste à la main (une nouvelle variable reçoit « TODO », refusé par le test). Le générateur refuse ce qu'il ne sait pas décrire : une installation hors apt, Playwright et rustup (pipx, npm, curl | tar…), ou une règle `http_access` du proxy retirée ; il lit l'étage final d'un Dockerfile multi-étage. La page affiche en texte le HTML brut de `GUIDE.md` et ignore les liens `javascript:` ou `data:`. La prose se met à jour dans la demande qui change la pile. La page web (`tools/site.mjs`, blocs de `site/`, schémas de `docs/`) est publiée sur GitHub Pages par le job `site` à chaque poussée sur `main`.
- Les blocs de `site/` sont une adaptation anglaise des blocs de la skill `document-versionne` (thèmes, entêtes collantes, tableaux), noms traduits en anglais (dépôt public) : non identiques à la skill, à reprendre à la main quand elle change.
