/*
 * Search of nodes by name.
 */
import type { ClockNode } from './types';

/** Between the words of a name. */
const SEPARATOR = /[\s_\-.:/]/;

/** How well `word` fits a name, 0 is best; undefined if it is not in it. */
function rank(name: string, word: string): number | undefined {
    if (name === word) {
        return 0;
    }
    let at = name.indexOf(word);
    if (at < 0) {
        return undefined;
    }
    if (at === 0) {
        return 1;
    }
    for (; at > 0; at = name.indexOf(word, at + 1)) {
        if (SEPARATOR.test(name[at - 1])) {
            return 2;
        }
    }
    return 3;
}

/**
 * Nodes whose id or label has every word of the query, the best fit first: the whole name, its
 * start, the start of a word in it, anywhere. Among equals the shorter name, then the chip's order.
 */
export function findNodes(nodes: ClockNode[], query: string): ClockNode[] {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) {
        return [];
    }
    const found: { node: ClockNode; score: number }[] = [];
    for (const node of nodes) {
        const names = [node.id, node.label ?? ''].map((name) => name.toLowerCase());
        let score = 0;
        for (const word of words) {
            const ranks = names.map((n) => rank(n, word)).filter((r) => r !== undefined);
            score += ranks.length ? Math.min(...ranks) : Infinity;
        }
        if (score < Infinity) {
            found.push({ node, score });
        }
    }
    return found
        .sort((a, b) => a.score - b.score || a.node.id.length - b.node.id.length)
        .map(({ node }) => node);
}
