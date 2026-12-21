/*
 * What happens when settings change: evaluate them and show the result.
 */
import type { EvalResult, State, Value } from '../shared/types';
import { api } from './api.js';
import { updateDetail } from './detail.js';
import { paintDiagram, syncControls } from './diagram.js';
import { setStatus } from './dom.js';
import { paintSidebar } from './sidebar.js';
import { stateChanged } from './projects.js';
import { app } from './store.js';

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

/** Apply changed settings: refresh the widgets, evaluate, mark the project as changed. */
export function applyChanges(changes: State): void {
    Object.assign(app.state, changes);
    syncControls();
    evaluate();
    stateChanged();
}

export function commitValue(id: string, value: Value): void {
    applyChanges({ [id]: value });
}
