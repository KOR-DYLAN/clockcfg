/*
 * The structure of a clock tree, read off the kinds and connections of its nodes. Nothing here
 * knows a chipset: no node, sheet or block names. The chip generator arranges sheets with it and
 * the page draws with it, so both see the same groups.
 */
import type { ClockNode } from './types';

/** What is needed of a node; the generator works on nodes that have no sheet yet. */
export type StructureNode = Pick<ClockNode, 'id' | 'type' | 'in' | 'inputs' | 'hw'>;

export function inputsOf(node: StructureNode): string[] {
    return node.type === 'mux' ? node.inputs! : node.in ? [node.in] : [];
}

/** The driver clock a node belongs to: selector, divider and gate of one clock share it. */
export const clockOf = (node: StructureNode): string => node.hw ?? node.id;

/** The gate of an oscillator that can be switched off. `source` is the input of `target`. */
export function isSourceGate(source: StructureNode, target: StructureNode): boolean {
    return (
        source.type === 'source' && target.type === 'gate' && clockOf(source) === clockOf(target)
    );
}

/**
 * A divider at the output of a PLL is a part of that PLL and is drawn below it, inside its cell.
 * `source` is the input of `target`.
 */
export function isPllDivider(source: StructureNode, target: StructureNode): boolean {
    return source.type === 'pll' && target.type === 'divider' && target.in === source.id;
}

/** PLL id -> its dividers, among `nodes`. */
export function pllCells<T extends StructureNode>(nodes: T[]): Map<string, T[]> {
    const cells = new Map<string, T[]>();
    const byId = new Map(nodes.map((n) => [n.id, n]));
    for (const n of nodes) {
        if (n.type === 'pll' && !cells.has(n.id)) {
            cells.set(n.id, []);
        }
        const source = n.in ? byId.get(n.in) : undefined;
        if (source && isPllDivider(source, n)) {
            cells.set(source.id, [...(cells.get(source.id) ?? []), n]);
        }
    }
    return cells;
}

/**
 * Nodes that belong together: joined by a connection `joined` accepts, or parts of one driver
 * clock. In the order of `nodes`.
 */
export function clusters<T extends StructureNode>(
    nodes: T[],
    joined: (source: T, target: T) => boolean,
): T[][] {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const root = new Map(nodes.map((n) => [n.id, n.id]));
    const find = (id: string): string => {
        while (root.get(id) !== id) {
            id = root.get(id)!;
        }
        return id;
    };
    const ofClock = new Map<string, string>();
    for (const n of nodes) {
        const sibling = ofClock.get(clockOf(n));
        if (sibling) {
            root.set(find(n.id), find(sibling));
        }
        ofClock.set(clockOf(n), n.id);
        for (const input of inputsOf(n)) {
            const source = byId.get(input);
            if (source && joined(source, n)) {
                root.set(find(n.id), find(input));
            }
        }
    }
    const groups = new Map<string, T[]>();
    for (const n of nodes) {
        const key = find(n.id);
        const group = groups.get(key);
        if (group) {
            group.push(n);
        } else {
            groups.set(key, [n]);
        }
    }
    return [...groups.values()];
}
