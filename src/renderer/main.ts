/*
 * Entry point of the page: wire up the controls and load the first chip.
 */
import { api } from './api.js';
import { initCompare } from './compare-dialog.js';
import { initDetail } from './detail.js';
import { byId, option, setStatus } from './dom.js';
import { initDiagramKeys } from './diagram-keys.js';
import { initFind } from './find-box.js';
import { initHistory } from './controller.js';
import { initLayoutEditing } from './layout-edit.js';
import { LAST_CHIP, loadChip } from './loader.js';
import { initModal } from './modal.js';
import { guardDirty, initProjects } from './projects.js';
import { initPresets } from './presets.js';
import { initMemory } from './memory-dialog.js';
import { initErrorBadge } from './sidebar.js';
import { initSolver } from './solver-dialog.js';
import { app } from './store.js';
import { initToolbar } from './toolbar.js';
import { initTree } from './tree-view.js';
import { initZoom } from './zoom.js';

async function start(): Promise<void> {
    // the window takes its title from the page
    document.title = `${document.title} ${window.clk.version}`.trim();
    initModal();
    initToolbar();
    initDetail();
    initProjects();
    initPresets(guardDirty);
    initSolver();
    initMemory();
    initCompare(() => byId('loadMemBtn').click());
    initErrorBadge();
    initTree();
    initFind();
    initDiagramKeys();
    initHistory();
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
        const last = localStorage.getItem(LAST_CHIP);
        selector.value = last && chips.includes(last) ? last : chips[0];
        await loadChip(selector.value);
    } else {
        setStatus('no chip descriptions in chips/: see document/driver-api.md', true);
    }
}

start().catch((e: Error) => setStatus('failed to load: ' + e.message, true));
