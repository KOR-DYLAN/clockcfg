/*
 * Entry point of the page: wire up the controls and load the first chip.
 */
import { api } from './api.js';
import { initDetail } from './detail.js';
import { byId, option, setStatus } from './dom.js';
import { initLayoutEditing } from './layout-edit.js';
import { loadChip } from './loader.js';
import { initModal } from './modal.js';
import { guardDirty, initProjects } from './projects.js';
import { initPresets } from './presets.js';
import { initSolver } from './solver-dialog.js';
import { app } from './store.js';
import { initTree } from './tree-dialog.js';
import { initZoom } from './zoom.js';

async function start(): Promise<void> {
    initModal();
    initDetail();
    initProjects();
    initPresets(guardDirty);
    initSolver();
    initTree();
    initLayoutEditing();
    initZoom();

    const chips = await api<string[]>('chips');
    const selector = byId<HTMLSelectElement>('chipSel');
    selector.append(...chips.map((name) => option(name)));
    selector.onchange = () => {
        guardDirty(
            () => loadChip(selector.value),
            () => {
                selector.value = app.chipName;
            },
        );
    };
    if (chips.length) {
        await loadChip(chips[0]);
    }
}

start().catch((e: Error) => setStatus('failed to load: ' + e.message, true));
