> Maintainer backlog, kept in French on purpose.

# Registre d'avancement — runner-ci

À jour de l'étiquette **v1.0.0** (04/12/2026).

Seule liste de ce qui reste à faire, à vérifier, à décider ou à surveiller (skill `passation`). Une ligne ne disparaît jamais : `fait vX.Y.Z`, `abandonné : raison` ou `fusionné → ID`. Priorités : P0 sécurité, P1 casse, P2 fiabilité, P3 confort.

| ID | P | Quoi | Statut |
|---|---|---|---|
| RC-1 | P1 | Essais Docker (`tests/network-test.sh`, `tests/token-test.sh`) jamais joués sur la version anglaise : à faire passer par la CI de la première demande | ouverte : réseau et jeton verts dans la CI de la demande #1 (04/12) ; barrière Trivy rouge sur le npm du node20 de l'image officielle du runner (cross-spawn, tar), retiré de l'image ; `tools/trivy.sh` échouait aussi en effaçant le cache écrit en root par le conteneur Trivy (défaut hérité), Trivy lancé sous l'utilisateur appelant ; reste la CI verte sur la tête de #1 |
| RC-6 | P2 | L'image du runner garde dockerd, containerd, runc et buildx de l'image officielle (failles HIGH comptées par Trivy) alors que les jobs n'ont pas accès à Docker : surface inutile à retirer, en vérifiant que le runner n'en dépend pas | ouverte |
| RC-2 | P1 | Paquets `runner-ci` et `runner-ci-egress` à passer en public après la première publication (geste du propriétaire, irréversible) | ouverte |
| RC-3 | P2 | Réglages du dépôt : ruleset de `main`, Actions limitées aux actions épinglées, versions immuables, signalement privé de vulnérabilités (gestes du propriétaire) | ouverte |
| RC-4 | P2 | Mode « runner d'organisation » : un service et un jeton pour tous les dépôts privés d'une organisation, en gardant le refus des dépôts publics (groupe de runners limité aux privés, runners de dépôt désactivés) | ouverte |
| RC-5 | P3 | Poser les outils de la skill `outils-versionnement` dans `tools/` à la première reprise (`passation.sh --maj-outils`) | ouverte |
