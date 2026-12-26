/*
 * Loading a chip into the page.
 */
import type { ChipResponse, Project } from '../shared/types';
import { api } from './api.js';
import { evaluate } from './controller.js';
import { resetDetail } from './detail.js';
import { build, renderTabs } from './diagram.js';
import { byId, setStatus } from './dom.js';
import { loadLayout } from './layout-edit.js';
import { renderProjectName, restoreSettings } from './projects.js';
import { syncPresetSelector } from './presets.js';
import { app, sheets } from './store.js';
import { clearHistory } from './history.js';
import { openSheetView } from './zoom.js';

/** localStorage: the chip to start with next time. */
export const LAST_CHIP = 'clockcfg.chip';

/** `preset` opens a project; without it the last session is restored. */
export async function loadChip(name: string, preset?: Project): Promise<void> {
    app.chipName = name;
    localStorage.setItem(LAST_CHIP, name);
    app.chip = await api<ChipResponse>('chip/' + name);
    app.state = { ...app.chip.default_state };
    byId('title').textContent = byId('title').title = app.chip.title || app.chip.chip;

    const layoutProblem = await loadLayout();
    app.result = null;
    app.selected = null;
    resetDetail();
    app.sheet = sheets()[0].id;

    await restoreSettings(preset);
    clearHistory();
    syncPresetSelector();
    renderTabs();
    build();
    openSheetView();
    renderProjectName();
    evaluate();

    if (layoutProblem) {
        setStatus(layoutProblem, true);
    }
}
