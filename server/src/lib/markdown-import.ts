// Import Markdown (export « fichiers/Git » de Wiki.js, dossiers de notes…) vers des pages BeNote.
// Le Markdown est converti en document TipTap puis passe par sanitizeDoc comme tout contenu.
import { type Token, type Tokens, marked } from 'marked';
import type { DB } from '../db.js';
import { type DocNode, sanitizeDoc } from './content.js';
import { htmlToBlocks } from './html-import.js';
import { HttpError } from './http.js';
import type { AttachmentCloner } from './attachments.js';
import { createPage, updatePage } from './pages.js';

export interface ImportFile { path: string; content: string }
export interface ImportNote { path: string; notes: string[] }
export interface ImportResult {
  pages: number; folders: number; links: { resolved: number; unresolved: number }; images: number;
  /** Fichiers non importés (trop gros), avec la raison. */
  skipped?: { path: string; reason: string }[];
  /** Conversions appliquées page par page (HTML converti, diagramme retrouvé…). */
  notes?: ImportNote[];
}

export const IMPORT_LIMITS = { files: 2000, fileBytes: 4_000_000, totalBytes: 25_000_000 };

// ---- En-tête YAML minimal (clé: valeur) ----------------------------------------------------

const FRONT_MATTER_KEYS = ['title', 'description', 'published', 'date', 'dateCreated', 'tags', 'editor'] as const;

