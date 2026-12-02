import { describe, expect, it } from 'vitest';
import { replaceText } from '../src/lib/doc-edit.js';
import type { DocNode } from '../src/lib/content.js';

const paragraph = (n: number): DocNode => ({ type: 'doc', content: [{ type: 'paragraph', content:
  Array.from({ length: n }, (_, i) => ({ type: 'text', text: 'a'.repeat(20), ...(i % 2 ? { marks: [{ type: 'bold' }] } : {}) })) }] });

describe('replaceText', () => {
  it('s’arrête dès que le nombre attendu est dépassé', () => {
    expect(() => replaceText(paragraph(10), 'a', 'b', 1)).toThrow('Plus de 1');
  });

  it('reste rapide sur un bloc de 50 000 nœuds', () => {
    const t = Date.now();
    expect(() => replaceText(paragraph(50_000), 'a', 'b', 1000)).toThrow('Plus de 1000');
    expect(replaceText(paragraph(50_000), 'a'.repeat(1000), 'b', 1000).found).toBe(1000);
    expect(Date.now() - t).toBeLessThan(2000);
  });
});
