/*
 * Right hand side: summary, engine in use, driver notes and errors.
 */
import type { EvalResult, Issue } from '../shared/types';
import { showSheet } from './diagram.js';
import { byId, html } from './dom.js';
import { formatHz } from './format.js';
import { app, chip, nodeById, sheetOf, sheets } from './store.js';

function paintSummary(result: EvalResult): void {
    const list = byId('summary');
    list.replaceChildren();
    const add = (name: string, value: string): void => {
        list.append(html('dt', '', name), html('dd', '', value));
    };

    for (const id of chip().summary || []) {
        // "HCLK /" reads better as "HCLK"
        const label = nodeById(id)!.label.replace(/\s*\/$/, '');
        add(label, formatHz(result.freq[id] || 0));
    }
    if (result.flash_ws !== undefined) {
        add('Flash wait states', String(result.flash_ws));
    }
}

function paintEngine(result: EvalResult): void {
    const line = byId('engine');
    if (result.engine === 'driver') {
        line.textContent = `Engine: chipset driver (${result.driver})`;
    } else {
        const why = result.driver_warning ? ` \u2014 ${result.driver_warning}` : '';
        line.textContent = 'Engine: built-in model' + why;
    }
    line.classList.toggle('warn', !!result.driver_warning);

    byId('notes').replaceChildren(...(result.notes || []).map((n) => html('li', '', n.msg)));
}

/** One error; clicking it jumps to the node. */
function errorItem(error: Issue): HTMLLIElement {
    const node = nodeById(error.id);
    const sheet = node ? sheets().find((s) => s.id === sheetOf(node)) : undefined;
    const prefix = sheets().length > 1 && sheet ? `[${sheet.title}] ` : '';
    const item = html('li', '', `${prefix}${node ? node.label : error.id}: ${error.msg}`);
    if (node) {
        item.className = 'click';
        item.onclick = () => showSheet(sheetOf(node), node.id);
    }
    return item;
}

function paintErrors(result: EvalResult): void {
    const list = byId('errors');
    list.replaceChildren(...result.errors.map(errorItem));
    if (result.fatal) {
        list.appendChild(html('li', '', result.fatal));
    }
    if (!result.errors.length && !result.fatal) {
        list.appendChild(html('li', 'none', 'No errors'));
    }

    // error marker on sheet tabs
    const failed = result.errors.map((e) => nodeById(e.id)).filter((n) => n !== undefined);
    const failedSheets = new Set(failed.map(sheetOf));
    for (const tab of byId('tabs').children) {
        tab.classList.toggle('err', failedSheets.has((tab as HTMLElement).dataset.sheet!));
    }
}

export function paintSidebar(result: EvalResult): void {
    if (!app.chip) {
        return;
    }
    paintSummary(result);
    paintEngine(result);
    paintErrors(result);
}
