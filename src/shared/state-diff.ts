import type { Change, State, Value } from './types';

const sameValue = (a: Value | undefined, b: Value | undefined): boolean => {
    if (a === b) {
        return true;
    }
    if (a === undefined || b === undefined) {
        return false;
    }
    return JSON.stringify(a) === JSON.stringify(b);
};

/** Settings that differ between two states (for UI highlights and preset apply). */
export function stateChanges(from: State, to: State): Change[] {
    const ids = new Set([...Object.keys(from), ...Object.keys(to)]);
    const changes: Change[] = [];
    for (const id of ids) {
        if (sameValue(from[id], to[id])) {
            continue;
        }
        changes.push({
            id,
            from: from[id] ?? null,
            to: to[id]!,
        });
    }
    changes.sort((a, b) => a.id.localeCompare(b.id));
    return changes;
}
