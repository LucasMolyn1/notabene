# Journal des changements

Format : [Keep a Changelog](https://keepachangelog.com/fr/1.1.0/). Numérotation : [versionnage sémantique](https://semver.org/lang/fr/) (MAJOR.MINOR.PATCH).

La version de référence est le champ `version` de `package.json` ; le premier titre de ce fichier doit toujours lui correspondre (un test le vérifie). Procédure de release : voir le README, « Versions et releases ».

## [3.22.0] - 2026-12-02

### Ajouté
- **MCP, modèles, import et export** : créer, renommer et supprimer un modèle de page ; importer un export Notion (simulation par défaut) ; obtenir le lien de téléchargement ZIP d'une page ou d'un espace.
- **MCP, suivi des pages** : modifier et effacer un commentaire ; lire les restrictions d'une page ; demander ou retirer vérification et accusé de lecture ; suivre une page et la mettre en favori. Modifier les permissions, marquer « vérifiée » et « J'ai lu » ne sont pas exposés. Par l'API, un jeton en lecture seule ne modifie plus suivi ni favoris, et effacer le commentaire d'autrui exige la portée `admin`.
- **Portée de jeton « automate »** (décochée par défaut) : permet à un jeton, donc au MCP, de créer, modifier et réactiver des automatisations et des formulaires et de créer leur lien. Nouveaux outils `create_automation`, `create_form`, `update_form`, `create_form_link`, et `get_chart` ; groupes de statut dans les options. Les webhooks, leur secret, les formulaires anonymes et ceux d'une base restreinte restent réservés à l'interface ; un jeton limité à des espaces est refusé.
- **MCP, édition fine des pages** : `get_page_json` et `update_page_json` (document complet, version exigée), `edit_page_text` (remplacement exact d'un passage) et `insert_markdown` (au début ou après un titre).
- **Ordre manuel des cartes et des lignes** : une carte du Kanban se dépose à une place précise (trait d'insertion), dans sa colonne ou une autre, en une seule requête ; une ligne du tableau se déplace avec sa poignée. Au clavier, « Monter » et « Descendre » dans le menu de la carte ou de la ligne. Sans effet quand la vue est triée. API : `PATCH /bases/:id/rows/:rowId` accepte `after` (ligne de la même base, ou `null` pour la tête) ; les positions sont recalculées par le serveur, sans déclencher les automatisations de modification de cellule.
- **MCP, sous-éléments et dépendances** : `create_row` et `update_row` acceptent `parentRowId` et `blockedBy` ; `query_rows` les renvoie et filtre par `parent` ; `update_row` place une ligne avec `after`.
- **Base modifiable dans une page** : le bloc « base » permet désormais de modifier les cellules et les cartes, d'ajouter des lignes, de glisser les cartes du Kanban, de changer de vue et d'ouvrir une ligne dans un panneau latéral, avec les droits de la base. Calendrier, chronologie et graphique y restent en lecture seule.
- **Propriétés des cartes** : chaque vue Kanban choisit les colonnes montrées sur ses cartes (8 au plus).
- **Groupes de statut** : chaque option d'une colonne Statut appartient à un groupe (À faire, En cours, Terminé), choisi dans le dialogue de la colonne ; c'est le groupe « Terminé », et non plus la dernière option, qui compte pour la progression et les tâches. Les bases existantes gardent leur comportement (dernière option « Terminé », première « À faire »).
- **Colonnes du Kanban** : menu sur l'en-tête de chaque colonne (renommer, couleur, groupe, déplacer à gauche ou à droite, masquer dans cette vue, supprimer avec le nombre de cartes qui passeront en « Sans valeur »), « Ajouter un statut » (ou une option) en fin de tableau, colonnes réordonnées en glissant leur en-tête. Ces actions modifient la colonne de la base, y compris depuis le bloc intégré ; « Masquer » ne touche que la vue (`hiddenGroups`), et « Colonnes masquées » permet de les réafficher.
- **Tableau lisible** (pleine page et bloc intégré) : largeur de colonne réglable en glissant le bord de l'en-tête ou au clavier (flèches, Début pour revenir à la largeur par défaut), « Retour à la ligne » par colonne dans le menu d'en-tête, tous deux enregistrés dans la vue (`widths`, de 80 à 800 pixels, et `wrap`) ; pour un lecteur, appliqués sans être enregistrés. Texte complet au survol d'une cellule texte.

### Modifié
- **Cellule texte** : saisie dans une zone de plusieurs lignes posée sur la cellule (Entrée valide, Maj+Entrée passe à la ligne, Échap annule).
- **Barre d'outils de la base** : Filtrer, Trier et Nouvelle ligne restent visibles ; CSV, Colonnes, Automatisations, Formulaires et Réglages passent dans le menu « Plus ». « Nouvelle ligne » aussi en bas du bloc intégré.

### Sécurité
- Effacer le commentaire d'autrui, ou renommer et supprimer son modèle de page, exige désormais la portée `admin` en plus du rôle pour un jeton d'API.
- Un jeton en lecture seule ne modifie plus le suivi ni les favoris.
- Dépendances à jour : `minimatch`, `ws`, `cross-spawn` (outil de développement).

## [3.21.1] - 2026-12-01

### Ajouté
- **Connecteur MCP : pièces jointes et icône image** : `list_attachments`, `upload_attachment` (contenu en base64, 8 Mo au plus, ou adresse https téléchargée par le serveur, 25 Mo au plus, avec la garde réseau des webhooks : ni adresse interne, ni redirection, connexion épinglée sur l'adresse vérifiée), `delete_attachment`, `set_page_icon_image` et `remove_page_icon_image` ; trois téléchargements par adresse au plus en même temps, port 443 seulement, même message pour toute adresse refusée.
- **Connecteur MCP : blocs synchronisés et import de documents** : `get_synced_block` (contenu en Markdown si la source est lisible), `import_document` (Word ou PDF, en base64 ou par adresse https, simulation par défaut), `list_imports` et `get_import`. Le partage public d'une page reste réservé à la session web.
- **Connecteur MCP : modèles de ligne, automatisations et formulaires** : `list_row_templates`, `create_row_template`, `update_row_template`, `delete_row_template` (colonnes par leur nom) ; `list_automations`, `update_automation` (renommer ou mettre en pause), `delete_automation`, `list_automation_runs` et `run_row_button` (le secret d'un webhook n'est jamais renvoyé par le connecteur) ; `list_forms`, `revoke_form_link` et `delete_form`. Créer ou modifier un formulaire et créer son lien public restent réservés à la session web.
- **Connecteur MCP : espaces, tâches et notifications** : `update_space`, `list_space_members`, `find_space_member_candidates`, `set_space_member` et `remove_space_member` (jeton administrateur portant la portée `admin` et rôle « full » sur l'espace, comme l'API) ; `my_tasks`, `list_notifications` (avec le nombre de non lues) et `mark_notifications_read` pour la personne du jeton.
- **Connecteur MCP : parité avec l'ancien connecteur Python** : douze outils ajoutés au connecteur intégré, qui couvre désormais tout ce que faisait le script `notabene_mcp.py` : `create_space` (portée `admin`), `append_to_page`, `duplicate_page`, `copy_page`, `list_versions`, `get_version` et `get_template` (contenu en Markdown), `restore_version`, `list_templates`, `list_trash`, `get_backlinks` et `ask_docs` (portée `ai`, réponse et sources). Chaque outil reprend la portée et les droits de la route v3 qu'il appelle.
- **Contenu des lignes de base** : chaque ligne d'une base peut avoir une page de contenu, créée à la demande (`POST /api/v3/bases/:id/rows/:rowId/page`, idempotent, droit d'écriture ; `GET` même chemin, `{ pageId }` ou `null`). C'est une page ordinaire (éditeur, versions, If-Match, co-édition, commentaires, pièces jointes, recherche) rangée sous la base et cachée de toutes les listes (arborescence, `/pages`, corbeille, libellés, liens entrants, statistiques, export ZIP, partages). Ses droits sont ceux de la base (jamais lisible sans compte, pas de permission propre ni de partage public) ; son titre suit la première colonne Texte de la ligne. Supprimer la ligne supprime la page (définitif) ; la base l'emporte à la corbeille et la rend à la restauration ; dupliquer ou copier la base reclone les pages de ligne avec leurs pièces jointes. `GET /pages/:id` et la recherche renvoient `row` (base et ligne) pour ouvrir la page depuis sa ligne. Connecteur MCP : nouvel outil `get_row` (valeurs, contenu en Markdown, version) ; `update_row` accepte `content` (Markdown), `mode` (`append` ou `replace`) et `expectedVersion`. Interface : bouton « Ouvrir » sur chaque ligne (tableau, kanban, calendrier, chronologie) vers la page de la ligne, avec fil d'Ariane Espace / Base / Ligne et titre en lecture seule ; la palette de recherche indique la base de la ligne. La copie d'une base reclone au plus 500 pages de ligne (20 Mo) ; copier une page de ligne seule est refusé.
- **Documentation du connecteur MCP** (`docs/MCP.md`) : le connecteur intégré devient le seul connecteur ; installation dans Claude Desktop, retrait de l'ancien script Python, liste des 72 outils et de leurs portées.

### Corrigé
- **Permissions de la page** : la liste du niveau (Lecture, Écriture) ne recouvre plus le nom de la personne ou du groupe ; même correction pour le choix du rôle dans les membres d'un espace et la liste des comptes (issue 188).

### Sécurité
- **Automatisations réservées aux personnes connectées** : créer une automatisation, changer son déclencheur ou ses actions, ou la réactiver se fait désormais depuis la session web uniquement (403 pour un jeton d'API ou le connecteur MCP), comme les formulaires. Une automatisation tourne seule avec les droits de son auteur, y compris après l'expiration du jeton qui l'aurait créée. Un jeton peut toujours la lire, la renommer, la mettre en pause, la supprimer et cliquer un bouton de ligne. Le secret d'un webhook d'automatisation ne se renouvelle (et ne s'affiche) que dans la session web.

## [3.21.0] - 2026-11-30

### Ajouté
- **Connecteur MCP : Markdown des pages** : `create_page` et `update_page` lisent du Markdown complet au lieu de texte brut : encadrés (`> [!NOTE]`, `TIP`, `IMPORTANT`, `WARNING`, `CAUTION`), liens internes (`[[Titre de page]]` ou `[texte](/p/identifiant)`) et bases intégrées (ligne `::base{id=… view=…}`). `get_page` renvoie les mêmes constructions. Les liens et bases sont vérifiés avec les droits du jeton ; ce qui ne se résout pas reste du texte et est signalé dans `warnings`, sans distinguer une page illisible d'une page inexistante.
- **Connecteur MCP : structure des bases** : neuf nouveaux outils d'écriture (portée `write`) : `create_base` (colonnes et vues en un appel), `add_property`, `update_property`, `delete_property`, `create_view`, `update_view`, `delete_view`, `delete_rows` et `update_base_settings`. Colonnes désignées par leur nom, options par leur libellé. Même contrôle d'accès que l'API des bases ; la suppression d'une colonne ou de lignes est définitive (sans corbeille) et signalée comme destructive. Relations, cumuls, automatisations et formulaires restent dans l'interface.
- **Connecteur MCP : couleurs, relations et cumuls** : les options d'une colonne acceptent `{ "name", "color" }` (couleur de la palette de l'interface) ; `create_base`, `add_property` et `update_property` créent et reconfigurent des relations (`targetBase`, `twoWay`) et des cumuls (`relation`, `fn`, `targetProperty`). Les droits restent ceux du jeton sur chacune des bases. `get_base` renvoie `optionColors` et la configuration des relations et cumuls.

### Corrigé
- **Image Docker** : mise à jour de `libpam`, `libzstd1` et `zlib1g` (vulnérabilités de gravité haute, correctifs Debian absents de l'image de base épinglée).

## [3.20.0] - 2026-11-26

### Ajouté
- **Connecteur MCP : bases** : cinq nouveaux outils. `list_bases`, `get_base` (colonnes, options, vues) et `query_rows` (filtres et tris, colonnes désignées par leur nom, options par leur libellé) en lecture ; `create_row` et `update_row` (portée `write`, compte lecteur exclu). Les outils rappellent l'API des bases avec le jeton de l'appelant : mêmes droits d'espace, mêmes validations, même journal d'audit. Le contenu des cellules est signalé comme non fiable.
- **Bloc « Workflow »** (menu `/`, groupe Diagrammes) : éditeur de schémas de processus fait maison, sans nouvelle dépendance. Nœuds Début, Étape, Décision (sorties Oui et Non), Fin et Note ; liens par glisser ou par le menu « Relier à… » ; libellés modifiables en place ; déplacement à la souris, au doigt ou au clavier ; rangement automatique, zoom, ajustement à l'écran, loupe plein écran, annuler et refaire par l'historique de la page, « Vue texte » pour les lecteurs d'écran. Rien ne s'exécute. Limite connue : en co-édition, le schéma entier est un seul attribut, donc la dernière modification enregistrée sur un même bloc l'emporte.
- **Workflow en plein écran et panneau d'explication** : le bouton « Agrandir » du bloc Workflow ouvre le schéma en plein écran, toujours modifiable (mêmes droits et même historique que dans la page ; Échap ferme, le focus revient au bouton ; lecture seule pour qui ne peut pas écrire). Un clic (ou Entrée) sur un nœud ouvre un panneau qui explique à quoi sert son type, ses paramètres (libellé, couleur) et ses connexions. Meilleure prise en charge des petits écrans : schéma ajusté à l'ouverture sans libellé trop petit, bloc plus haut dans la page quand la fenêtre le permet. Entrée ouvre le panneau ; F2 modifie le libellé en place.
- **Automatisations en schéma** : le panneau « Automatisations » d'une base a une bascule « Liste » / « Schéma ». Une automatisation s'y lit et s'y modifie en chaîne Déclencheur, Filtres, Actions (un seul déclencheur, chaîne linéaire, 5 actions au plus), avec les mêmes formulaires à listes fermées dans le panneau d'explication d'un nœud et l'enregistrement par les routes existantes (aucun changement serveur, aucune position enregistrée). Les nœuds prennent la couleur du dernier résultat du journal, avec l'état « en panne » ou « en pause » en texte ; ce que le serveur masque (base illisible) reste masqué et le schéma est alors en lecture seule.

### Corrigé
- **Écran de connexion** : les fournisseurs d'identité (Authentik, Google, SAML) sont présentés en tuiles carrées à coins arrondis avec leur logo, au lieu de gros boutons (nom en infobulle et pour les lecteurs d'écran). Demande de l'issue 159.

## [3.19.0] - 2026-11-20

### Corrigé
- **Membres d'un espace** : la liste des groupes est proposée dès l'ouverture, sans devoir taper pour découvrir qu'on peut en ajouter (les personnes se cherchent toujours à partir de 2 lettres). L'avertissement d'un espace public précise qu'il est visible des personnes non connectées.

### Ajouté
- **Animations de l'interface** : changements de vue, ouverture et fermeture des modales, menus et popovers (dont le menu « / »), palette de recherche, panneau de l'assistant, toasts, apparition échelonnée de l'arborescence et des listes (accueil d'espace, libellés, tâches, résultats). Courtes (0,15 à 0,35 s), elles ne bloquent jamais la saisie ni le clic ; aucune animation avec la préférence système « réduire les animations ». L'éditeur lui-même n'est pas animé. Bibliothèque GSAP intégrée au client (aucun CDN).
- **Icônes de page personnalisées** : une page peut avoir une image importée comme icône (sélecteur d'icône, « Importer une image » ; « Retirer l'image » pour revenir en arrière). PNG, JPEG, WebP ou GIF (pas de SVG), 512 Ko au plus, 8 à 1024 px de côté ; type vérifié sur le contenu du fichier, métadonnées (EXIF, GPS) retirées avant stockage, une seule image par page. Droit de lecture de la page vérifié à chaque affichage, y compris sur les pages partagées par lien. L'image compte dans le quota de stockage des pièces jointes ; elle est copiée avec la page, rangée dans `attachments/` à l'export ZIP, et supprimée avec la page. API : `PUT` et `DELETE /api/v3/pages/:id/icon-image` ; la valeur de `icon` vaut `img:<identifiant>`.

## [3.18.4] - 2026-11-18

### Ajouté
- **Connexion avec Google** : en plus du fournisseur OIDC principal, un second fournisseur Google (Authorization Code + PKCE, state et nonce à usage unique). Désactivé par défaut ; actif avec `GOOGLE_CLIENT_ID` et `GOOGLE_CLIENT_SECRET` (ou carte « Google » de Paramètres, Accès). Compte identifié par `google:<sub>`, jamais rattaché à un compte existant par adresse e-mail ; e-mail vérifié exigé ; liste de domaines autorisés (`GOOGLE_ALLOWED_DOMAINS`) obligatoire dès que le rôle par défaut n'est pas `none` (`reader` ou `editor`, jamais administrateur). Boutons de connexion selon `auth.providers` de `GET /api/v3/config`. Voir `docs/GOOGLE.md`.
- **Partage d'un espace par lien non répertorié** : un gestionnaire de l'espace ou un administrateur crée un lien en lecture seule, sans compte, qui donne accès à l'arborescence de l'espace, même privé (usage : envoyer un espace à un client). Jeton aléatoire de 256 bits dont seule l'empreinte est stockée (affiché une seule fois), expiration facultative, 20 liens actifs au plus par espace, révocation immédiate. Pages restreintes (et leur sous-arbre), bases, corbeille et espaces personnels exclus ; pas d'indexage. Désactivé par défaut : il faut le partage public de l'instance, le nouveau réglage « Autoriser le partage d'espaces entiers par lien » (Paramètres, Partages) et l'autorisation dans l'espace. Le lien cesse de fonctionner si son créateur est désactivé ou ne gère plus l'espace. API : `GET/POST /api/v3/spaces/:id/shares`, `DELETE /api/v3/spaces/:id/shares/:shareId`, `PUT /api/v3/admin/sharing/spaces`.

### Corrigé
- **Interface : Mes tâches** : la liste des tâches (dont celles en retard) n'est plus rejetée dans la colonne de droite ; la page s'affiche sur une seule colonne, sous le titre.
- **Interface : pages partagées** : une page ouverte par lien de partage défile de nouveau (le contenu au-delà de l'écran était inaccessible).

### Modifié
- **Connexion SSO principale** : un `sub` préfixé `local:`, `ldap:`, `saml:`, `scim:`, `google:` ou `dev-` est refusé (identifiants réservés) ; un compte désactivé est refusé dès le retour du fournisseur.
- **Base de données** : colonnes `login_states.provider` et `login_states.reauth`, ajoutées de façon idempotente (sans consommer de numéro de migration).

## [3.18.3] - 2026-11-17

### Ajouté
- **API : jetons limités à certains espaces** : un jeton peut être restreint à un ou plusieurs espaces (champ `spaceIds` à la création ; migration 37). La limite s'applique à toutes les routes (pages, recherche, IA, exports, bases, notifications, MCP, flux d'évènements) ; un objet hors périmètre répond 404 comme un objet inexistant. Un jeton limité ne porte pas la portée `admin`, ne crée pas d'espace ni d'automatisation. Un jeton dont tous les espaces ont été supprimés n'ouvre plus rien. La liste des jetons indique les espaces, le nombre de requêtes et la dernière utilisation.
- **Journal d'audit : actions faites par l'API** : création, modification, déplacement, corbeille, restauration, commentaires, exports et recherches faits par jeton sont journalisés (jamais de texte de page), avec un évènement agrégé `api.access` par jeton, famille de routes et fenêtre de 5 minutes, et les refus (`auth.denied`) bornés. Libellés français et champ `targetInfo` ajoutés ; export CSV : trois colonnes en fin de ligne (`label`, `target_type`, `target_title`).
- **Interface : « Déplacer vers… »** (page et arbre) avec recherche et clavier, filtre de pages à partir de 30 pages, loupe sur les schémas (Mermaid, PlantUML, Excalidraw, Draw.io), page « Sécurité » des paramètres.

### Corrigé
- **Recherche** : un titre égal à la requête passe en premier (sans casse ni accents), puis les titres qui la contiennent.
- **IA : fournisseur silencieux** : délais de premier octet et d'inactivité (60 s par défaut, `AI_FIRST_BYTE_TIMEOUT_MS`, `AI_IDLE_TIMEOUT_MS`) avec message clair.
- **Interface mobile** : zones tactiles de 44 px (cases, onglets de vue, boutons d'en-tête) ; la barre latérale suit l'espace d'une page ouverte directement.
- **IA : assistant de rédaction avec un modèle à raisonnement** : quand un fournisseur compatible OpenAI renvoie `finish_reason: length` sans aucun texte (le modèle a dépensé tout son budget de jetons en réflexion cachée), l'assistant affichait « Aucune proposition. » sans explication. Il affiche maintenant une erreur claire (« Le modèle n'a rien répondu : la limite de longueur a été atteinte… essayez un modèle sans raisonnement »). Une réponse tronquée après un début de texte est signalée comme chez Anthropic, et un flux sans aucun texte est une erreur. Le plancher de jetons de l'assistant passe de 500 à 2000. Même traitement pour « Demander à l'IA » et le chat.
- **Interface : lecture seule** : un lecteur qui ouvre une page ne déclenche plus d'enregistrement refusé (403), donc plus de « Échec de l'enregistrement » affiché sans rien avoir touché.
- **Co-édition : plus de version fantôme à l'ouverture** : ouvrir une page dont le contenu a été posé par l'API, un import ou un modèle ne crée plus de version et n'écrase plus « modifiée par ». L'éditeur complète les valeurs par défaut de son schéma et ajoute un paragraphe vide final ; le serveur compare désormais l'ancien et le nouveau contenu après une mise en forme commune (`server/src/lib/editor-defaults.ts`) et n'enregistre que les vrais changements. Un test vérifie que la liste des valeurs par défaut du serveur suit le schéma de l'éditeur.

### Modifié
- **Interface : paramètres regroupés** : les sections passent à 12 onglets (Compte, Partage, Recherche IA, Outils, Sécurité, Espaces, Utilisateurs et groupes, Authentification, Intégrations, Journal et conservation, Contenu, Instance) ; chaque partie garde son contrôle d'accès, les anciens liens (`/settings/scim`…) mènent à la bonne partie, et le contenu ne déborde plus en largeur.
- **Interface : lecture seule expliquée** : une page ou une base en lecture seule affiche un bandeau d'une phrase (ce que la personne peut faire, à qui demander) avec un badge contrasté (clair et sombre). Rien ne change pour un éditeur ni en mode Lecture choisi.
- **Interface : bases** : la base utilise toute la largeur disponible, un indice (ombre et barre de défilement) signale un tableau qui déborde, « Nouvelle ligne » est aussi en haut, et sur téléphone les actions secondaires passent dans un menu « Plus ».
- **Interface : « Mes tâches »** : tâches regroupées par échéance (en retard, aujourd'hui, cette semaine, plus tard, sans échéance, terminées), retards signalés en texte et en couleur, état vide expliqué en mots simples.

## [3.18.2] - 2026-11-13

### Corrigé
- **Interface : connexion** : le bouton « Se connecter » ouvre l'écran de connexion quand plusieurs méthodes sont actives (SSO et compte local), au lieu d'aller directement chez le fournisseur d'identité ; l'adresse de retour est conservée.
- **Interface : permissions** : le cadenas de la page est mis en évidence quand la page est restreinte (restriction propre ou héritée).
- **Interface : visiteur sans compte** : un lien vers une page qui n'est pas publique (base, page restreinte) affiche « Page non publique » au lieu de « Page supprimée ».

## [3.18.1] - 2026-11-12

### Ajouté
- **Bases : lecture paginée des lignes** : `GET /api/v3/bases/:id/rows` rend `{ items, total, nextCursor }`. Sans paramètre, toutes les lignes (comme `GET /api/v3/bases/:id`) ; avec `limit` (500 au plus) et `cursor`, une page dans l'ordre de la base. Formules et cumuls calculés comme en lecture complète ; filtres et tris des vues toujours appliqués par le client.
- **Automatisations : libellés des valeurs fixes** : champ `labels` (`people` : identifiant -> nom, `pages` : identifiant -> titre) dans chaque automatisation rendue, seulement pour ce que la personne qui lit peut voir, `null` sinon.

### Corrigé
- **Erreurs de l'API v3** : le code métier d'une erreur (`code: "restricted"` des partages publics, du flux iCalendar et des formulaires) n'est plus écrasé par la catégorie générique `http` ; sans code métier, `code` garde sa valeur (`http`, `validation`, `internal`). Les formulaires gardent aussi `reason`.
- **Notifications et recherche** : quand des pages devenues restreintes sont écartées, la page de résultats est remplie par une boucle bornée (tours et lignes lues plafonnés) ; si le plafond est atteint, le curseur des notifications reprend après la dernière ligne lue au lieu de perdre la suite. La recherche et l'assistant (RAG) relisent de même au-delà des premiers résultats illisibles.
- **Sécurité (documentation)** : décision D8 ajoutée aux limites connues (`GET /pages/:id/mentionable` inchangée).
- **Interface : boutons de ligne dans la chronologie** : la fiche d'une barre (clic ou Entrée) porte les boutons de ligne, comme celle du calendrier ; le « Tableau des dates » a une colonne « Boutons ». Le focus revient à la barre ou reste sur le bouton après l'exécution.
- **Interface : automatisations** : une personne ou une page choisie comme valeur fixe s'affiche par son nom ou son titre (champ `labels`), au lieu de « Personne déjà choisie » ou « Page déjà choisie » ; le texte générique reste quand le serveur ne le donne pas.
- **Interface : notifications** : une page courte ou vide accompagnée d'un curseur n'est plus prise pour la fin de la liste ; le chargement continue (5 requêtes au plus), puis un bouton « Charger plus » prend le relais.
- **Interface : formulaires** : la confirmation d'une base restreinte reconnaît le code métier dans `code` comme dans `reason`.

## [3.18.0] - 2026-11-11

### Ajouté
- **Bases : automatisations et boutons de ligne** : déclencheurs « ligne ajoutée », « propriété modifiée » (avec filtres de vue), « récurrence » (chaque heure, jour, semaine ou mois, dans un fuseau horaire) et « bouton » sur chaque ligne ; actions « modifier une propriété » (valeur fixe, date du jour, personne qui déclenche), « ajouter une ligne » (dans la base ou une autre base modifiable), « notifier » (personnes nommées ou colonne Personne) et « webhook ». Une automatisation n'en déclenche jamais une autre. Elle agit avec les droits de son auteur (la dernière personne qui a défini son déclencheur ou ses actions), revérifiés à chaque exécution : compte désactivé, accès perdu ou rôle réduit la suspendent. Un bouton agit avec les droits de la personne qui clique, qui doit pouvoir modifier la base. Coupe-circuits : pause après 5 erreurs consécutives ou au-delà de 20 exécutions par minute (200 par heure) ; 60 exécutions par minute et par base. Plafonds : 20 automatisations par base, 5 actions, 100 lignes touchées par exécution, 20 destinataires. Une colonne, une option ou une base cible disparue met l'automatisation en panne sans rien écrire. Webhooks d'automatisation désactivés par défaut (réglage d'administration), jamais depuis un espace personnel, envoyés par le garde réseau, signés, avec des identifiants seulement ; adresse et secret chiffrés, jamais rendus (origine seulement ; secret montré une fois). Historique des 50 dernières exécutions (codes et nombres, sans contenu) et journal d'audit (`base.automation.*`). Les automatisations ne sont pas copiées avec une base. `GET/POST /api/v3/bases/:id/automations`, `PATCH/DELETE .../automations/:aid`, `GET .../automations/:aid/runs`, `POST .../automations/:aid/run`, `POST .../automations/:aid/webhook-secret`, `GET/PUT /api/v3/admin/automations` ; champ `buttons` ajouté à `GET /api/v3/bases/:id` ; notification de type `automation`. Migration v35.
- **Interface des automatisations** : bouton « Automatisations » dans la barre d'outils d'une base (droit d'écriture) : liste avec état et raison en clair (pause, suspension, panne), création et modification par formulaires à listes fermées (colonnes, options, personnes, fréquences, fuseaux), activation, suppression, journal d'exécution, secret de webhook affiché une seule fois avec copie. Boutons de ligne dans le tableau (colonne « Boutons »), le menu des cartes Kanban et la fiche du calendrier, avec le résultat annoncé. Notification « Une automatisation vous a notifié ». Réglage d'administration « Webhooks d'automatisation » (Paramètres, Webhooks), désactivé par défaut.
- **Bases : formulaires** (serveur) : jusqu'à 10 formulaires par base ; chaque question remplit une colonne (types qu'un modèle de ligne remplit : ni formule, cumul, relation, ID unique ni colonne dérivée), avec libellé, caractère obligatoire, titre, description et message de remerciement en texte brut. Lien public par jeton (192 bits, empreinte seule conservée, montré une seule fois, révocable et renouvelable), mode « réservé aux comptes » par défaut ou « anonyme » sur choix explicite (sans colonne Personne ni Page). La réponse devient une ligne, validée comme une écriture normale ; créée par le compte, ou par personne en anonyme. La page publique ne reçoit que la configuration, jamais une ligne ni un nom. Désactivé par défaut pour l'instance (réglage d'administration) et pour chaque espace (administrateur), jamais dans un espace personnel ; couper l'un ou l'autre, mettre la base à la corbeille, la changer d'espace, passer le formulaire en anonyme ou désactiver le compte qui a créé le lien révoque le lien, qui ne vaut d'ailleurs que tant que ce compte peut modifier la base ; une base restreinte demande une confirmation et une restriction changée ferme le formulaire. Anti-robot maison (champ piège, ticket signé HMAC à usage unique, délai minimal de 3 secondes), 5 envois par minute par adresse (préfixe /64 en IPv6), 100 réponses par heure par formulaire et 200 par base, aucune réponse au-delà de 80 % des plafonds de lignes et de taille de la base (place gardée aux membres), corps de 32 Kio, valeurs de 4 000 caractères au plus. Les automatisations « ligne ajoutée » agissent avec les droits de leur auteur ; une réponse ne peut pas les mettre en pause. Notification facultative et regroupée au rédacteur (type `form`) ; les notifications `form` et `automation` n'enregistrent plus la personne qui a répondu ou déclenché. Audit sans contenu (`base.form.*`, `settings.forms`, `space.forms`) ; une réponse anonyme n'y garde ni compte ni adresse, et le journal du serveur ne garde pas l'adresse IP des requêtes de formulaire. Les sauvegardes ne gardent pas les liens. `GET/POST /api/v3/bases/:id/forms`, `PATCH/DELETE .../forms/:fid`, `POST/DELETE .../forms/:fid/link`, `GET/PUT /api/v3/admin/forms`, `GET/POST /api/v3/public/forms/:jeton`, champ `forms` des espaces (`PATCH /api/v3/spaces/:id`). Migration v36.
- **Interface des formulaires** : bouton « Formulaires » dans la barre d'outils d'une base (droit d'écriture) : état en clair (désactivé par l'instance, par l'espace, espace personnel, base restreinte à confirmer), liste avec mode, état du lien et nombre de réponses, création et modification (titre, description, remerciement, mode comptes ou anonyme avec avertissement, notification, choix, ordre, libellé et caractère obligatoire des questions parmi les colonnes admises), lien créé, renouvelé ou révoqué, adresse montrée une seule fois avec copie. Page publique `/form/<jeton>` sans barre latérale : rendu de chaque type de colonne, délai minimal respecté à l'envoi sans bloquer la saisie, erreurs par question liées au champ, écran de remerciement, écrans « formulaire fermé » et « connexion requise » (retour au formulaire après connexion locale, LDAP ou OIDC), thèmes clair et sombre, téléphone. Réglage d'administration « Formulaires » (désactivé par défaut) et case « Autoriser les formulaires des bases » dans les paramètres d'un espace. Notification « Nouvelle réponse à un formulaire ».

## [3.17.0] - 2026-11-10

### Ajouté
- **Bases : vue Graphique** : barres, lignes et anneau, regroupés par une colonne (sélection, statut, multi-sélection, case, date par jour, semaine, mois ou année, plage, personne, texte, créé le, créé par) avec nombre, somme, moyenne, minimum ou maximum d'une colonne numérique ; 50 groupes au plus, le reste en « Autres ». Calculé par le serveur sur les valeurs que la personne voit, après les filtres de la vue (`GET /api/v3/bases/:id/views/:viewId/chart`). Accessible : barres focalisables, valeurs écrites, « Tableau des valeurs » équivalent.
- **Bases : nouveaux types de colonne** : adresse web (http et https seulement, sans identifiants), courriel, téléphone ; créé le, modifié le, créé par, modifié par (lecture seule) ; **ID unique** (préfixe facultatif, numéro monotone jamais réutilisé, même si la colonne est recréée) ; **plage de dates** (début et fin), lue par la chronologie, le calendrier, le flux iCalendar, « Mes tâches » et le décalage des dépendances. Les liens sont construits sans HTML, avec `rel="noopener noreferrer nofollow"`. Migration v34.
- **Bases : modèles de ligne** : 20 par base, créés depuis une ligne existante, utilisables depuis « Nouvelle ligne ». Sans formule, relation, ID unique ni colonne dérivée ; les valeurs sont revalidées avec les droits de la personne à l'application.
- **Formules** : `dateAdd`, `formatDate` (AAAA, MM, JJ), `day`, `weekday`, `listCount`, `listHas` (multi-sélection) et trois fonctions d'expressions régulières, `regexTest`, `regexExtract`, `regexReplace`. Le moteur est maison, à temps linéaire (sans retour arrière, références arrière ni `{n,m}`) ; un budget de 3 millions de pas par lecture borne le coût. Les listes (`map`, `filter`…) restent à venir.

## [3.16.0] - 2026-11-10

### Ajouté
- **Bases : vue Calendrier** : mois et semaine (lundi premier), événements sur plusieurs jours, colonnes de début et de fin au choix (par défaut celles des réglages de la base), couleur par statut, « +N de plus », ajout d'une ligne en cliquant un jour. Déplacement à la souris ou au clavier (Alt + flèches), grille navigable aux flèches et « Liste par date » équivalente pour lecteur d'écran.
- **Bases : flux iCalendar** : adresse secrète par base (jeton de 192 bits, jamais conservé : seule son empreinte l'est, montré une seule fois, révocable ou renouvelable) pour s'abonner depuis un agenda. Le flux ne contient que le titre et les dates des lignes. Il n'est servi que si le partage public est actif pour l'instance et l'espace, que la base n'est pas en corbeille et que sa restriction n'a pas changé ; il est supprimé avec la corbeille, un changement d'espace, la coupure du partage et la désactivation ou suppression du compte de son créateur. Création et renouvellement par session web (pas de jeton d'API) ; une base restreinte demande une confirmation. `GET/POST/DELETE /api/v3/bases/:id/ical`, `GET /ical/:jeton.ics`. Les sauvegardes n'incluent pas les flux : à recréer après une restauration. Migration v33.
- **Mes tâches** : page `/tasks` et entrée de la barre latérale (pastille des tâches en retard) : les lignes qui vous sont assignées par une colonne Personne, dans toutes les bases que vous pouvez lire, triées en retard puis par échéance, filtre « à faire / toutes ». `GET /api/v3/my-tasks`.
- **Progression d'une base** : barre « N sur M terminées » dans l'en-tête d'une base (colonne Statut : dernière option = terminé ; à défaut, première colonne case à cocher). Champ `progress` ajouté à `GET /api/v3/bases/:id`.

## [3.15.0] - 2026-11-09

### Ajouté
- **Bases : relations et cumuls** : colonne Relation vers une autre base (50 liens par cellule, 10 relations par base), à sens unique ou double (la colonne miroir « Relation » est créée dans la base cible ; il faut pouvoir écrire dans la cible). Une ligne liée n'apparaît que si la personne lit la base cible. Colonne Cumul (compter, somme, moyenne, min, max, pourcentage coché), calculée par le serveur sur les seules lignes lisibles, sans cumul de cumul. Copier une base retire ses relations vers d'autres bases. Export CSV : titres liés et nombres. Migration v32.
- **Bases : sous-éléments et dépendances** : lignes parentes (4 niveaux au plus, repliables), « Bloqué par » (10 par ligne, sans cycle), décalage automatique des dates en cascade (20 niveaux, 200 lignes au plus ; tout ou rien). Réglages de la base : sous-éléments, dépendances, colonnes de début et de fin. `PATCH /api/v3/bases/:id/settings` ; la réponse de `PATCH .../rows/:rowId` ajoute `row` et `shifted` (compatible).
- **Bases : vue Chronologie** : barres entre deux colonnes date, échelles jour, semaine, mois, trimestre, aujourd'hui, regroupement, couleur par statut, flèches de dépendance. Déplacement et étirement à la souris ou au clavier (flèches, Maj + flèches), et « Tableau des dates » équivalent pour lecteur d'écran.
- **Icône BeNote** : le « N » violet du logo est proposé dans le sélecteur d'icônes des pages et des espaces.

### Corrigé
- **Suppression des blocs** : un bloc synchronisé, dépliable ou une colonne se supprime au clavier (Retour arrière ou Suppr dans un bloc vide ; pour un bloc avec texte, une première frappe le sélectionne, la suivante le supprime).
- **Icône d'un espace** : un emoji comme icône d'espace n'apparaissait pas dans le sélecteur d'espaces.
- **Dépôt** : les liens symboliques `node_modules` versionnés par erreur sont retirés, `.gitignore` les couvre.

## [3.14.1] - 2026-11-09

### Ajouté
- **Blocs synchronisés** : un bloc « source » (menu `/`, « Bloc synchronisé ») se place dans une page ; ses copies (« Copie d'un bloc synchronisé », ou collage du lien copié) l'affichent en lecture seule dans d'autres pages, toujours à jour. Une copie ne stocke que l'identifiant du bloc, jamais son contenu : si la source est introuvable, supprimée ou illisible pour la personne, la copie affiche le même bloc neutre, sans titre ni indice de la page. `GET /api/v3/synced-blocks/:id` (même contrôle de lecture que la page source, 404 identique dans tous les cas). Aucune fuite par la recherche, l'IA, les notifications, les versions ni l'export des données ; les exports, la page partagée et le rendu pour moteurs de recherche ne résolvent une copie que si la source est lisible dans ce contexte. Identifiants réservés à vie (une page ne peut pas reprendre celui d'une autre), régénérés à la duplication, à la copie vers un espace, aux modèles et aux imports ; imbrication interdite, 20 blocs par page, 200 identifiants par page. En co-édition, un conflit d'identifiant ou un dépassement ne bloque jamais l'enregistrement. Migration v30.
- **Liste de cases** : menu `/`, « Liste de cases » : des cases à cocher dont le texte coché n'est ni barré ni estompé (la « Liste de tâches » garde son texte barré). Attribut `checklist` de la liste, enregistré dans la page ; export Markdown inchangé (`- [x]`). Pour passer une liste existante en liste de cases, utiliser l'entrée du menu `/` dans la liste.

### Modifié
- **Journal d'audit : jeton d'API** : quand une action vient d'un jeton d'API (outil, agent), le journal affiche le compte propriétaire suivi du nom du jeton (« Sylvain Leclerc (jeton « Hermes ») »), pour distinguer un outil d'une personne. Évènements : `actor.via` (`type`, `id`, `name`), ajout compatible du schéma `notabene.audit/1` ; export CSV : colonne `via_token` en dernière position. Le nom du jeton est conservé à sa suppression et retiré à l'effacement du compte. Migration v31 (colonnes `token_id`, `token_name`).
- **Paramètres** : le contenu des pages de paramètres occupe toute la largeur de l'écran (il était limité à 760 px).

### Corrigé
- **Sélecteur d'icône d'un espace** : le menu d'icônes s'ouvrait derrière la boîte de dialogue « Paramètres de l'espace » (et restait inerte) ; tout menu ouvert depuis une boîte de dialogue s'y affiche maintenant. Le bouton d'icône a un nom accessible, et la case « Autoriser le partage public par lien » ne colle plus son explication.
- **Notes de version tronquées** : chaque ligne de notes (écran « À propos », mise à jour disponible) était coupée à 600 caractères ; la limite passe à 4 000.

## [3.14.0] - 2026-11-09

### Ajouté
- **Déploiement isolé** : guide `docs/DEPLOIEMENT-ISOLE.md` (image transférée par `docker save`, réglages à connaître) et exemple `docker-compose.isole.yml`. Un nouveau job de CI, `isole`, fait tourner l'application sur un réseau Docker sans sortie, exécute un parcours complet et échoue si une sonde détecte une tentative de connexion ou de résolution DNS vers l'extérieur (avec un témoin positif qui vérifie la sonde).
- **Journal d'audit : filtres, pagination et export** : `GET /api/v3/admin/audit/events` (filtres par action exacte ou famille `auth.`, auteur, cible, issue, plage de dates ; pagination par curseur) renvoie les évènements dans un format stable et documenté (`notabene.audit/1` : `id`, `timestamp` ISO 8601, `action`, `outcome`, `actor`, `target`, `ip`, `meta`). `GET /api/v3/admin/audit/export?format=csv|json` produit l'export en flux, par lots, plafonné à 100 000 lignes, avec neutralisation des formules dans le CSV ; l'export est journalisé (`audit.export`). `GET /api/v3/admin/audit` garde sa forme et accepte les mêmes filtres. Aucun secret ni texte de page ne sort : `meta` est filtré.
- **Envoi du journal d'audit vers un SIEM** : webhook signé HMAC-SHA256 (mêmes en-têtes et protections SSRF que les webhooks, aucune redirection), configurable dans les paramètres (section `siem` : adresse, familles d'actions, secret chiffré jamais renvoyé ; ressaisie du mot de passe et test d'envoi exigés) ou par `SIEM_URL`, `SIEM_SECRET`, `SIEM_ACTIONS`. File reprise sur le journal lui-même (lots chaînés, corps de 1 Mo au plus), nouvel essai avec délai croissant sans abandon (alerte `audit.siem.failing` au 10e échec), aucun évènement sauté lors d'un changement de configuration, évènement d'arrêt envoyé à l'ancien collecteur. État : `GET /api/v3/admin/audit/siem`. Sortie standard en JSON, une ligne par évènement, avec `AUDIT_STDOUT=true`.
- **Durées de conservation** : `GET /api/v3/admin/retention` (lecture seule) donne les durées effectives (journal, adresses IP, corbeille, notifications, chat IA, sessions…) avec une description. Voir `docs/AUDIT.md` et `docs/RGPD.md`.
- **Interface du journal d'audit** : dans Paramètres, le journal se filtre (action ou famille, issue, personne, cible, dates), se pagine (« Voir plus ») et s'exporte en CSV ou JSON avec les filtres saisis ; nouvelles sections « Envoi au SIEM » (état de l'envoi, configuration testée avant l'enregistrement) et « Conservation » (durées en lecture seule).
- **Vérification de page (serveur)** : des vérificateurs désignés (10 au plus, comptes actifs qui lisent la page) confirment qu'une page est à jour, avec un intervalle facultatif (1 à 3650 jours) qui fixe l'échéance. Statut calculé par le serveur : `none`, `pending` (jamais vérifiée), `verified`, `expiring` (échéance dans 7 jours ou moins), `expired` ; `modifiedSinceVerification` signale une page modifiée depuis, sans invalider la vérification. Configurer ou retirer : qui peut modifier la page ; marquer vérifiée : un vérificateur désigné (un lecteur peut l'être) ou un administrateur, qui lit encore la page ; un jeton d'API doit alors porter la portée `write`. Rappel par notification (et e-mail selon la préférence des commentaires) aux vérificateurs qui lisent la page, une seule fois au passage en `expiring` puis en `expired`, sans autre contenu que le titre. Routes `GET`, `PUT`, `DELETE /api/v3/pages/:id/verification`, `POST /api/v3/pages/:id/verification/verify`, `GET /api/v3/verifications?scope=mine|all` (pages à revoir, `all` réservé aux administrateurs, pagination par curseur, pages illisibles exclues). Journal d'audit `verification.set`, `verification.clear`, `verification.verify` sans contenu. Incluse dans l'export des données personnelles ; à l'effacement d'un compte, ses désignations disparaissent et ses vérifications restent sans auteur. Migration v27. Voir `docs/RGPD.md`.
- **Vérification de page (interface)** : pastille de statut sous le titre (Vérifiée jusqu'au JJ/MM, Arrive à échéance, Vérification expirée, En attente de vérification, et « modifiée depuis la vérification »), mise à jour en temps réel ; fenêtre « Vérification » depuis la pastille ou le menu « … » de la page (vérificateurs, dernière vérification, échéance, « Marquer comme vérifiée », choix des vérificateurs et de l'intervalle, retrait) ; liste « Pages à revoir » dans la barre latérale (mes pages, et toutes pour les administrateurs, filtres par statut) ; rappels de vérification dans les notifications.
- **Accusé de lecture (serveur)** : qui peut modifier une page y demande un accusé de lecture ; chaque personne qui lit la page confirme explicitement « J'ai lu » (rien n'est enregistré à l'ouverture d'une page). Un nouvel accusé remplace le précédent, ce qui permet de reconfirmer après une modification (`modifiedSinceAck`) ; chacun peut retirer le sien. La liste des lecteurs (nom, date, page modifiée depuis), paginée par curseur, n'est visible que de la personne qui a demandé, de l'auteur de la page et des administrateurs ; les autres ne voient ni nom ni nombre. Comptes désactivés et personnes qui ne lisent plus la page non listés. Retirer la demande efface tous les accusés. Routes `GET`, `PUT`, `DELETE /api/v3/pages/:id/read-receipt`, `POST` et `DELETE /api/v3/pages/:id/read-receipt/ack`, `GET /api/v3/pages/:id/read-receipt/readers` ; un jeton d'API doit porter la portée `write` pour accuser réception. Événement temps réel `page.read-receipt` (sans nom pour un accusé), pas de webhook. Journal d'audit `read-receipt.request` et `read-receipt.clear` (avec le nombre d'accusés effacés), aucun audit par accusé. Inclus dans l'export des données personnelles ; à l'effacement d'un compte, ses accusés disparaissent et ses demandes restent sans auteur ; aucune purge automatique. Migration v28. Voir `docs/RGPD.md` (suivi individuel).
- **Accusé de lecture (interface)** : bandeau sous le titre quand un accusé est demandé (« J'ai lu », « Lu le JJ/MM/AAAA », « Lu avant la dernière modification » avec « Confirmer à nouveau »), qui indique avant le clic qui verra l'accusé ; fenêtre « Accusé de lecture » depuis le menu « … » de la page pour demander ou retirer la demande (confirmation avec le nombre d'accusés effacés), retirer son accusé et, pour le demandeur, l'auteur et les administrateurs, consulter la liste paginée des lecteurs.
- **Provisionnement SCIM 2.0 (serveur)** : `/scim/v2` (`Users`, `Groups`, `ServiceProviderConfig`, `ResourceTypes`, `Schemas`) pour créer, mettre à jour, désactiver les comptes et gérer des groupes depuis le fournisseur d'identité (Authentik, Entra ID). Liste avec filtre `attribut eq valeur` et pagination `startIndex`/`count`, `PATCH` au format RFC 7644, erreurs au format SCIM. Désactivé par défaut (`404`) ; jeton dédié `nbscim_…` (affiché une fois, stocké haché, comparé à temps constant, nommé, à durée limitée, révocable, dix au plus) qui n'ouvre rien d'autre, et que ni session ni jeton d'API ne remplacent ; limitation de débit propre (`SCIM_RATE_LIMIT_PER_MINUTE`). Rôle fixé par le réglage (lecteur ou rédacteur), jamais administrateur ; comptes administrateurs invisibles ; aucun mot de passe ; `active: false` et `DELETE` désactivent le compte, ferment ses sessions et révoquent ses jetons d'API, sans supprimer de contenu. L'`externalId` devient l'identifiant OIDC du compte créé (correspondance native avec Authentik) ; un compte OIDC existant non administrateur est rattaché ; `externalId` immuable une fois défini ; SCIM ne réactive que les comptes qu'il a désactivés ; un compte promu administrateur quitte les groupes SCIM ; conflits `409` sans détail. Groupes gérés par SCIM marqués comme tels (`scim: true` dans `GET /api/v3/groups`), non modifiables depuis Notabene, noms uniques avec les groupes locaux. Administration : `GET /api/v3/admin/scim`, `PUT /api/v3/admin/scim/settings`, `POST` et `DELETE /api/v3/admin/scim/tokens` (session d'administrateur, ressaisie du mot de passe). Journal d'audit `scim.*` avec l'acteur SCIM et le jeton utilisé, sans valeur reçue. Rattachement SCIM inclus dans l'export des données personnelles. Migration v29. Voir `docs/SCIM.md` et `docs/RGPD.md`.
- **Provisionnement SCIM 2.0 (interface)** : section Paramètres > Provisionnement SCIM (administrateurs) : adresse du service à copier, état, origine du réglage (interface ou environnement), rôle des comptes créés (lecteur ou rédacteur), nombre de comptes et de groupes gérés. Activation et création de jeton avec ressaisie du mot de passe ; en `CONFIG_LOCKED`, activation et rôle en lecture seule avec explication. Jeton affiché une seule fois dans un cadre avec copie et avertissement, jamais conservé dans le navigateur ; liste des jetons (nom, préfixe, expiration, dernière utilisation, état), révocation avec confirmation. Dans Groupes, les groupes gérés par SCIM portent la pastille « Géré par SCIM » et leurs membres sont en lecture seule (suppression permise). Libellés et famille `scim.` dans le journal d'audit.

### Corrigé
- **Page au titre long introuvable** : l'adresse lisible d'une page dont le titre dépasse une cinquantaine de caractères (titre tronqué à 60 caractères plus l'identifiant) n'était pas reconnue par l'interface, qui affichait « Page introuvable », par exemple en suivant un lien `/p/<identifiant>` d'un e-mail.

### Attention à la mise à jour
- Migration v27 (automatique) : nouvelles tables `page_verifications` et `page_verifiers` ; la table `notifications` est reconstruite (mêmes lignes) pour accepter les types `verification.expiring` et `verification.expired`. Retour arrière : restaurer la sauvegarde prise avant la mise à jour, ou supprimer les deux tables et les notifications de ces types puis reconstruire `notifications` avec l'ancienne contrainte.
- Migration v28 (automatique) : nouvelles tables `page_read_requests` et `page_read_receipts`, aucune donnée existante modifiée. Retour arrière possible en supprimant ces deux tables (ou en restaurant la sauvegarde prise avant la mise à jour).
- Migration v29 (automatique) : nouvelles tables `scim_tokens`, `scim_users` et `scim_groups`, aucune donnée existante modifiée. Retour arrière possible en supprimant ces trois tables (ou en restaurant la sauvegarde prise avant la mise à jour).

## [3.13.1] - 2026-11-08

### Ajouté
- **MCP complet** : le serveur MCP (`POST /mcp`) peut maintenant modifier une page (`update_page` : titre, icône, texte ajouté à la fin ou remplacé, avec `expectedVersion` pour ne pas écraser une modification faite entre-temps), la déplacer (`move_page`, y compris vers un autre espace), la mettre à la corbeille ou la restaurer (`trash_page`, `restore_page`), lire ses informations sans contenu (`get_page_info`) et gérer ses commentaires (`list_comments`, `add_comment`, `resolve_comment`). Tout passe par l'API v3 avec le jeton de l'appelant : portées, rôles et droits de page s'appliquent comme ailleurs. Les outils qui peuvent écraser ou supprimer sont annoncés avec `destructiveHint`. Voir `docs/MCP.md`.
- **Chat IA avec historique** : `POST /api/v3/ai/chat` (SSE : `conversation`, `sources`, `delta`, `done`, `error`) poursuit une conversation propre à chaque personne, avec les derniers échanges (12 messages, 24 000 caractères au plus) et, si elle est ouverte depuis une page lisible, le texte de cette page (8000 caractères) en plus des extraits trouvés par la recherche. Lecture seule, réponses sourcées ; pages et historique traités comme des données, jamais comme des instructions. Le message est enregistré dès l'envoi, la réponse seulement si le flux va à son terme. Gestion : `GET /api/v3/ai/conversations` (pagination par curseur), `GET` et `DELETE /api/v3/ai/conversations/:id`, `DELETE /api/v3/ai/conversations` (toutes les siennes). Conversations invisibles des autres comptes (404), réservées aux sessions navigateur (pas de jeton d'API). Plafonds : 100 conversations par personne (la plus ancienne est supprimée), 200 messages par conversation (409). Conservation : `AI_CHAT_RETENTION_DAYS` (90 jours sans activité, de 1 à 3650). Incluses dans l'export des données personnelles, effacées avec le compte. Journal d'audit `ai.chat` et `ai.chat.delete` sans aucun contenu. Migration v26. Voir `docs/RGPD.md`.

### Documentation
- **`docs/IA.md`** : configurer le fournisseur IA (Ollama local, Ollama Cloud, Claude, compatible OpenAI), champs à remplir, modèles gratuits d'Ollama Cloud (relevé du 6 novembre 2026), modèle conseillé, erreurs 401, 402, 404 et 429, et précision que la liste de modèles chargée est celle du fournisseur et non celle accessible au compte.

### Corrigé
- **Service de mise à jour** : si la nouvelle version n'est pas jugée saine et que l'ancienne ne peut pas relire la base déjà migrée, la nouvelle version est remise en place au lieu de laisser le site à l'arrêt (bad gateway). Délai de santé porté de 120 à 300 s, et les dernières lignes du journal de la version en échec sont copiées dans `journalctl -t notabene-updater`. Après mise à jour, recopier `scripts/updater/notabene-updater.sh` sur l'hôte.
- **Erreurs du fournisseur IA plus claires** : un `402` indique maintenant des crédits insuffisants ou un modèle non inclus dans l'offre, un `400` ou `422` renvoie au nom du modèle et à l'URL, un `5xx` signale une panne du fournisseur, au lieu d'un simple « Erreur du fournisseur (402) ».
- **Réglages IA, « Enregistrer et tester »** : le résultat du test n'apparaissait nulle part, car la page se redessinait après l'enregistrement. Le résultat s'affiche maintenant à côté du bouton et dans une notification, en cas de réussite comme d'échec.

### Attention à la mise à jour
- Migration v26 (automatique) : nouvelles tables `ai_conversations` et `ai_messages`, aucune donnée existante modifiée. Retour arrière possible en supprimant ces deux tables (ou en restaurant la sauvegarde prise avant la mise à jour).

## [3.12.0] - 2026-11-05

### Ajouté
- **Recherche dans les pièces jointes** : la recherche (palette de commandes, `GET /api/v3/search`) trouve aussi les mots contenus dans les PDF, documents Word (.docx) et fichiers texte joints aux pages, et le nom des fichiers. Le texte est extrait en tâche de fond, une pièce jointe à la fois, avec le même processus isolé que l'import de documents ; un fichier illisible, protégé ou trop gros est simplement ignoré. Index distinct (`attachments_fts`). Un résultat n'est montré qu'aux personnes qui lisent la page porteuse (droits d'espace et de page, corbeille exclue) ; le texte extrait n'est jamais renvoyé, seulement un extrait balisé et le nom du fichier. Les pièces jointes déjà présentes sont rattrapées au premier démarrage. `ATTACHMENT_INDEX=false` désactive l'extraction. Migration v25. Voir `docs/RGPD.md` (texte dérivé gardé en base).

### Attention à la mise à jour
- Migration v25 (automatique) : nouvelles tables du texte des pièces jointes ; l'extraction des fichiers existants se fait ensuite en tâche de fond. Elle ne se défait pas : en cas de retour arrière, restaurez la sauvegarde prise avant la mise à jour.

## [3.11.1] - 2026-11-05

La 3.11.0 n'a pas été publiée (son tag avait été posé sur un commit antérieur au changement de version) : cette version en reprend tout le contenu.

### Ajouté
- **Pièces jointes** : un fichier quelconque se joint à une page (un seul par envoi). Il est rangé sur le disque sous un identifiant aléatoire (`DATA_DIR/attachments`), son type est reconnu sur ses octets (jamais d'après le nom ni le type annoncé), son nom d'origine est assaini. Seules les images raster s'affichent dans le navigateur ; tout le reste est proposé au téléchargement, sans exécution possible (`nosniff`, CSP `sandbox`). Le droit de lecture de la page est revérifié à chaque téléchargement ; un lien de partage public couvre les pièces jointes des pages qu'il partage. Requêtes partielles (`Range`, réponses 206 et 416) pour la lecture vidéo et audio. Plafonds réglables : `ATTACHMENT_MAX_MB` (25), `ATTACHMENTS_TOTAL_MB` (5120), `ATTACHMENT_USER_MB` (1024), `ATTACHMENT_UPLOAD_IDLE_SECONDS` (30). Fichiers effacés du disque avec la pièce jointe, la page ou l'espace. Migration v19. Nouvelles routes `/api/v3/pages/:id/attachments`, `/api/v3/attachments/:id`, `/api/v3/public/shares/:token/attachments/:id`.
- **Sauvegardes avec les pièces jointes** : `backup.js backup` copie aussi les fichiers référencés par la base (dossier `notabene-….attachments` à côté de la base), chiffrés pour la même clé age si la sauvegarde l'est ; les fichiers inchangés sont partagés entre sauvegardes par lien physique. `verify` contrôle la présence et l'empreinte de chaque fichier et signale ceux qui manquent. `restore` restaure les fichiers sans rien écraser (fichier différent mis en quarantaine) et refuse de remplacer la base s'il en manque, sauf `--allow-missing`.
- **Import Notion** : une archive ZIP exportée de Notion au format « Markdown & CSV » s'importe dans un espace, par toute personne qui peut le modifier, sous une page au choix. Simulation d'abord (`dryRun=true`, rien n'est créé), puis import en une seule transaction. Hiérarchie conservée, identifiants Notion retirés des titres, liens internes réécrits vers les nouvelles pages, callouts, tableaux, images et fichiers joints (devenus pièces jointes, type reconnu sur les octets). Une base devient une base BeNote (colonnes en texte, lignes reliées à leur page) si elle tient dans les plafonds, sinon un tableau. Rapport fichier par fichier (importé, ou écarté avec son motif), relisible ensuite par son auteur. Défenses de l'archive : taille, volume décompressé, nombre de fichiers, taux de compression (bombe ZIP), chemins `..` ou absolus, liens symboliques, noms réservés, archive imbriquée sur un seul niveau ; rien n'est décompressé sur le disque. Plafonds réglables : `IMPORT_ZIP_MAX_MB` (200), `IMPORT_ZIP_UNCOMPRESSED_MB` (1024), `IMPORT_ZIP_MAX_ENTRIES` (10000), `IMPORT_ZIP_MAX_RATIO` (100). Format HTML de Notion et Confluence non pris en charge. Écran « Importer depuis Notion » dans le menu de l'espace : choix du ZIP et de l'emplacement, simulation, import, rapport filtrable fichier par fichier, historique ; limites : un seul import à la fois pour l'instance, import synchrone. Migration v23. Nouvelles routes `POST /api/v3/spaces/:id/import/notion`, `GET /api/v3/imports`, `GET /api/v3/imports/:id`. Voir `docs/IMPORT.md`.
- **Import de documents Word et PDF** : un fichier `.docx` ou `.pdf` devient une page (menu de l'espace, « Importer un document »), avec simulation puis import et rapport, comme pour Notion. Word : titres, gras et italique, listes, tableaux, liens `http(s)`, images jointes à la page. PDF : texte seulement, par paragraphes (pas de mise en page ni de reconnaissance de caractères). Conversion dans un `worker_thread` isolé (mémoire plafonnée, sans environnement, délai maximal), `.docx` contrôlé comme une archive ZIP avant conversion, type reconnu sur les octets, texte protégé contre l'injection Markdown. Nouveaux réglages `DOC_IMPORT_MAX_MB` (30), `DOC_IMPORT_TIMEOUT_SECONDS` (30), `DOC_IMPORT_MAX_PAGES` (500) ; nouvelle route `POST /api/v3/spaces/:id/import/document` ; dépendances `mammoth` et `pdfjs-dist`. Migration v24. Les imports Notion et document sont aussi proposés dans Paramètres, Administration, Import (choix de l'espace). Voir `docs/IMPORT.md`.
- **Données personnelles** : l'export liste les pièces jointes envoyées par la personne ; une archive ZIP (`/api/v3/me/export/archive`, et pour un administrateur `/api/v3/admin/users/:id/export/archive`) contient le JSON et les fichiers, produite en flux. À l'effacement d'un compte, ses pièces jointes restent rattachées à leur page, sans envoyeur.
- **Export ZIP** : une page avec ses sous-pages (`GET /api/v3/pages/:id/export/zip?subpages=true`) ou un espace entier (`GET /api/v3/spaces/:id/export/zip`), en Markdown (`format=md`, par défaut) ou en HTML (`format=html`). Arborescence en dossiers aux noms tirés des titres (assainis, doublons suffixés « (2) », aucun chemin `..`), bases en CSV, fichiers joints et images collées dans un dossier `attachments/` avec des liens relatifs (extension déduite du type reconnu sur les octets, `.bin` à défaut). Un export à la fois par personne. Seules les pages et pièces jointes lisibles par la personne y entrent (pages restreintes et corbeille exclues). Réservé aux personnes connectées, débit limité, journalisé. Plafonds : `EXPORT_MAX_PAGES` (5000) et `EXPORT_MAX_MB` (2048), réponse 413 au-delà.
- **Conversion des images collées en pièces jointes** : `node dist/server/cli.js migrate-images [--dry-run] [--status] [--revert <exécution>]`, et pour les administrateurs `GET`/`POST /api/v3/admin/images/migration` (estimation, lancement en tâche de fond, retour arrière) et `GET /api/v3/admin/images/migration/runs/:runId`. La commande en ligne exige le serveur arrêté (signe de vie en base). Images raster reconnues sur leurs octets seulement (jamais de SVG), version de l'historique gardée avant chaque modification, quotas respectés, pages en co-édition ignorées et signalées, une seule exécution à la fois, retour arrière fidèle. Migration v22 (journal des exécutions). Voir `docs/BACKUP.md` : sauvegarder avant de convertir.

### Corrigé
- **Paramètres** : le menu des sections défile seul quand l'écran est trop bas pour l'afficher en entier (les dernières entrées, comme le journal d'audit, étaient inaccessibles).

### Attention à la mise à jour
- Migration v19 (automatique) : nouvelles tables des pièces jointes, aucune donnée existante modifiée. Elle ne se défait pas : en cas de retour arrière, restaurez la sauvegarde prise avant la mise à jour, avec l'ancienne image.
- Migrations v23 et v24 (automatiques) : table des rapports d'import (v23), puis reconstruction de cette table pour accepter les sources `docx` et `pdf` (v24), aucune autre donnée modifiée. Elles ne se défont pas : en cas de retour arrière, restaurez la sauvegarde prise avant la mise à jour.
- Derrière Nginx, `client_max_body_size` doit aussi couvrir `IMPORT_ZIP_MAX_MB` pour importer une archive Notion.
- **Le dossier `DATA_DIR/attachments` (`/data/attachments` dans le conteneur) doit être sur un volume persistant et sauvegardé avec la base.** Avec le compose fourni, il est dans le volume `/data` : rien à faire. Si vous sauvegardez autrement qu'avec `backup.js` (instantané, copie du volume), incluez ce dossier. Le téléchargement de sauvegarde depuis l'interface ne contient que la base.
- Une sauvegarde est désormais un fichier **et** un dossier du même nom : adaptez une copie externe qui ne prendrait que les fichiers `notabene-*.db*` (avec rsync, ajoutez `-H` pour conserver les liens physiques).
- Migration v22 (automatique, additive) : trois tables de journal et une table de présence du serveur pour la conversion des images, aucune donnée existante modifiée. Retour arrière possible en supprimant ces tables. La conversion elle-même n'est jamais lancée automatiquement : faites une sauvegarde complète avant de la lancer.
- Derrière Nginx, réglez `client_max_body_size` au moins à `ATTACHMENT_MAX_MB` (voir `docs/DEPLOIEMENT.md`).

### Modifié
- **Thème sombre plus lisible** : on garde les barre latérale et teinte violacée d'origine ; zone d'article un cran plus claire que la barre latérale, texte, titres et bordures plus contrastés, interligne et espacement plus aérés pour la lecture des articles, surlignages et encadrés atténués, accent éclairci pour respecter le contraste AA. Le thème clair est inchangé.
- **Mise à jour simplifiée** : le service de l'hôte est installé par défaut par `setup.sh` ; le bouton « Mettre à jour » est réservé aux administrateurs et ne redemande plus le mot de passe (confirmation et journal d'audit conservés) ; l'absence de sauvegarde est signalée au lieu de bloquer (`REQUIRE_BACKUP=true` pour l'exiger) ; l'image est épinglée au tag exact, le digest devient facultatif (`PIN_DIGEST=true`).
- **Mise à jour : santé du conteneur** : le service de l'hôte juge le redémarrage d'après l'état de santé Docker, et non plus `http://127.0.0.1:3000/healthz` (qui échouait quand le port est publié sur une autre adresse, d'où un retour arrière inutile).
- **Attention à la mise à jour** : l'option `--sans-sauvegarde` de `install-updater.sh` est remplacée par `--exiger-sauvegarde` (ancienne option encore acceptée, sans effet).
- **Marque BeNote** : le nom affiché devient BeNote (interface, titres, e-mails, documentation, API OpenAPI, exports). Les identifiants techniques restent `notabene` : dépôt, images, variables `NOTABENE_*`, noms de fichiers et agents utilisateurs HTTP. L'émetteur affiché par les applications d'authentification passe à BeNote pour les nouvelles inscriptions TOTP ; les comptes existants restent valides.

## [3.10.0] - 2026-11-01

### Ajouté
- **Kanban et bloc base** : une vue d'une base peut être un Kanban (cartes rangées par colonne Statut ou Sélection, glisser-déposer ou menu au clavier, nouvelle carte par colonne). Les commandes `/base` et `/kanban` de l'éditeur affichent une base dans une page, en lecture seule, avec les droits de chaque lecteur ; elles n'apparaissent jamais dans une page partagée publiquement.
- **Formules dans les bases** : colonne calculée (`prop("Prix") * prop("Quantité")`), avec opérateurs, `if`, arrondis, texte, dates (`dateDiff`, `year`, `month`). Analyseur écrit à la main, sans `eval` ; résultat jamais stocké, calculé sur ce que le lecteur peut voir. Migration v18.
- **Bases (tableaux)** : une base est une page avec ses colonnes typées (texte, nombre, date, sélection, multi-sélection, statut, case à cocher, personne, lien vers une page), ses lignes modifiables sur place et ses vues (tri, filtres, colonnes masquées, jusqu'à 10). Menu « Nouvelle base » dans la barre latérale ; hiérarchie, corbeille, permissions, duplication, copie vers un espace et recherche comme pour une page. Export CSV. Jusqu'à 50 colonnes et 5 000 lignes. Une base n'est jamais lisible sans compte ni partageable par lien. Migration v17. Nouvelles routes `/api/v3/bases`.
- Guide d'installation depuis une machine vierge (`docs/INSTALLATION.md`) : distributions compatibles, installation de Docker, reverse proxy (y compris derrière un proxy déjà en place : Traefik, Nginx Proxy Manager…).

### Attention à la mise à jour
- La base de données passe de la version de schéma 16 à 18 au premier démarrage (migrations v17 et v18, automatiques et sans action de votre part : nouvelles tables des bases, aucune donnée existante n'est modifiée). Elles ne se défont pas : en cas de retour arrière, restaurez la sauvegarde ou l'instantané pris avant la mise à jour, avec l'ancienne image.

## [3.9.0] - 2026-10-31

### Ajouté
- **Groupes et droits par espace** : groupes locaux (Paramètres, Groupes), membres d'un espace (personnes ou groupes) avec les rôles lecture, édition et gestion, permissions de page visant un groupe. Le rôle global reste un plafond, le droit le plus élevé entre plusieurs chemins l'emporte, et la permission de page ne fait que restreindre. Un gestionnaire d'espace gère les membres et le nom de son espace. Nouvelles routes `/api/v3/groups`, `/spaces/:id/members`, `/spaces/:id/member-candidates`.
- **Synchronisation des groupes OIDC, LDAP et SAML** : un groupe local peut être lié à un groupe du fournisseur d'identité ; son adhésion est recopiée à chaque connexion.
- Un nouvel espace n'est ouvert qu'aux administrateurs (option « Tout le monde, en édition » à la création). Le groupe système « Tout le monde » est un groupe de tous les comptes.
- L'export des données personnelles inclut les groupes et les rôles d'espace.

- **Espaces personnels** : un espace par compte, créé à la demande (menu des espaces), lisible de son seul propriétaire, administrateurs compris. Réglage d'instance dans Paramètres, Espaces (désactivé par défaut). Les espaces dont le compte a été supprimé se reprennent ou se suppriment depuis le même écran. Migration v15.

- **Partage public par lien** : une page (et ses sous-pages, au choix) se publie par un lien lisible sans compte, retirable à tout moment (bouton Partager, Paramètres, Pages partagées). Désactivé par défaut ; réglage d'instance et réglage par espace (désactiver retire les liens). Les pages à permissions restreintes demandent une confirmation. Contenu assaini (ni noms, ni titres de pages non partagées), sans cache ni référent, `noindex` par défaut. Migration v16.

### Attention à la mise à jour
- Migration v14 : le groupe « Tout le monde » reçoit le droit d'édition sur chaque espace existant, donc aucun accès ne change. Pour fermer un espace, retirez ce groupe de ses membres (Paramètres, Espaces, Membres).

### Corrigé
- Un titre de page privée ou restreinte ne s'affiche plus dans le rendu HTML d'une page publique qui y renvoie (pages publiques indexables).
- Supprimer un groupe ou effacer un compte ne rend plus lisible de tout l'espace une page qui n'était réservée qu'à lui.
- La présence (qui consulte quelle page) ne liste plus les pages que l'on ne peut pas lire.
- Renommer un espace (PATCH avec le seul nom) ne remet plus sa visibilité à « privé », ni son icône et sa description à leur valeur par défaut.
- La recherche de personnes pour les mentions trouve les noms commençant par une majuscule accentuée (« Élodie »).

## [3.8.0] - 2026-10-31

### Ajouté
- **Assistant de rédaction dans l'éditeur** : sur un texte sélectionné, améliorer, raccourcir, corriger, traduire (sept langues) ou suivre une consigne libre. La réponse s'affiche en flux dans un aperçu ; la page n'est modifiée qu'après « Remplacer » ou « Insérer après » (texte simple, jamais du HTML, et seulement si la sélection n'a pas changé). Réservé aux personnes qui ont la portée IA et le droit de modifier la page ; seul le texte sélectionné part, et l'interface indique le destinataire avant l'envoi. Nouvelle route `POST /api/v3/ai/assist` (20 appels par minute et par compte), action `ai.assist` au journal d'audit (longueur et fournisseur, jamais le texte).
- Écran tactile : un bouton « Aa » dans la barre de l'éditeur ouvre les actions sur la sélection (couleur, fond, alignement, commentaire, assistant), qui n'existaient qu'avec la souris.
- `scripts/install-updater.sh` : installe en une commande le service de mise à jour de l'hôte (bouton « Mettre à jour »). Relançable, sans modifier `docker-compose.yml` ; `scripts/setup.sh` propose de l'installer.

### Corrigé
- Export Markdown : un bloc intégré, une image ou un schéma placé dans une cellule de tableau n'est plus perdu.
- Mentions en co-édition : quand plusieurs personnes ont écrit entre deux enregistrements, la notification n'est plus attribuée à la dernière qui a écrit (« quelqu'un » à la place).
- Coller du HTML venu d'un autre site n'y insère plus de mention (la copie d'une page Notabene la garde).
- Service de mise à jour : le premier passage n'affiche plus l'erreur « No such file or directory » sur le fichier d'état.

## [3.7.0] - 2026-10-31

### Modifié
- Dépendance de développement ajoutée : `katex` 0.18.10 (MIT), déjà présente via Mermaid et désormais déclarée.

### Documentation
- README : tableau des fonctionnalités complété (photo de profil, adresses et référencement, téléphone, mises à jour), index des guides, architecture à jour ; guide de déploiement : second nom d'hôte pour Draw.io ; sécurité et RGPD : photo de profil, pages publiques rendues pour les moteurs, service de mise à jour ; guide de mise à jour : « Vérifier maintenant ».

### Corrigé
- Export Markdown : les parenthèses, espaces et chevrons d'une adresse de lien, d'image ou de contenu intégré sont encodés, pour qu'une adresse ne puisse pas refermer le lien et en ouvrir un autre.
- Accessibilité : le nom accessible de la cloche contient maintenant le nombre de notifications non lues affiché (« Notifications, 2 non lues »), et le texte secondaire de l'élément actif de l'historique est lisible en thème sombre.

### Ajouté
- **Contenus intégrés (iframe), désactivés par défaut** : un administrateur autorise des hôtes précis (Paramètres, Contenus intégrés, ou `CONTENT_EMBED_HOSTS`) ; les éditeurs peuvent alors intégrer une adresse https de ces hôtes (menu `/`, « Intégrer une adresse »). La liste alimente la directive CSP `frame-src` sans redémarrage : le navigateur refuse tout autre hôte. Le contenu s'affiche dans une iframe en bac à sable, après un clic du lecteur (le site tiers voit son adresse IP). Pas de joker, d'adresse IP, de port ni de chemin dans la liste, et les hôtes du même site que Notabene (lui-même, un sous-domaine, le domaine parent) sont refusés ; la liste est revalidée à chaque réponse, une valeur enregistrée en base n'entre jamais dans l'en-tête sans contrôle, et elle figure dans le journal d'audit. Un hôte retiré de la liste affiche le bloc comme un lien. Exports et pages publiques : un lien, jamais une iframe.
- **Historique : différences avec la version actuelle** : dans l'historique d'une page, « Différences avec la version actuelle » compare le texte par blocs puis par mots (rouge barré : présent dans la version choisie et absent aujourd'hui ; vert : ajouté depuis). Les pages de plus de 1 500 blocs ne sont pas comparées.
- **Rétroliens** : sous le titre d'une page, « N pages renvoient ici » liste les pages qui contiennent un lien vers elle (liens de pages). Ne comptent que les pages que la personne peut lire, hors corbeille.
- **Copier vers un autre espace** (menu d'une page dans la barre latérale) : copie la page et ses sous-pages, l'original reste en place. Seules les sous-pages que la personne peut lire sont copiées ; la copie reste aussi restreinte que la source, y compris quand la restriction venait d'une page parente ; les libellés sont copiés, les ancres de commentaires et les mentions déjà notifiées ne le sont pas de nouveau ; 500 pages au plus. API v3 : `POST /pages/:id/copy` et `GET /pages/:id/backlinks`.
- **Nouveaux blocs d'éditeur** (menu `/` et barre flottante) : **bloc dépliable** (titre et contenu, replié au chargement, l'état ouvert ou fermé n'est pas enregistré dans la page), **colonnes** (2 ou 3 depuis le menu, jusqu'à 4, empilées sur téléphone), **formule** mathématique LaTeX rendue par KaTeX dans le navigateur (seul le texte de la formule est enregistré ; les commandes de lien, d'image ou de HTML sont désactivées), **couleur du texte**, **fond coloré** et **alignement** (barre flottante, bouton « A »). Les couleurs viennent d'une palette fixe de 8 noms : le contenu ne porte jamais de valeur de style, et le serveur refuse tout autre nom. Le serveur vérifie aussi la structure des blocs dépliables et des colonnes (un contenu mal formé rendrait l'éditeur muet). Exports Markdown et HTML, recherche et pages publiques les prennent en compte.
- Les boutons de la barre flottante ont un nom accessible complet (« Gras », « Italique »… au lieu de leur seule lettre).
- **Commentaires sur un texte** : sélectionnez un passage, « Commenter la sélection » ; le passage est surligné (jaune tant que le fil est ouvert, gris une fois résolu), un clic sur le surlignage rouvre le fil et « Voir dans la page » y ramène. Si le texte commenté est supprimé, le fil le signale et garde la citation d'origine. Marque `commentAnchor` dans le contenu (elle suit la co-édition) ; le texte cité est enregistré avec le commentaire (200 caractères au plus) et effacé avec lui.
- **Mentions `@personne`** dans les commentaires et dans les pages (`@` ouvre la liste, recherche sur le début du nom ou d'un de ses mots). Seules les personnes actives qui peuvent lire la page sont proposées et mentionnables ; les autres sont ignorées sans message, si bien qu'une mention ne révèle ni qui existe ni qui a accès à une page restreinte. La personne mentionnée reçoit une notification « vous a mentionné dans » (cloche, e-mail selon ses préférences), une seule par page pour une mention dans le contenu ; elle ne reçoit pas en plus la notification de commentaire. API v3 : `anchorText` et `mentions` sur `POST /pages/:id/comments`, `GET /pages/:id/mentionable`, `GET /pages/:id/mentioned`. Schéma v13 (la table des notifications est recréée pour le nouveau type). Une mention ne garde dans la page que l'identifiant de la personne : son nom vient du compte, jamais copié dans les pages, versions ou modèles (rien à effacer avec le compte, et rien de nominatif dans les pages publiques ni leur export pour un visiteur). Les mentions héritées d'une copie, d'un modèle ou d'une création par l'API ne notifient pas ; au plus un e-mail de mention par personne, par page et par heure ; modifier un commentaire ne change pas ses mentions.
- **Modèles de pages** : « Depuis un modèle » (barre latérale, accueil d'un espace, sous-page depuis le menu « … ») propose trois modèles fournis (compte rendu de réunion, procédure, post-mortem d'incident) et ceux de l'équipe ; « Enregistrer comme modèle » (menu « … » d'une page) copie le contenu actuel pour tout l'espace. Un modèle est stocké à part des pages (schéma v12) : il n'apparaît ni dans l'arborescence, ni dans la recherche, ni dans les pages publiques, ni dans le contexte de l'IA. Une page à permissions restreintes ne peut pas devenir un modèle (il serait lisible de tout l'espace), 50 modèles par espace au plus, seul l'auteur ou un administrateur renomme ou supprime un modèle. API v3 : `GET /templates`, `GET /templates/:id`, `POST /templates`, `PATCH` et `DELETE /templates/:id`.
- **Libellés de page** : pastilles sous le titre (ajout avec suggestions, retrait, jusqu'à 20 par page), page « toutes les pages portant ce libellé » (`/labels/<nom>`), filtre `#libellé` dans la recherche rapide (`#libellé mots` restreint la recherche). API v3 : `GET /labels`, `GET/POST /pages/:id/labels`, `DELETE /pages/:id/labels/:name`, paramètre `label` sur `GET /pages` et `GET /search` ; outils MCP `list_labels`, `add_label`, `remove_label`. Un libellé n'existe que par les pages qui le portent : liste, totaux et filtres ne comptent que les pages que la personne peut lire (jamais de fuite depuis une page à permissions restreintes). Noms en minuscules, 40 caractères au plus (lettres, chiffres, tirets, soulignés) ; la duplication d'une page copie ses libellés. Schéma v11.
- **Interface pour téléphone** : barre du haut réduite à l'essentiel (suivre, favoris, historique et permissions passent dans le menu « … »), cibles tactiles de 40 à 44 px, champs à 16 px (plus de zoom à la saisie sur iOS), rien qui dépende du survol, zones sûres, barre de mise en forme au-dessus du clavier virtuel (gras, italique, titres, listes, citation, code, annuler, « + » pour insérer un bloc), bande des sections des réglages centrée sur la section courante.
- **Installable comme une application** : manifeste et icônes (« Ajouter à l'écran d'accueil », « Installer » dans Chrome et Edge, « Ajouter au Dock » dans Safari). Pas de mode hors ligne.

## [3.6.1] - 2026-10-30

Adresses lisibles et pages publiques référençables, photo de profil, compose d'essai, bouton « Vérifier maintenant ».

### Modifié
- **Adresses lisibles** : `/p/titre-de-la-page-<identifiant>` et `/s/nom-de-l-espace-<identifiant>` à la place de `/#/p/<identifiant>`. Seul l'identifiant compte : renommer une page ne casse aucun lien (le titre périmé redirige, la barre d'adresse suit le titre). Les anciens liens `#/p/…` sont convertis à l'ouverture ; les liens des e-mails, de l'export Markdown et du serveur MCP utilisent la nouvelle forme. Le reverse proxy doit transmettre toutes les adresses à Notabene (docs/DEPLOIEMENT.md).
- Plafond général de requêtes réglable (`RATE_LIMIT_PER_MINUTE`, 600 par défaut) ; la lecture de l'état des mises à jour passe de 60 à 600 par heure (chaque chargement de page d'un administrateur l'appelle, la limite basse faisait disparaître l'alerte).

### Corrigé
- Paramètres, À propos : si l'état des mises à jour ne pouvait pas être lu, le mot « undefined » s'affichait à la place de la carte.

### Ajouté
- **Référencement des pages publiques** : pour les espaces publics, le serveur rend le contenu de chaque page en HTML (titre, description, adresse canonique, balises Open Graph) et publie `/sitemap.xml` et `/robots.txt`. Les pages privées ou à permissions restreintes ne sont jamais rendues ; le reste de l'application est en `noindex`. `SEO_INDEX=false` coupe tout.
- **Photo de profil** (Paramètres, Profil) : ajouter, recadrer (déplacement et zoom) et retirer sa photo ; elle remplace les initiales dans la barre latérale, la présence sur une page et la liste des utilisateurs. L'image est recadrée et réduite (256 px, WebP) dans le navigateur, qui en retire les métadonnées ; le serveur revérifie le type sur les octets (PNG, JPEG ou WebP, jamais de SVG), le poids (256 Ko) et les dimensions, et la sert sans pouvoir être interprétée comme une page. Visible des personnes connectées seulement ; un administrateur peut retirer la photo d'un compte ; elle disparaît avec le compte (schéma v10).
- **Compose d'essai** (`docker-compose.essai.yml`, [docs/ESSAI.md](docs/ESSAI.md)) : un fichier, aucune configuration, l'image publiée sur GHCR, comptes locaux, compte administrateur créé dans le navigateur avec le code d'installation des journaux. Sans Draw.io, connexion unique, IA ni e-mail, volontairement.
- **Bouton « Vérifier maintenant » (Paramètres, À propos)** : relance la vérification de version sans attendre les 12 h du cache, et indique l'heure de la dernière vérification. Au plus un appel à GitHub toutes les 30 secondes, réservé aux administrateurs.

## [3.6.0] - 2026-10-30

Mise à jour depuis l'interface, sans donner à Notabene l'accès à Docker.

### Ajouté
- **Bouton « Mettre à jour » (Paramètres, À propos)**, optionnel. Notabene dépose une demande dans un dossier d'échange (`UPDATER_DIR`) ; un service installé sur l'hôte ([docs/MISE-A-JOUR.md](docs/MISE-A-JOUR.md), `scripts/updater/`) la contrôle (version = dernière release interrogée par le service lui-même), sauvegarde la base, change l'image épinglée par digest, vérifie que la bonne version répond et revient à l'ancienne sinon. Mot de passe ressaisi à chaque fois, action journalisée. Sans le service, aucun bouton : la page explique comment l'installer. Le script est testé contre de fausses commandes (injection, liens symboliques, absence de sauvegarde, retour arrière).
## [3.5.1] - 2026-10-30

### Corrigé
- **Recherche IA : le modèle se choisit dans une vraie liste déroulante.** Le champ à suggestions n'affichait que les noms proches de la valeur déjà saisie, donc presque rien une fois la clé enregistrée. La liste montre tous les modèles du fournisseur ; « Autre modèle… » ouvre un champ libre pour un nom absent.

## [3.5.0] - 2026-10-30

La vérification de mise à jour s'active depuis l'interface.

### Ajouté
- **Activer la vérification de mise à jour dans Paramètres, À propos** (administrateur, mot de passe ressaisi, action journalisée), avec l'explication de ce qui part : GitHub voit l'adresse IP publique du serveur, l'heure et le numéro de version ; il ne reçoit ni page, ni utilisateur, ni nom d'instance. Ce n'est pas une mise à jour automatique : on prévient seulement. `UPDATE_CHECK` reste la valeur de départ ; `CONFIG_LOCKED=true` donne le dernier mot à l'environnement.

## [3.4.0] - 2026-10-30

Blocs de code colorés et éditables comme dans un éditeur de code, et vrai sélecteur d'emojis.

### Ajouté
- **Blocs de code CodeMirror 6** : coloration syntaxique (JavaScript, TypeScript, HTML, CSS, JSON, Markdown, YAML, XML, Python, SQL, shell, PowerShell, Dockerfile, Nginx, TOML, Diff), indentation automatique, fermeture des parenthèses et guillemets, numéros de ligne, choix du langage en haut du bloc. Les grammaires se chargent à la demande. La co-édition fonctionne dans les blocs (test à deux personnes, y compris en écriture simultanée) ; l'annulation est celle de la page. Au clavier : Échap ou les flèches aux bords quittent le bloc, Tab indente. Les curseurs des autres personnes ne sont pas affichés à l'intérieur d'un bloc de code.
- **Sélecteur d'emojis complet** pour les pages et les espaces : près de 1 900 emojis avec recherche en français (noms et mots-clés, sans accents), catégories, récents et navigation aux flèches. Les icônes de l'interface restent disponibles. L'emoji est affiché partout (arborescence, fil d'Ariane, recherche, liens de pages).
- Tests d'accessibilité axe du bloc de code (clair et sombre) et du sélecteur d'emojis.

### Modifié
- Dépendances de développement ajoutées : `@codemirror/*` et `@lezer/highlight` (MIT), `emojibase-data` (MIT, données seulement), `@tiptap/extension-code-block` (déjà présent via TipTap, à la même version).

## [3.3.0] - 2026-10-30

Les instances savent qu'une version existe et y mènent les administrateurs ; confirmation d'identité plus claire pour les comptes SSO.

### Attention à la mise à jour
- **Pour recevoir l'alerte de mise à jour, `UPDATE_CHECK=true` reste nécessaire** (désactivé par défaut : la vérification contacte api.github.com). Les versions 3.0.0 à 3.2.0 n'avaient pas de release GitHub : une instance qui les vérifiait ne pouvait rien détecter. À partir de la 3.3.0, chaque tag crée sa release.
- Une release GitHub n'est publiée automatiquement qu'avec ce workflow : pour la 3.2.0 déjà taguée, voir [docs/MISE-A-JOUR.md](docs/MISE-A-JOUR.md) (commande `gh release create`).

### Ajouté
- **Alerte de mise à jour** (administrateurs, avec `UPDATE_CHECK=true`) : « Version X disponible » dans la barre latérale et pastille sur Paramètres ; elle mène à Paramètres, À propos, qui affiche les nouveautés de la nouvelle version (notes lues dans sa release GitHub, « Attention à la mise à jour » en tête) et les commandes de mise à jour.
- **Release GitHub automatique** : le workflow de release la crée, avec les notes de la section du CHANGELOG, après la publication de l'image (`scripts/release-notes.sh`).
- **Guide de mise à jour** : [docs/MISE-A-JOUR.md](docs/MISE-A-JOUR.md) (être prévenu, sauvegarder, mettre à jour, vérifier, revenir en arrière, dépannage).
- **Comptes SSO** : les réglages sensibles affichent jusqu'à quand la session est confirmée, ou invitent à la confirmer ; le bouton « Confirmer auprès de mon fournisseur » renvoie à l'IdP en exigeant une réauthentification réelle (`prompt=login`, OIDC) puis ramène sur la page.
- **Audit d'accessibilité automatisé** (axe-core, WCAG 2.1 AA) dans la CI, en clair et en sombre, sur la connexion, les pages et toutes les sections des paramètres ; [docs/ACCESSIBILITE.md](docs/ACCESSIBILITE.md) décrit le test au lecteur d'écran à faire à la main.

### Modifié
- Code du client découpé sans changement de comportement : `settings.js` (828 lignes) en un routeur et six modules dans `client/src/settings/`, `editor.js` (625 lignes) en assemblage et quatre modules dans `client/src/editor/`. Le test d'accessibilité signale désormais une section des paramètres qui plante.

### Corrigé
- Contrastes (couleurs des avatars, chemin de la palette en thème sombre), noms manquants (éditeur, sélecteur de rôle, zones de code) et blocs de code défilables au clavier.

## [3.2.0] - 2026-10-30

Confort d'usage remonté par un premier déploiement : réauthentification moins répétitive, recherche par espace, blocs redimensionnables et import Wiki.js plus tolérant.

### Attention à la mise à jour
- **Base de données :** migration v9 (colonne `sessions.reauth_at`) appliquée au démarrage. Comme toujours, ne revenez pas à une image plus ancienne sans restaurer une sauvegarde.

### Ajouté
- **Fenêtre de réauthentification de 10 minutes** (comptes locaux) : après une saisie réussie du mot de passe, les réglages sensibles (fournisseurs d'identité, SMTP, intégrations) ne le redemandent plus pendant 10 minutes. La fenêtre est propre à la session, fixe (elle ne se prolonge pas à l'usage) et ne s'applique pas à la suppression d'un compte ni à la clé d'API de l'IA, qui exigent toujours le mot de passe.
- **Recherche par espace** : les résultats sont groupés par espace (repliables) avec un filtre « Tous les espaces » / un espace ; l'API accepte `spaceId` sur `GET /api/v3/search`.
- **Images et diagrammes redimensionnables** (Mermaid, PlantUML, Excalidraw, Draw.io) : poignée au pointeur ou au clavier (flèches, Début pour revenir à la taille d'origine), largeur conservée dans la page.
- **Rapport d'import** : fichiers écartés avec la raison, pages à vérifier (HTML converti, diagramme retrouvé, images non importées).

### Modifié
- Page de connexion : le fournisseur d'identité en premier, puis le mot de passe, séparés par « ou » ; l'écran d'activation obligatoire de la double authentification est mis en page.
- Import Markdown : limite portée à 4 Mo par fichier ; un fichier trop gros n'annule plus l'import des autres ; le HTML (page entière ou bloc) est converti en texte au lieu d'être ignoré.
- Les erreurs de syntaxe Mermaid affichent la ligne fautive et ce qui était attendu.

### Corrigé
- Import Wiki.js : un diagramme Mermaid dont la balise ``` a été perdue est retrouvé et reste un diagramme au lieu de devenir du texte.

## [3.1.1] - 2026-10-30

Correctif de la connexion OIDC (Authentik) et des sondes de répartiteur, remontés par un premier déploiement en production.

### Ajouté
- **Vérification de types du client** (`checkJs`, `npm run typecheck`) : les 45 erreurs initiales sont corrigées (types des options par JSDoc, déclarations des modules CSS et des commandes TipTap). Mode non strict ; le passer en strict demanderait environ 700 annotations, à faire progressivement.
- Mesure de la couverture de tests (`npm run coverage`) avec seuils dans la CI : 76 % des instructions, 80 % des lignes, 65 % des branches, 82 % des fonctions au départ ; les modules les moins couverts sont le client IA, la recherche IA (RAG), OIDC et les routes d'espaces et de webhooks.
- **ESLint** dans la CI (`npm run lint`) : erreurs courantes, expressions régulières quadratiques (ReDoS), évaluation dynamique, processus enfants et HTML injecté côté client (chaque `innerHTML` est justifié). Installé dans `tools/lint` avec TypeScript 6, car `typescript-eslint` ne supporte pas encore TypeScript 7 ; le projet reste en TypeScript 7.

### Modifié
- L'image Draw.io du `docker-compose.yml` est épinglée par digest (tag + sha256).

### Corrigé
- **OIDC : le « / » final de l'issuer est conservé** (Authentik le publie ainsi ; sa suppression faisait échouer la découverte, `/auth/login` répondait 500).
- `HEAD /` et `OPTIONS /` répondent sans erreur : les sondes HAProxy ne marquent plus le service hors service.
- Ouvert en HTTP (adresse IP), l'écran de chargement affiche un message au lieu de tourner indéfiniment.
- Expressions régulières réécrites sans quantificateur imbriqué (import Markdown, origines autorisées, routes des réglages).

### Documentation
- Authentik (mappings, issuer), `SEED_DEMO=false` par défaut, second nom d'hôte pour Draw.io, code d'installation, sondes de santé ; la double authentification obligatoire est un choix, pas un défaut.

## [3.1.0] - 2026-10-30

Écran « À propos » avec les nouveautés, vérification de mise à jour optionnelle et réglage fin de la confiance envers les reverse proxys.

### Attention à la mise à jour
- **`TRUST_PROXY=1` change de sens :** il signifiait « tous les sauts », il signifie désormais « un seul proxy devant l'application ». Derrière Cloudflare puis HAProxy, réglez `TRUST_PROXY=2` ; `true` reste accepté mais déconseillé (voir [docs/DEPLOIEMENT.md](docs/DEPLOIEMENT.md)).

### Ajouté
- **À propos et nouveautés** : Paramètres, À propos affiche la version, le commit de l'image et les notes de version (lues dans `CHANGELOG.md`, embarqué dans l'image). Une pastille signale les nouveautés quand la version change.
- **Vérification de mise à jour** (désactivée par défaut, administrateur) : `UPDATE_CHECK=true` interroge la dernière release sur api.github.com, au plus toutes les 12 heures et seulement quand un administrateur ouvre l'écran. L'adresse IP du serveur et la version sont alors visibles de GitHub ; aucune donnée de l'instance n'est envoyée.

### Modifié
- `TRUST_PROXY` accepte un **nombre de sauts de confiance** (`1`, `2`…) ou une **liste de proxys** (adresses ou CIDR) en plus de `true` / `false`. L'adresse du client est alors lue en partant de la droite de `X-Forwarded-For` : un client ne peut plus la falsifier. `TRUST_PROXY=true` reste accepté mais déconseillé (avertissement au démarrage en production). **Attention :** `TRUST_PROXY=1` signifiait « tous les sauts » ; il signifie désormais « un seul proxy ». Paramètres, Instance affiche la valeur retenue.

### Corrigé
- Les images publiées affichent leur commit (argument de construction `GIT_COMMIT` transmis par la CI).

## [3.0.0] - 2026-10-30

Cette version regroupe tout ce qui a été fait depuis la 2.0.0 : comptes locaux et MFA, configuration web des fournisseurs, notifications, API v3, audit de sécurité complet, RGPD et accessibilité.

### Attention à la mise à jour
- **API :** seule `/api/v3` est servie. `/api/v1` et `/api/v2` sont retirées (réponse 404). Les intégrations qui les utilisaient doivent passer à la v3 (pagination par curseur, `ETag` / `If-Match`, erreurs RFC 9457). C'est ce retrait qui motive le changement de version majeure.
- **Image 2.0.0 :** elle ne contient aucune des fonctions listées ci-dessous (comptes locaux, `create-admin`, sauvegardes chiffrées, import Markdown, configuration web…). Une procédure de déploiement écrite pour la 2.1.0 ou la 3.0.0 ne fonctionne pas avec elle : épinglez l'image `3.0.0`.
- **Dossier de données monté :** il doit appartenir à l'utilisateur du conteneur (uid 1000) ; sinon le serveur s'arrête avec un message qui l'indique (voir [docs/DEPLOIEMENT.md](docs/DEPLOIEMENT.md)).
- **Base de données :** les migrations s'appliquent au démarrage (jusqu'au schéma v8). Une base plus récente que le serveur est refusée au démarrage : ne revenez pas à une image plus ancienne sans restaurer une sauvegarde compatible.
- **Purges automatiques actives par défaut :** corbeille 30 jours, notifications lues 90 jours, adresses IP du journal d'audit 90 jours, journal 365 jours (`TRASH_RETENTION_DAYS`, `NOTIFICATION_RETENTION_DAYS`, `AUDIT_IP_RETENTION_DAYS`, `AUDIT_RETENTION_DAYS` ; `0` désactive).
- **Désactiver un fournisseur (LDAP, SMTP, OIDC, SAML) efface ses secrets :** il faut les ressaisir pour le réactiver.
- **Connexions SSO en cours à la mise à jour :** celles lancées avant échouent une fois (liaison de la connexion au navigateur).

### Ajouté
- Comptes locaux avec double authentification (TOTP), codes de secours, verrouillage, mot de passe oublié et invitations par e-mail.
- Configuration des fournisseurs (OIDC, LDAP, SAML, SMTP, sites autorisés) depuis l'interface, à chaud, avec test de connexion et ressaisie du mot de passe.
- Commande `create-admin`, serveur MCP, webhooks signés, export PDF.
- Notifications : suivi de pages, cloche, e-mails sans contenu.
- Commentaires de page (fils à un niveau) et permissions fines par page.
- Sauvegardes chiffrées (age) avec restauration vérifiée, téléchargeables depuis l'interface.
- Recherche IA : liste des modèles du fournisseur, option `AI_ALLOW_PRIVATE` pour un modèle local.
- RGPD : export des données d'un compte, suppression par anonymisation, purges réglables, [docs/RGPD.md](docs/RGPD.md).
- Accessibilité : navigation clavier de l'arborescence, lien « Aller au contenu », menus et dialogues nommés.
- Affichage de la version (et du commit de l'image) dans Paramètres, Instance ; [docs/DEPLOIEMENT.md](docs/DEPLOIEMENT.md) (déploiement derrière un proxy, mises à jour, vérification de l'image).
- Tests de bout en bout Playwright ; CI avec gitleaks, Semgrep, Trivy, CodeQL et images épinglées par digest.

### Modifié
- Liste des pages 40 fois plus rapide (402 ms → 10 ms pour 2 000 pages de 50 Ko) ; filtrage des permissions proportionnel aux pages demandées.
- Sessions : durée absolue plus fermeture après inactivité ; documentation de l'API réservée aux connectés.
- Démarrage : message explicite quand le dossier de données n'est pas inscriptible.
- Arrêt du serveur propre même avec des flux d'événements ouverts ; `/healthz` vérifie la base.

### Corrigé
- Palette de recherche : sans IA configurée, elle ne s'ouvrait pas correctement.
- Vidage de la corbeille interrompu quand un parent et son enfant y étaient ensemble.
- Notification de co-édition envoyée à son propre auteur ; frappes perdues au changement de permissions d'une page.
- Fichiers `-wal` et `-shm` orphelins dans les sauvegardes.

### Sécurité
- MFA obligatoire appliquée sur la route réellement appariée (contournement par chemin encodé), co-édition comprise.
- Déplacer, dupliquer ou restaurer une page ne lève plus sa restriction ; la lecture seule n'autorise plus les commentaires.
- Les secrets des fournisseurs ne suivent jamais un changement d'adresse sans être ressaisis ; la clé de l'IA exige le mot de passe.
- Requêtes sortantes (webhooks, IA) protégées contre le SSRF, y compris le rebinding DNS.
- Co-édition : droits revérifiés toutes les 30 secondes et coupure immédiate (déconnexion, compte désactivé, permissions, déplacement).
- Connexion SSO liée au navigateur par un cookie à courte durée.
- Dépendances : `katex` 0.18.10 (GHSA-238p-pmpm-9mq7), `nodemailer` 10.

### Retiré
- API `/api/v1` et `/api/v2`.

## [2.0.0] - 2026-10-29

Première version : wiki collaboratif auto-hébergé (Fastify, TipTap, SQLite FTS5), authentification OIDC, espaces, pages et versions, éditeur riche et diagrammes, recherche plein texte, API REST à jetons, recherche IA, intégration en iframe, CI durcie.
