/*
 * Undo and redo of settings. A step is the whole state: it is small, and any action (a value, a
 * preset, a solution) can be taken back the same way.
 */
import type { State } from '../shared/types';
import { byId } from './dom.js';

const MAX_STEPS = 200;
/** Changes of one setting that follow each other faster than this are one step (typing), ms. */
const MERGE = 1000;

let past: State[] = [];
let future: State[] = [];
let last = { key: '', time: 0 };

function refresh(): void {
    byId<HTMLButtonElement>('undoSetBtn').disabled = !past.length;
    byId<HTMLButtonElement>('redoSetBtn').disabled = !future.length;
}

/** Call with the state before a change; `key` names what is changed. */
export function remember(before: State, key: string): void {
    const now = Date.now();
    if (!key || key !== last.key || now - last.time > MERGE || !past.length) {
        past.push({ ...before });
        past = past.slice(-MAX_STEPS);
    }
    last = { key, time: now };
    future = [];
    refresh();
}

/** The state to go to, or undefined. `current` can be reached again the other way. */
export function step(direction: 'undo' | 'redo', current: State): State | undefined {
    const [from, to] = direction === 'undo' ? [past, future] : [future, past];
    const state = from.pop();
    if (state) {
        to.push({ ...current });
    }
    last = { key: '', time: 0 };
    refresh();
    return state;
}

export function clearHistory(): void {
    past = [];
    future = [];
    refresh();
}
