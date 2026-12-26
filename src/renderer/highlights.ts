/*
 * Briefly mark diagram nodes whose settings changed after an action (preset, solve, decode, …).
 */
import type { State } from '../shared/types';
import { nodeOfKey } from '../shared/pll-params.js';
import { stateChanges } from '../shared/state-diff.js';

const HIGHLIGHT_MS = 2800;
const EVENT = 'clk-highlight';

let timer = 0;
const active = new Set<string>();

function notify(): void {
    dispatchEvent(new CustomEvent(EVENT));
}

export function highlightedIds(): ReadonlySet<string> {
    return active;
}

export function clearHighlights(): void {
    active.clear();
}

export function highlightIds(ids: string[]): void {
    const next = ids.filter(Boolean);
    if (!next.length) {
        return;
    }
    clearTimeout(timer);
    active.clear();
    for (const id of next) {
        active.add(id);
    }
    notify();
    timer = window.setTimeout(() => {
        clearHighlights();
        notify();
    }, HIGHLIGHT_MS);
}

export function initHighlightSync(sync: () => void): void {
    addEventListener(EVENT, sync);
}

export function highlightDiff(before: State, after: State): void {
    highlightIds(stateChanges(before, after).map((c) => nodeOfKey(c.id)));
}
