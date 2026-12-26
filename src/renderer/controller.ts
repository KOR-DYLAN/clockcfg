/*
 * What happens when settings change: evaluate them and show the result.
 */
import type { EvalResult, State, Value } from '../shared/types';
import { nodeOfKey } from '../shared/pll-params.js';
import { stateChanges } from '../shared/state-diff.js';
import { api } from './api.js';
import { updateDetail } from './detail.js';
import { paintDiagram, syncControls, syncHighlightClasses } from './diagram.js';
import { highlightIds } from './highlights.js';
import { byId, isTyping, setStatus } from './dom.js';
import { remember, step } from './history.js';
import { isModalOpen } from './modal.js';
import { paintSidebar } from './sidebar.js';
import { stateChanged } from './projects.js';
import { app } from './store.js';
import { updateTree } from './tree-view.js';

/** Typing fires many changes; wait this long before evaluating (ms). */
const DEBOUNCE = 60;

let timer = 0;
let latest = 0;

/** Show the last result everywhere. */
export function paint(): void {
    if (!app.result || !app.chip) {
        return;
    }
    paintDiagram();
    paintSidebar(app.result);
    updateDetail();
    updateTree();
}

export function evaluate(): void {
    clearTimeout(timer);
    timer = window.setTimeout(async () => {
        const request = ++latest;
        try {
            const result = await api<EvalResult>('evaluate', 'POST', {
                chip: app.chipName,
                state: app.state,
            });
            // an older answer must not overwrite a newer one
            if (request === latest) {
                app.result = result;
                paint();
            }
        } catch {
            setStatus('evaluate failed', true);
        }
    }, DEBOUNCE);
}

function settingsChanged(ids: string[]): void {
    // a message about an earlier attempt
    setStatus('');
    highlightIds(ids.map(nodeOfKey));
    syncControls();
    syncHighlightClasses();
    evaluate();
    stateChanged();
}

function replaceState(state: State): string[] {
    const ids = stateChanges(app.state, state).map((c) => c.id);
    app.state = { ...state };
    return ids;
}

/**
 * Apply changed settings: refresh the widgets, evaluate, mark the project as changed. Changes with
 * the same `key` that follow each other quickly, as when typing, are undone together.
 */
export function applyChanges(changes: State, key = ''): void {
    const before = app.state;
    const ids = replaceState({ ...before, ...changes });
    if (ids.length) {
        remember(before, key);
    }
    settingsChanged(ids);
}

export function commitValue(id: string, value: Value): void {
    applyChanges({ [id]: value }, id);
}

/** Replace the state (preset, project, solution) and highlight what is different. */
export function applyStateWithHighlight(state: State, ids?: string[]): void {
    const before = app.state;
    const changed = replaceState(state);
    if (changed.length) {
        remember(before, '');
    }
    settingsChanged(ids ?? changed);
}

function travel(direction: 'undo' | 'redo'): void {
    const state = step(direction, app.state);
    if (state) {
        settingsChanged(replaceState(state));
    }
}

export function initHistory(): void {
    byId('undoSetBtn').onclick = () => travel('undo');
    byId('redoSetBtn').onclick = () => travel('redo');
    addEventListener('keydown', (event) => {
        // while the layout is edited, Ctrl + Z is for node positions
        if (!event.ctrlKey || app.editing || isModalOpen() || isTyping(event.target)) {
            return;
        }
        const key = event.key.toLowerCase();
        if (key === 'z' || key === 'y') {
            event.preventDefault();
            travel(key === 'y' || event.shiftKey ? 'redo' : 'undo');
        }
    });
}