export function parseFrontMatter(text: string): { meta: Record<string, string>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!m) return { meta: {}, body: text };
  // Lecture dans une Map, puis recopie de clés CONSTANTES : un nom venant du fichier n'est jamais utilisé comme propriété.
  const raw = new Map<string, string>();
  for (const line of m[1]!.split(/\r?\n/)) {
    const kv = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (kv) raw.set(kv[1]!, kv[2]!.trim().replace(/^(['"])(.*)\1$/, '$2'));
  }
  const meta: Record<string, string> = {};
  for (const k of FRONT_MATTER_KEYS) {
    const v = raw.get(k);
    if (v !== undefined) meta[k] = v;
  }
  return { meta, body: text.slice(m[0].length) };
}

// ---- Chemins ---------------------------------------------------------------------------------

const normPath = (p: string) => p.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\.(md|markdown)$/i, '').replace(/\/+$/, '');
const key = (p: string) => normPath(p).toLowerCase();
const humanize = (segment: string) => {
  const t = segment.replace(/[-_]+/g, ' ').trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : 'Sans titre';
};
const LOCALE = /^[a-z]{2}$|^[a-z]{2}-[A-Za-z]{2}$/;
// Retire un premier dossier de langue (« fr/ », « pt-BR/ »).
const stripLocale = (p: string) => { const i = p.indexOf('/'); return i > 0 && LOCALE.test(p.slice(0, i)) ? p.slice(i + 1) : p; };

function validPath(p: string) {
  const parts = normPath(p).split('/');
  return parts.length > 0 && parts.every((s) => s && s !== '.' && s !== '..');
}

// ---- Markdown -> TipTap ----------------------------------------------------------------------

/** Fichier de l'archive devenu pièce jointe : adresse à citer et bloc qui l'affiche. */
export interface ResolvedFile { url: string; block: DocNode }

export interface Ctx {
  resolveLink: (href: string, from: string) => string | null;
  from: string;
  stats: ImportResult;
  notes?: Set<string>;
  /** Image par chemin relatif : bloc image (ou fichier si ce n'est pas une image reconnue), null si introuvable. */
  resolveImage?: (href: string, from: string) => DocNode | null;
  /** Lien relatif vers un fichier qui n'est pas une page : pièce jointe créée, null si introuvable. */
  resolveFile?: (href: string, from: string) => ResolvedFile | null;
  /** Lien absolu vers une page de l'outil d'origine (notion.so) : identifiant de la page importée, null sinon. */
  resolveExternal?: (href: string) => string | null;
  /** Citation commençant par un émoji : encadré (« callout » de Notion). */
  emojiCallouts?: boolean;
  /** Ligne « ::base{id=… view=…} » : bloc base intégrée, null si la base n'est pas utilisable (la ligne reste alors un texte). */
  baseBlock?: (id: string, view: string | null) => DocNode | null;
}
type Mark = { type: string; attrs?: Record<string, unknown> };

const para = (content: DocNode[] = []): DocNode => (content.length ? { type: 'paragraph', content } : { type: 'paragraph' });
const text = (t: string, marks: Mark[] = []): DocNode => (marks.length ? { type: 'text', text: t, marks } : { type: 'text', text: t });

function inline(tokens: Token[] = [], ctx: Ctx, marks: Mark[] = []): DocNode[] {
  const out: DocNode[] = [];
  for (const t of tokens) {
    switch (t.type) {
      case 'text':
      case 'escape': {
        const tk = t as Tokens.Text;
        if (tk.tokens?.length) out.push(...inline(tk.tokens, ctx, marks));
        else if (tk.text) out.push(text(tk.text.replace(/&(amp|lt|gt|quot|#39);/g, (_, e: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" }[e]!)), marks));
        break;
      }
      case 'strong': out.push(...inline((t as Tokens.Strong).tokens, ctx, [...marks, { type: 'bold' }])); break;
      case 'em': out.push(...inline((t as Tokens.Em).tokens, ctx, [...marks, { type: 'italic' }])); break;
      case 'del': out.push(...inline((t as Tokens.Del).tokens, ctx, [...marks, { type: 'strike' }])); break;
      case 'codespan': out.push(text((t as Tokens.Codespan).text, [...marks, { type: 'code' }])); break;
      case 'br': out.push({ type: 'hardBreak' }); break;
      case 'link': {
        const { href, tokens } = t as Tokens.Link;
        if (/^(https?:|mailto:)/i.test(href)) {
          const id = ctx.resolveExternal?.(href);
          if (id) { ctx.stats.links.resolved++; out.push({ type: 'pageLink', attrs: { id } }); }
          else out.push(...inline(tokens, ctx, [...marks, { type: 'link', attrs: { href } }]));
        } else if (href.startsWith('#')) {
          out.push(...inline(tokens, ctx, marks));
        } else {
          const id = ctx.resolveLink(href, ctx.from);
          const file = id ? null : ctx.resolveFile?.(href, ctx.from);
          if (id) { ctx.stats.links.resolved++; out.push({ type: 'pageLink', attrs: { id } }); }
          else if (file) out.push(...inline(tokens, ctx, [...marks, { type: 'link', attrs: { href: file.url } }]));
          else { ctx.stats.links.unresolved++; out.push(...inline(tokens, ctx, marks)); }
        }
        break;
      }
      case 'image': {
        const { href, text: alt, title } = t as Tokens.Image;
        const local = /^https:\/\//i.test(href) || /^data:image\//i.test(href) ? null : ctx.resolveImage?.(href, ctx.from);
        if (!local && (/^https:\/\//i.test(href) || /^data:image\//i.test(href))) out.push({ type: 'image', attrs: { src: href, alt: alt || null, title: title || null } });
        else if (local) out.push(local.type === 'image' ? { ...local, attrs: { ...local.attrs, alt: alt || null, title: title || null } } : local);
        else { ctx.stats.images++; out.push(text(`[Image : ${alt || href.split('/').pop() || 'non importée'}]`, marks)); }
        break;
      }
      default: break;
    }
  }
  return out;
}

const CALLOUT_CLASS: Record<string, string> = { 'is-info': 'info', 'is-warning': 'warning', 'is-success': 'success', 'is-danger': 'danger' };
const CALLOUT_ALERT: Record<string, string> = { NOTE: 'info', TIP: 'success', IMPORTANT: 'info', WARNING: 'warning', CAUTION: 'danger' };

// Début d'un diagramme Mermaid dont la balise ```mermaid a été perdue (conversion HTML, copier-coller).
const MERMAID_START = /^(?:%%\{init|(?:graph|flowchart)[ \t]+(?:TB|TD|BT|RL|LR)\b|sequenceDiagram\b|classDiagram\b|stateDiagram(?:-v2)?\b|erDiagram\b|gantt\b|journey\b|gitGraph\b|mindmap\b|timeline\b)/;
const FOLLOWS_MERMAID = new Set(['paragraph', 'text', 'space']);

function blocks(tokens: Token[] = [], ctx: Ctx): DocNode[] {
  const out: DocNode[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if ((t.type === 'paragraph' || t.type === 'text') && MERMAID_START.test(t.raw.trimStart())) {
      let raw = t.raw;
      let j = i + 1;
      while (j < tokens.length && (FOLLOWS_MERMAID.has(tokens[j]!.type) || (tokens[j]!.type === 'code' && (tokens[j] as Tokens.Code).codeBlockStyle === 'indented'))) raw += tokens[j++]!.raw;
      if (raw.split('\n').filter((l) => l.trim()).length >= 2) {
        out.push({ type: 'mermaid', attrs: { code: raw.trim() } });
        ctx.notes?.add('diagramme Mermaid retrouvé sans balise ```mermaid : vérifiez son rendu');
        i = j - 1;
        continue;
      }
    }
    switch (t.type) {
      case 'heading': {
        const h = t as Tokens.Heading;
        out.push({ type: 'heading', attrs: { level: Math.min(3, h.depth) }, content: inline(h.tokens, ctx) });
        break;
      }
      case 'paragraph': {
        // Lignes « ::base{id=… view=…} » seules dans leur paragraphe : bases intégrées.
        const lines = ctx.baseBlock ? t.raw.split('\n').map((l) => l.trim()).filter(Boolean) : [];
        if (lines.length && lines.every((l) => BASE_DIRECTIVE.test(l))) {
          for (const l of lines) {
            const d = parseBaseDirective(l);
            const node = d ? ctx.baseBlock!(d.id, d.view) : null;
            out.push(node ?? para([text(l)]));
          }
          break;
        }
        // Paragraphe fait d'un seul lien vers un fichier de l'archive (bloc fichier de Notion) : bloc pièce jointe.
        const tokens = (t as Tokens.Paragraph).tokens.filter((k) => !(k.type === 'text' && !k.raw.trim()));
        const only = tokens.length === 1 && tokens[0]!.type === 'link' ? (tokens[0] as Tokens.Link) : null;
        const file = only && !/^[a-z][a-z0-9+.-]*:/i.test(only.href) && !only.href.startsWith('#') && !ctx.resolveLink(only.href, ctx.from)
          ? ctx.resolveFile?.(only.href, ctx.from) : null;
        if (file) out.push(file.block);
        else out.push(...hoist(inline((t as Tokens.Paragraph).tokens, ctx)));
        break;
      }
      case 'text': out.push(para(inline([t], ctx))); break;
      case 'hr': out.push({ type: 'horizontalRule' }); break;
      case 'code': {
        const c = t as Tokens.Code;
        const lang = (c.lang ?? '').trim().split(/\s+/)[0]!.toLowerCase();
        if (lang === 'mermaid' || lang === 'plantuml') out.push({ type: lang, attrs: { code: c.text } });
        else out.push({ type: 'codeBlock', attrs: { language: lang || null }, content: c.text ? [text(c.text)] : [] });
        break;
      }
      case 'blockquote': out.push(blockquote(t as Tokens.Blockquote, ctx)); break;
      case 'list': out.push(list(t as Tokens.List, ctx)); break;
      case 'table': {
        const tb = t as Tokens.Table;
        const cell = (c: Tokens.TableCell, type: string): DocNode => ({ type, content: [para(inline(c.tokens, ctx))] });
        out.push({ type: 'table', content: [
          { type: 'tableRow', content: tb.header.map((c) => cell(c, 'tableHeader')) },
          ...tb.rows.map((r): DocNode => ({ type: 'tableRow', content: r.map((c) => cell(c, 'tableCell')) })),
        ] });
        break;
      }
      case 'html': {
        const converted = htmlToBlocks((t as Tokens.HTML).raw);
        if (converted.length) { out.push(...converted); ctx.notes?.add('HTML converti en texte (mise en forme simplifiée)'); }
        break;
      }
      default: break; // space…
    }
  }
  return out;
}

/** Directive d'une base intégrée : « ::base{id=… view=…} » (view facultatif ; valeurs entre guillemets acceptées). */
export const BASE_DIRECTIVE = /^::base\{[^{}\n]{0,200}\}$/;
export function parseBaseDirective(line: string): { id: string; view: string | null } | null {
  if (!BASE_DIRECTIVE.test(line)) return null;
  const attrs = new Map<string, string>();
  for (const m of line.slice(7, -1).matchAll(/(?<![a-z])([a-z]+)=(?:"([^"]*)"|'([^']*)'|([^\s"'}]+))/g)) attrs.set(m[1]!, m[2] ?? m[3] ?? m[4] ?? '');
  const ok = (v: string | undefined) => (v !== undefined && /^[A-Za-z0-9_-]{1,64}$/.test(v) ? v : null);
  const id = ok(attrs.get('id'));
  return id ? { id, view: ok(attrs.get('view')) } : null;
}

// Blocs qui ne vont jamais dans un paragraphe (l'éditeur les affiche en bloc).
const BLOCK_IN_INLINE = new Set(['image', 'attachment', 'video', 'audio']);

/** Paragraphe dont les images et fichiers sont sortis en blocs, dans l'ordre du texte. */
function hoist(content: DocNode[]): DocNode[] {
  if (!content.some((n) => BLOCK_IN_INLINE.has(n.type))) return [para(content)];
  const out: DocNode[] = [];
  let run: DocNode[] = [];
  const flush = () => { if (run.some((n) => n.type !== 'hardBreak' && (n.type !== 'text' || n.text?.trim()))) out.push(para(run)); run = []; };
  for (const n of content) {
    if (BLOCK_IN_INLINE.has(n.type)) { flush(); out.push(n); } else run.push(n);
  }
  flush();
  return out;
}

// Émoji en tête de citation (callout de Notion) : type d'encadré d'après l'émoji, « info » par défaut.
const EMOJI_START = /^\p{Extended_Pictographic}/u;
const EMOJI_TYPE: [RegExp, string][] = [[/^(\u26a0|\u2757|\u203c|\u{1f6a8}|\u{1f525})/u, 'warning'], [/^(\u2705|\u2714|\u{1f7e2}|\u{1f389})/u, 'success'], [/^(\u274c|\u26d4|\u{1f6ab}|\u{1f6d1}|\u{1f534})/u, 'danger']];

function blockquote(t: Tokens.Blockquote, ctx: Ctx): DocNode {
  const inner = blocks(t.tokens, ctx);
  const first = inner[0];
  const firstText = first?.type === 'paragraph' ? (first.content ?? []).map((n) => n.text ?? '').join('') : '';
  if (ctx.emojiCallouts && EMOJI_START.test(firstText)) {
    // Ligne « > » vide en fin de citation (Notion) : paragraphe vide retiré.
    const body = inner.filter((n, i) => i === 0 || !(n.type === 'paragraph' && !n.content?.length));
    return { type: 'callout', attrs: { type: EMOJI_TYPE.find(([re]) => re.test(firstText))?.[1] ?? 'info' }, content: body };
  }
  const alert = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/.exec(firstText);
  if (alert && first) {
    const rest = (first.content ?? []).filter((n, i) => !(i === 0 && n.type === 'text'));
    const firstNode = first.content?.[0];
    const stripped = firstNode?.text ? [text(firstNode.text.replace(/^\[!\w+\]\s*/, ''), (firstNode.marks as Mark[]) ?? [])].filter((n) => n.text) : [];
    const body = [para([...stripped, ...rest]), ...inner.slice(1)];
    return { type: 'callout', attrs: { type: CALLOUT_ALERT[alert[1]!] }, content: body };
  }
  const last = inner[inner.length - 1];
  const lastNode = last?.type === 'paragraph' ? last.content?.[last.content.length - 1] : undefined;
  const cls = lastNode?.type === 'text' ? /\s*\{\.(is-info|is-warning|is-success|is-danger)\}\s*$/.exec(lastNode.text ?? '') : null;
  if (last && lastNode && cls) {
    const remaining = (lastNode.text ?? '').slice(0, cls.index);
    const content = [...(last.content ?? []).slice(0, -1), ...(remaining ? [{ ...lastNode, text: remaining }] : [])];
    const body = [...inner.slice(0, -1), ...(content.length ? [para(content)] : [])];
    return { type: 'callout', attrs: { type: CALLOUT_CLASS[cls[1]!] }, content: body.length ? body : [para()] };
  }
  return { type: 'blockquote', content: inner.length ? inner : [para()] };
}

function list(t: Tokens.List, ctx: Ctx): DocNode {
  const isTask = t.items.some((i) => i.task);
  const items = t.items.map((item): DocNode => {
    const content = blocks(item.tokens, ctx);
    const body = content.length ? content : [para()];
    return isTask ? { type: 'taskItem', attrs: { checked: !!item.checked }, content: body } : { type: 'listItem', content: body };
  });
  if (isTask) return { type: 'taskList', content: items };
  return t.ordered ? { type: 'orderedList', attrs: { start: typeof t.start === 'number' ? t.start : 1 }, content: items } : { type: 'bulletList', content: items };
}

// Page entière en HTML (éditeur HTML de Wiki.js) : convertie d'un bloc, car ses balises traversent les lignes vides.
const HTML_PAGE = /^\s*<(?:!doctype|html|head|body|div|section|article|h[1-6]|p|table|ul|ol|pre|style)\b/i;

export function markdownToDoc(md: string, ctx: Ctx): DocNode {
  if (HTML_PAGE.test(md)) {
    const converted = htmlToBlocks(md);
    if (converted.length) {
      ctx.notes?.add('page HTML convertie en texte (mise en forme simplifiée)');
      return { type: 'doc', content: converted };
    }
  }
  const content = blocks(marked.lexer(md, { gfm: true }), ctx);
  return { type: 'doc', content: content.length ? content : [para()] };
}

// ---- Import ----------------------------------------------------------------------------------

// `cloner` : une pièce jointe citée par un fichier importé (« /api/v3/attachments/<id> ») est copiée dans la page si la personne
// qui importe peut la lire, sinon la citation est retirée (voir updatePage).
export function importMarkdown(db: DB, input: { spaceId: string; files: ImportFile[]; userId: string | null; cloner?: AttachmentCloner }): ImportResult {
  if (!input.files.length) throw new HttpError(400, 'Aucun fichier à importer');
  if (input.files.length > IMPORT_LIMITS.files) throw new HttpError(413, `Trop de fichiers (maximum ${IMPORT_LIMITS.files})`);
  // Un fichier trop gros est écarté et signalé : il n'annule pas l'import des autres.
  const skipped: { path: string; reason: string }[] = [];
  const files = input.files.filter((f) => {
    if (f.content.length <= IMPORT_LIMITS.fileBytes) return true;
    skipped.push({ path: f.path.slice(0, 200), reason: `plus de ${IMPORT_LIMITS.fileBytes / 1_000_000} Mo : découpez-le en plusieurs fichiers` });
    return false;
  });
  if (!files.length) throw new HttpError(413, `Fichiers trop volumineux (maximum ${IMPORT_LIMITS.fileBytes / 1_000_000} Mo chacun)`);
  let total = 0;
  for (const f of files) {
    if (!validPath(f.path)) throw new HttpError(400, `Chemin invalide : ${f.path.slice(0, 120)}`);
    total += f.content.length;
  }
  if (total > IMPORT_LIMITS.totalBytes) throw new HttpError(413, 'Volume total trop important');
  if (!db.prepare('SELECT 1 FROM spaces WHERE id = ?').get(input.spaceId)) throw new HttpError(404, 'Espace introuvable');

  // Préfixe de langue de Wiki.js (« en/… ») retiré s'il est commun à tous les fichiers.
  let prefix = '';
  const firsts = new Set(files.map((f) => normPath(f.path).split('/')[0]!));
  if (firsts.size === 1 && files.every((f) => normPath(f.path).includes('/')) && LOCALE.test([...firsts][0]!)) prefix = `${[...firsts][0]}/`;
  const rel = (p: string) => normPath(p).slice(prefix.length);

  const parsed = files.map((f) => ({ path: rel(f.path), ...parseFrontMatter(f.content) }));
  const seen = new Set<string>();
  for (const p of parsed) {
    if (seen.has(key(p.path))) throw new HttpError(400, `Chemin en double : ${p.path}`);
    seen.add(key(p.path));
  }

  const stats: ImportResult = { pages: 0, folders: 0, links: { resolved: 0, unresolved: 0 }, images: 0, skipped, notes: [] };
  const ids = new Map<string, string>(); // chemin normalisé (minuscules) -> id de page
  const ensure = (path: string, title: string, parentId: string | null, folder: boolean) => {
    const row = createPage(db, { spaceId: input.spaceId, parentId, title: title.slice(0, 300) }, input.userId);
    ids.set(key(path), row.id);
    if (folder) stats.folders++; else stats.pages++;
    return row.id;
  };

  db.transaction(() => {
    // Les parents d'abord : tri par profondeur puis par nom.
    const order = [...parsed].sort((a, b) => a.path.split('/').length - b.path.split('/').length || a.path.localeCompare(b.path));
    for (const p of order) {
      const segs = p.path.split('/');
      let parent: string | null = null;
      for (let i = 1; i < segs.length; i++) {
        const dir = segs.slice(0, i).join('/');
        parent = ids.get(key(dir)) ?? ensure(dir, humanize(segs[i - 1]!), parent, true);
      }
      const existing = ids.get(key(p.path));
      if (existing) continue; // dossier créé avant que sa page ne soit rencontrée : traité plus bas
      ensure(p.path, p.meta.title || humanize(segs[segs.length - 1]!), parent, false);
    }

    const resolveLink = (href: string, from: string) => {
      let target = href.split('#')[0]!.split('?')[0]!;
      try { target = decodeURIComponent(target); } catch { /* inchangé */ }
      if (!target) return null;
      const abs = target.startsWith('/') ? normPath(target) : normPath(`${from.split('/').slice(0, -1).join('/')}/${target}`);
      const candidates = [abs, abs.startsWith(prefix) ? abs.slice(prefix.length) : abs, stripLocale(abs)];
      for (const c of candidates) { const id = ids.get(key(c)); if (id) return id; }
      return null;
    };

    for (const p of parsed) {
      const id = ids.get(key(p.path))!;
      const notes = new Set<string>();
      const imagesBefore = stats.images;
      const raw = markdownToDoc(p.body, { resolveLink, from: p.path, stats, notes });
      const doc = sanitizeDoc(raw);
      if (stats.images > imagesBefore) notes.add(`${stats.images - imagesBefore} image(s) par chemin non importée(s)`);
      if (p.body.trim() && (doc.content ?? []).every((n) => n.type === 'paragraph' && !n.content?.length)) notes.add('page vide après conversion : contenu non reconnu');
      if (notes.size) stats.notes!.push({ path: p.path, notes: [...notes] });
      updatePage(db, id, { content: doc, title: p.meta.title || undefined }, input.userId, input.cloner, { freshSyncedIds: true });
    }
  })();
  return stats;
}
