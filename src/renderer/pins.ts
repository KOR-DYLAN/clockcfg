/*
 * Clocks pinned to the summary. They belong to the person at this computer, not to a project.
 */
import type { ClockNode } from '../shared/types';
import { app, nodeById } from './store.js';

/** localStorage: ids of the nodes of a chip, in the order they were pinned. */
const key = (): string => 'clockcfg.pins.' + app.chipName;

function stored(): string[] {
    try {
        const ids: unknown = JSON.parse(localStorage.getItem(key()) ?? '[]');
        return Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : [];
    } catch {
        return [];
    }
}

/** A node that the chip file no longer has is left out, but not forgotten. */
export function pinnedNodes(): ClockNode[] {
    return stored()
        .map(nodeById)
        .filter((node) => node !== undefined);
}

export function isPinned(id: string): boolean {
    return stored().includes(id);
}

export function setPinned(id: string, pinned: boolean): void {
    const others = stored().filter((other) => other !== id);
    localStorage.setItem(key(), JSON.stringify(pinned ? [...others, id] : others));
}
