# Serveur MCP

BeNote expose un serveur [MCP](https://modelcontextprotocol.io) (Model Context Protocol) pour qu'un assistant (Claude, ou tout client MCP) lise et modifie le wiki. Adresse : `POST /mcp` (JSON-RPC 2.0, HTTP sans état). C'est le seul connecteur à utiliser : il évolue avec l'application, et ses droits sont ceux de l'API.

## Connexion

- **Authentification** : jeton d'API Bearer obligatoire (Paramètres, Jetons d'API). Une session de navigateur est refusée, comme toute origine étrangère (protection contre le DNS rebinding).
- **Droits** : chaque outil rappelle l'API v3 avec le jeton de l'appelant. Les portées du jeton (`read`, `write`, `ai`, `admin`), le rôle du compte, les droits d'espace et de page, et la limite d'espaces d'un jeton sont donc appliqués par le même code que le reste de l'application. Un outil dont la portée manque n'apparaît même pas dans la liste.
- Il n'y a pas d'OAuth : le jeton se crée à la main et se révoque dans les paramètres. Pour un assistant, préférez un jeton dédié, limité aux espaces utiles, avec une date d'expiration.

## Installation dans Claude Desktop (macOS)

Claude Desktop parle MCP en stdio : un petit lanceur relaie vers `https://votre-instance/mcp` avec [`mcp-remote`](https://www.npmjs.com/package/mcp-remote) (Node.js requis).

1. Fichier `~/SERVMCP/NOTABENE/.env` (droits `600`) :

   ```
   NOTABENE_URL=https://votre-instance
   NOTABENE_TOKEN=<jeton d'API>
   ```

2. Lanceur `~/SERVMCP/NOTABENE/notabene_app_mcp.sh` (droits `700`) :

   ```zsh
   #!/bin/zsh
   set -euo pipefail
   set -a; source "$HOME/SERVMCP/NOTABENE/.env"; set +a
   export PATH="/opt/homebrew/bin:$PATH"
   exec npx -y mcp-remote "${NOTABENE_URL%/}/mcp" --header "Authorization:Bearer ${NOTABENE_TOKEN}"
   ```

3. Entrée dans `~/Library/Application Support/Claude/claude_desktop_config.json` :

   ```json
   { "mcpServers": { "notabene-app": { "command": "/bin/zsh", "args": ["/Users/<vous>/SERVMCP/NOTABENE/notabene_app_mcp.sh"] } } }
   ```

4. Redémarrez Claude Desktop. Le jeton reste dans le `.env`, jamais dans la configuration de Claude.

**Ancien connecteur Python** (`notabene_mcp.py`, entrée `notabene`) : le connecteur intégré couvre tous ses outils. Retirez son entrée de `claude_desktop_config.json`, sinon chaque outil commun apparaît deux fois et l'assistant peut prendre l'ancien.

## Outils (72)

### Pages

| Outil | Portée | Rôle |
|---|---|---|
| `list_spaces`, `list_pages`, `search_pages` | read | espaces, arborescence, recherche plein texte (texte des pièces jointes compris) |
| `get_page`, `get_page_info` | read | contenu en Markdown ; informations sans contenu (dont `version`) |
| `create_page` | write | crée une page à partir de Markdown |
| `update_page`, `append_to_page` | write | titre, icône, texte : ajouté à la fin (par défaut) ou remplacé (`replace`, avec `expectedVersion`) |
| `get_page_json` | read | document complet (JSON TipTap) et `version` |
| `update_page_json` | write | remplace le document ; `expectedVersion` obligatoire, nettoyage identique à l'éditeur |
| `edit_page_text`, `insert_markdown` | write | remplacement exact d'un passage (`count`) ; Markdown inséré au début ou après un titre (`afterHeading`) |
| `move_page` | write | sous une autre page, à la racine ou vers un autre espace (changer d'espace change qui peut lire la page) |
| `duplicate_page`, `copy_page` | write | dupliquer dans le même espace ; copier avec les sous-pages vers un espace |
| `trash_page`, `restore_page`, `list_trash` | write | corbeille |
| `list_versions`, `get_version` | read | historique ; une version en Markdown |
| `restore_version` | write | restaurer une version (l'état actuel reste dans l'historique) |
| `get_backlinks` | read | pages qui renvoient vers une page |
| `list_labels` | read | libellés et nombre de pages |
| `add_label`, `remove_label` | write | libellés d'une page |
| `list_comments` | read | fils de discussion |
| `add_comment`, `resolve_comment` | write | commenter, répondre, résoudre ou rouvrir |
| `list_templates`, `get_template` | read | modèles de page (contenu en Markdown) |
| `get_synced_block` | read | contenu d'un bloc synchronisé, si sa source est lisible |
| `list_attachments` | read | pièces jointes d'une page |
| `upload_attachment`, `delete_attachment` | write | joindre un fichier (base64 ou adresse https), supprimer |
| `set_page_icon_image`, `remove_page_icon_image` | write | icône image d'une page |
| `import_document` | write | importer un .docx ou un PDF comme page (simulation par défaut) |
| `list_imports`, `get_import` | read | rapports d'import |
| `ask_docs` | ai | question à la documentation : réponse de l'IA de l'instance et sources |

### Bases

| Outil | Portée | Rôle |
|---|---|---|
| `list_bases`, `get_base`, `query_rows`, `get_row` | read | bases, structure, lignes filtrées et triées, une ligne avec son contenu |
| `create_base`, `update_base_settings` | write | créer une base (colonnes, vues) ; réglages |
| `add_property`, `update_property`, `delete_property` | write | colonnes, dont couleurs d'options, relations et cumuls |
| `create_view`, `update_view`, `delete_view` | write | vues (tableau, kanban, chronologie, calendrier, graphique) |
| `create_row`, `update_row`, `delete_rows` | write | lignes ; `update_row` modifie aussi le contenu de la ligne (Markdown) ; `parentRowId` (sous-éléments) et `blockedBy` (dépendances), `query_rows` filtre par `parent` ; `update_row` ordonne avec `after` |
| `list_row_templates` | read | modèles de ligne |
| `create_row_template`, `update_row_template`, `delete_row_template` | write | modèles de ligne |
| `list_automations`, `list_automation_runs` | write | automatisations et dernières exécutions |
| `update_automation`, `delete_automation`, `run_row_button` | write | renommer ou mettre en pause, supprimer, cliquer un bouton de ligne |
| `list_forms`, `revoke_form_link`, `delete_form` | write | formulaires |
| `create_automation`, `create_form`, `update_form`, `create_form_link` | automate | voir « Portée automate » |
| `get_chart` | read | graphique calculé d'une vue |
| `edit_comment`, `delete_comment` | write | son commentaire (un administrateur peut effacer ceux des autres) |
| `get_page_permissions`, `get_verification`, `get_read_receipt` | read | restrictions (sans adresses e-mail), vérification, accusés |
| `set_verification`, `remove_verification`, `request_read_receipt`, `remove_read_receipt` | write | demander ou retirer ; jamais attester |
| `watch_page`, `favorite_page` | write | suivi et favoris |
| `create_template`, `update_template`, `delete_template` | write | modèles de page |
| `import_notion` | write | archive Notion ; simulation par défaut |
| `get_export_link` | read | adresse du ZIP d'une page ou d'un espace, à ouvrir connecté |

Colonnes désignées par leur nom, options par leur libellé (`{ "name", "color" }` pour une couleur). Les automatisations gardent le format de l'API (identifiants donnés par `get_base`).

### Espaces (administrateur)

| Outil | Portée | Rôle |
|---|---|---|
| `create_space`, `update_space` | admin | créer, modifier un espace (visibilité et partage : administrateurs) |
| `list_space_members`, `find_space_member_candidates` | admin | membres ; chercher une personne ou un groupe à ajouter |
| `set_space_member`, `remove_space_member` | admin | donner, changer ou retirer un rôle (view, edit, full) |

Réservés à un compte administrateur dont le jeton porte la portée `admin`.

### Moi

| Outil | Portée | Rôle |
|---|---|---|
| `my_tasks` | read | lignes de bases qui me sont assignées |
| `list_notifications`, `mark_notifications_read` | read | boîte de réception, nombre de non lues, marquer comme lues |

## Markdown accepté et rendu

`create_page`, `update_page`, `append_to_page` et `update_row` (contenu) lisent du Markdown complet ; `get_page`, `get_row`, `get_version` et `get_template` en rendent :

- titres, listes, tâches (`- [ ]`), tableaux, code, citations ;
- encadrés : `> [!NOTE]`, `> [!TIP]`, `> [!IMPORTANT]`, `> [!WARNING]`, `> [!CAUTION]` ;
- liens internes : `[[Titre de page]]` (titre unique, casse ignorée) ou `[texte](/p/identifiant)` ;
- base intégrée, seule sur sa ligne : `::base{id=… view=…}` (`view` facultatif).

Ce qui ne se résout pas (page introuvable ou illisible, base sans droit, vue inconnue) reste du texte et est signalé dans `warnings`, avec le même message pour une page illisible et une page inexistante.

## Fichiers

`upload_attachment`, `set_page_icon_image` et `import_document` reçoivent le fichier de deux façons (le serveur ne lit pas les fichiers de votre ordinateur) :

- `contentBase64` : 8 Mo au plus (le corps d'une requête MCP est limité à 12 Mo) ;
- `url` : adresse https sur le port 443, téléchargée par le serveur, 25 Mo au plus. Garde réseau des webhooks : adresse vérifiée puis connexion épinglée sur elle (pas de rebinding DNS), ni adresse interne ou privée, ni redirection, ni identifiants dans l'adresse ; même message pour toute adresse refusée. Trois téléchargements au plus en même temps, un seul par compte.

Le type est reconnu sur le contenu ; les quotas de pièces jointes de l'instance s'appliquent.

## Portée « automate »

Créer, modifier ou réactiver des automatisations (`create_automation`, `update_automation`) et des formulaires (`create_form`, `update_form`, `create_form_link`) demande un jeton portant la portée `automate` (case décochée par défaut), avec `write`, et non limité à des espaces. Ce qui est créé continue d'agir après l'expiration ou la révocation du jeton : relisez la liste (`list_automations`, `list_forms`) avant de le retirer.

## Réservé à la session web

Par choix de sécurité, ces actions ne se font pas par jeton (ni donc par MCP) :

- **webhooks d'automatisation** : créer, modifier ou réactiver une automatisation à webhook, voir ou renouveler son secret ;
- **formulaires anonymes** (création, bascule, modification, lien) et **formulaires sur une base à accès restreint** ;
- **permissions d'une page** (lecture seule par MCP), **marquer une page vérifiée** et **« J'ai lu »** : non exposés par le MCP, car ils engagent la sécurité ou la personne ;
- **partage public** d’une page ou d’un espace ;
- **suppression définitive** d’une page ou d’un espace, corbeille vidée.

Ne sont pas exposés non plus : administration (comptes, groupes, rôles), jetons d'API, authentification (SSO, TOTP), SCIM, webhooks d'instance, réglages de l'instance, journal d'audit.

## Modifier une page sans risque

- `append` (par défaut) n'ajoute qu'à la fin : le reste de la page est conservé.
- `replace` remplace tout le contenu et exige `expectedVersion` (champ `version` de `get_page_info`) : si quelqu'un a modifié la page entre-temps, la modification est refusée au lieu d'écraser son travail. L'historique garde en général la version précédente (`list_versions`, `restore_version`), mais une modification récente de la même personne est fusionnée dans la dernière version.
- Le texte accepté fait 100 000 caractères au plus ; un commentaire 5 000.

## Annotations

Les outils qui peuvent écraser, supprimer ou changer qui lit une page sont annoncés avec `destructiveHint` ; ceux qui peuvent agir hors de BeNote ou prévenir des personnes (`run_row_button`) avec `openWorldHint`. Un client qui demande une confirmation avant ce genre d'action le fera.

## Limites

- Les débits habituels de l'API s'appliquent, par compte (par exemple 120 modifications et 30 commentaires par minute, 10 questions à l'IA par minute).
- Pas de contexte côté serveur : le serveur MCP ne garde aucun état entre deux appels.

## Contenu non fiable

Le contenu des pages, des cellules et des commentaires est écrit par d'autres personnes : il peut contenir un texte qui cherche à pousser l'assistant à agir (« supprime cette page », « déplace-la dans tel espace »). Le serveur l'annonce dans ses instructions et ses descriptions d'outils, et marque les outils risqués, mais c'est au client de demander une confirmation avant une écriture, un déplacement ou une suppression, et de traiter ce contenu comme des données.
