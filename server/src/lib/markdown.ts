// Conversion d'un document TipTap (JSON) en Markdown GFM (export API).
import type { DocNode } from './content.js';
import { textIcon } from './page-icons.js';
import { readWorkflowGraph, workflowToMermaid } from './workflow.js';

const WRAP: Record<string, [string, string]> = {
  bold: ['**', '**'], italic: ['_', '_'], strike: ['~~', '~~'], code: ['`', '`'], underline: ['<u>', '</u>'], highlight: ['==', '=='],
};
const ALERT: Record<string, string> = { info: 'NOTE', warning: 'WARNING', success: 'TIP', danger: 'CAUTION' };

type TitleOf = (id: string) => string | null;
// Adresse placée entre parenthèses d'un lien ou d'une image : parenthèses, espaces et chevrons encodés, pour qu'elle ne puisse pas fermer le lien.
// Texte placé entre crochets (titre de lien, texte alternatif) : il ne peut ni fermer le lien ni ajouter de mise en forme.
const mdLabel = (t: string) => t.replace(/[\r\n]+/g, ' ').replace(/([\\*_`~[\]])/g, '\\$1');
const mdUrl = (u: string) => u.replace(/[()\s<>]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);
/** Nom d'une personne mentionnée, ou null si la personne n'a pas à être nommée (« @utilisateur »). */
export type MentionName = (id: string) => string | null;

/**
 * Adresses réécrites pour un export hors ligne (archive ZIP) : chemin relatif d'une page exportée, d'un fichier joint ou d'une
 * image copiés dans l'archive. `null` (ou fonction absente) : adresse habituelle du wiki.
 */
export interface ExportLinks {
  page?: (id: string) => string | null;
  file?: (id: string) => string | null;
  image?: (src: string) => string | null;
  /** Chemin relatif de l'icône image de la page copiée dans l'archive (sinon : aucune icône image dans le titre). */
  icon?: string | null;
  /** Une base intégrée s'écrit « ::base{id=… view=…} » (relue par l'import Markdown du connecteur MCP) au lieu d'un simple lien. */
  directives?: boolean;
}

export function toMarkdown(title: string, icon: string, doc: DocNode, titleOf: TitleOf, mentionName: MentionName = () => null, links: ExportLinks = {}): string {
  const pageHref = (id: string) => links.page?.(id) ?? `/p/${id}`;
  const inline = (nodes: DocNode[] = []): string => nodes.map((n) => {
    if (n.type === 'hardBreak') return '  \n';
    if (n.type === 'mention') return `@${(mentionName(String(n.attrs?.id)) ?? 'utilisateur').replace(/[\r\n]+/g, ' ').replace(/([\\*_`~[\]])/g, '\\$1')}`;
    if (n.type === 'pageLink') return `[${mdLabel(titleOf(String(n.attrs?.id)) ?? 'Sans titre')}](${mdUrl(pageHref(String(n.attrs?.id)))})`;
    if (n.type !== 'text') return '';
    const marks = n.marks ?? [];
    let t = n.text ?? '';
    if (!marks.some((m) => m.type === 'code')) t = t.replace(/([\\*_`~[\]])/g, '\\$1');
    for (const m of marks) if (WRAP[m.type]) t = WRAP[m.type][0] + t + WRAP[m.type][1];
    const link = marks.find((m) => m.type === 'link');
    return link ? `[${t}](${mdUrl(String(link.attrs?.href))})` : t;
  }).join('');

  const quote = (s: string) => s.split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n');

  const list = (node: DocNode, marker: (item: DocNode, i: number) => string) => (node.content ?? []).map((item, i) => {
    const m = marker(item, i);
    const pad = ' '.repeat(m.length);
    return m + blocks(item.content, '\n').split('\n').map((l, j) => (j === 0 || !l ? l : pad + l)).join('\n');
  }).join('\n');

  const block = (node: DocNode): string => {
    const a = node.attrs ?? {};
    switch (node.type) {
      case 'paragraph': return inline(node.content);
      case 'heading': return `${'#'.repeat(Number(a.level) || 1)} ${inline(node.content)}`;
      case 'blockquote': return quote(blocks(node.content));
      case 'callout': return quote(`[!${ALERT[String(a.type)] ?? 'NOTE'}]\n${blocks(node.content)}`);
      case 'codeBlock': return `\`\`\`${a.language ?? ''}\n${(node.content ?? []).map((t) => t.text).join('')}\n\`\`\``;
      case 'plantuml': return `\`\`\`plantuml\n${a.code ?? ''}\n\`\`\``;
      case 'baseBlock': {
        const t = titleOf(String(a.id));
        if (links.directives && t !== null) {
          const safe = (v: unknown) => (typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v) ? v : null);
          const id = safe(a.id);
          return id ? `::base{id=${id}${safe(a.view) ? ` view=${safe(a.view)}` : ''}}` : '';
        }
        return t === null ? '' : `[${t.replace(/([\\*_`~[\]])/g, '\\$1')}](${mdUrl(pageHref(String(a.id)))})`; }
      case 'embed': return `[${String(a.url).replace(/([\\*_`~[\]])/g, '\\$1')}](${mdUrl(String(a.url))})`;
      case 'mermaid': return `\`\`\`mermaid\n${a.code ?? ''}\n\`\`\``;
      case 'math': return `$$\n${String(a.code ?? '').replace(/\$\$/g, '$ $')}\n$$`;
      case 'details': {
        const [summary, body] = node.content ?? [];
        return `<details>\n<summary>${inline(summary?.content).replace(/[<>]/g, '')}</summary>\n\n${blocks(body?.content)}\n\n</details>`;
      }
      case 'columns': return blocks((node.content ?? []).flatMap((c) => c.content ?? []));
      // Bloc synchronisé : la source se rend comme son contenu ; une copie seulement si son contenu a été résolu pour ce lecteur
      // (lib/synced-blocks.ts, expandSyncedCopies), sinon un bloc neutre sans rien de la source.
      case 'syncedSource': return blocks(node.content);
      case 'syncedCopy': return node.content?.length ? blocks(node.content) : '_[Contenu indisponible]_';
      case 'excalidraw': return '_[Dessin Excalidraw]_';
      case 'workflow': { const code = workflowToMermaid(readWorkflowGraph(a.graph)); return code ? `\`\`\`mermaid\n${code}\n\`\`\`` : '_[Workflow vide]_'; }
      case 'drawio': return '_[Diagramme Draw.io]_';
      case 'horizontalRule': return '---';
      // Pièce jointe : lien vers le fichier ; le serveur revérifie le droit de lecture à chaque téléchargement.
      case 'attachment': case 'video': case 'audio':
        return `[${String(a.name || 'fichier').replace(/[\r\n]+/g, ' ').replace(/([\\*_`~[\]])/g, '\\$1')}](${mdUrl(links.file?.(String(a.id)) ?? `/api/v3/attachments/${String(a.id)}`)})`;
      case 'image': {
        const local = links.image?.(String(a.src));
        const alt = mdLabel(String(a.alt ?? ''));
        if (local) return `![${alt}](${mdUrl(local)})`;
        return String(a.src).startsWith('data:') ? `_[Image : ${alt}]_` : `![${alt}](${mdUrl(String(a.src))})`;
      }
      case 'bulletList': return list(node, () => '- ');
      case 'orderedList': return list(node, (_, i) => `${(Number(a.start) || 1) + i}. `);
      case 'taskList': return list(node, (item) => `- [${item.attrs?.checked ? 'x' : ' '}] `);
      case 'table': {
        const rows = (node.content ?? []).map((r) => (r.content ?? []).map((c) =>
          (c.content ?? []).map((b) => (b.type === 'paragraph' || b.type === 'heading' ? inline(b.content) : block(b))).join(' ').replace(/(\\*)\|/g, (_m, bs: string) => (bs.length % 2 ? `${bs}|` : `${bs}\\|`)).replace(/\r\n?|\n/g, ' ')));
        if (!rows.length) return '';
        const line = (cells: string[]) => `| ${cells.join(' | ')} |`;
        return [line(rows[0]), line(rows[0].map(() => '---')), ...rows.slice(1).map(line)].join('\n');
      }
      default: return blocks(node.content);
    }
  };

  const blocks = (nodes: DocNode[] = [], sep = '\n\n'): string => nodes.map(block).filter((s) => s !== '').join(sep);

  // Icône image : jamais la valeur « img:… » ; l'image elle-même seulement dans une archive qui la contient.
  const shown = links.icon ? `![icône](${mdUrl(links.icon)}) ` : textIcon(icon) ? `${textIcon(icon)} ` : '';
  return `# ${shown}${title || 'Sans titre'}\n\n${blocks(doc.content)}\n`;
}
