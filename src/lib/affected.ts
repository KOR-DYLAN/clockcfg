/*
 * What a change of settings does to the clocks nobody asked about.
 */
import type { Chip, State } from '../shared/types';

/**
 * Running clocks whose rate differs between two evaluations. The targets and the nodes they run
 * from in `state` are left out: those were meant to change.
 */
export function affectedClocks(
    chip: Chip,
    state: State,
    before: Record<string, number>,
    after: Record<string, number>,
    targets: string[],
): string[] {
    const byId = new Map(chip.nodes.map((n) => [n.id, n]));
    const onTheWay = new Set<string>();
    for (const target of targets) {
        let node = byId.get(target);
        while (node && !onTheWay.has(node.id)) {
            onTheWay.add(node.id);
            const input = node.type === 'mux' ? state[node.id] : node.in;
            node = typeof input === 'string' ? byId.get(input) : undefined;
        }
    }
    return chip.nodes
        .filter(({ id }) => {
            const hz = before[id];
            // rates of the simulator are whole Hz
            return !onTheWay.has(id) && hz > 0 && Math.abs((after[id] ?? 0) - hz) > 1;
        })
        .map(({ id }) => id);
}
