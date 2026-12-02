// Retouches ciblées d'un document TipTap (outils MCP) : le reste du document n'est pas touché.
import type { DocNode } from './content.js';

/**
 * Remplacement exact dans le texte. Un passage peut traverser des mises en forme différentes (le texte de remplacement prend
 * celle du début du passage), jamais deux blocs ni un élément en ligne (retour à la ligne, mention).
 * `max` : au-delà, on s'arrête aussitôt avec une erreur. Coût linéaire (texte et nœuds), pour ne pas bloquer le serveur.
 */
export function replaceText(doc: DocNode, find: string, replace: string, max: number): { doc: DocNode; found: number } {
  let found = 0;
  const run = (nodes: DocNode[], code: boolean): DocNode[] => {
    const full = nodes.map((n) => n.text ?? '').join('');
    const hits: number[] = [];
    for (let i = full.indexOf(find); i !== -1; i = full.indexOf(find, i + find.length)) {
      if (++found > max) throw new Error(`Plus de ${max} occurrence(s) trouvée(s), ${max} attendue(s) : rien n’a été modifié`);
      hits.push(i);
    }
    if (!hits.length) return nodes;
    if (!code && replace.includes('\n')) throw new Error('replace ne peut contenir de retour à la ligne que dans un bloc de code');
    // Position de début de chaque nœud dans le texte réuni.
    let at = 0;
    const spans = nodes.map((n) => { const start = at; at += n.text!.length; return { n, start, end: at }; });
    const out: DocNode[] = [];
    // Les positions demandées ne font qu'avancer : `j` ne revient jamais en arrière.
    let j = 0;
    const seek = (pos: number) => { while (j < spans.length && spans[j]!.end <= pos) j++; };
    const keep = (from: number, to: number) => {
      seek(from);
      for (let k = j; k < spans.length && spans[k]!.start < to; k++) {
        const s = spans[k]!;
        const a = Math.max(from, s.start);
        const b = Math.min(to, s.end);
        if (a < b) out.push({ ...s.n, text: full.slice(a, b) });
      }
    };
    let pos = 0;
    for (const hit of hits) {
      keep(pos, hit);
      seek(hit);
      if (replace) out.push({ ...spans[j]!.n, text: replace });
      pos = hit + find.length;
    }
    keep(pos, full.length);
    return out;
  };
  const walk = (node: DocNode): DocNode => {
    if (!node.content) return node;
    const content: DocNode[] = [];
    let texts: DocNode[] = [];
    const flush = () => { if (texts.length) content.push(...run(texts, node.type === 'codeBlock')); texts = []; };
    for (const child of node.content) {
      if (child.type === 'text') texts.push(child);
      else { flush(); content.push(walk(child)); }
    }
    flush();
    return { ...node, content };
  };
  return { doc: walk(doc), found };
}

const plain = (n: DocNode): string => n.text ?? (n.content ?? []).map(plain).join('');

/** Insère des blocs au début, ou juste après le titre de premier niveau du document dont le texte est `heading` (casse ignorée). */
export function insertBlocks(doc: DocNode, blocks: DocNode[], heading?: string): DocNode {
  const content = doc.content ?? [];
  let at = 0;
  if (heading !== undefined) {
    const wanted = heading.trim().toLowerCase();
    const hits = content.flatMap((n, i) => (n.type === 'heading' && plain(n).trim().toLowerCase() === wanted ? [i] : []));
    if (hits.length !== 1) throw new Error(hits.length ? `Plusieurs titres « ${heading} » : insertion ambiguë` : `Titre « ${heading} » introuvable`);
    at = hits[0]! + 1;
  }
  return { ...doc, content: [...content.slice(0, at), ...blocks, ...content.slice(at)] };
}
