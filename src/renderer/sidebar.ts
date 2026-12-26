/*
 * Right hand side: summary, engine in use, driver notes and errors.
 */
import { stoppedBy } from '../shared/stopped.js';
import type { ClockNode, EvalResult, Issue } from '../shared/types';
import { paint } from './controller.js';
import { select } from './detail.js';
import { markFailedSheets, showSheet } from './diagram.js';
import { button, byId, html } from './dom.js';
import { formatClock } from './format.js';
import { pinnedNodes, setPinned } from './pins.js';
import { app, bypassNote, chip, nodeById, sheetOf, sheets } from './store.js';

/** Clocks named in a tooltip. */
const NAMED = 20;

/** Name and rate of a clock; the name leads to the node. */
function summaryRow(node: ClockNode, result: EvalResult): [HTMLElement, HTMLElement] {
    // "HCLK /" reads better as "HCLK"
    const name = button(node.label.replace(/\s*\/$/, '') || node.id, () => goTo(node), 'link');
    name.title = `Show ${node.id}`;
    const label = html('dt');
    label.append(name);
    const rate = formatClock(result.freq[node.id] ?? 0) + bypassNote(node);
    const value = html('dd', '', rate);
    value.classList.toggle(
        'bad',
        result.errors.some((e) => e.id === node.id),
    );
    return [label, value];
}

function unpin(node: ClockNode): void {
    const at = pinnedNodes().indexOf(node);
    setPinned(node.id, false);
    paint();
    // the keyboard goes on with the next one
    const left = byId('pinned').querySelectorAll<HTMLElement>('.unpin');
    left[Math.min(at, left.length - 1)]?.focus();
}

function paintSummary(result: EvalResult): void {
    const pinned = pinnedNodes();
    const box = byId('pinned');
    // the buttons are new after every evaluation: keep the focus where it was
    const old = [...document.querySelectorAll('#pinned button, #summary button')];
    const focused = old.indexOf(document.activeElement!);

    box.hidden = !pinned.length;
    box.replaceChildren(
        ...pinned.flatMap((node) => {
            const [name, rate] = summaryRow(node, result);
            const remove = button('\u00d7', () => unpin(node), 'unpin');
            remove.title = remove.ariaLabel = `Unpin ${node.id}`;
            rate.append(remove);
            return [name, rate];
        }),
    );

    const list = byId('summary');
    list.replaceChildren(
        ...(chip().summary || [])
            .map((id) => nodeById(id)!)
            .filter((node) => !pinned.includes(node))
            .flatMap((node) => summaryRow(node, result)),
    );
    if (result.flash_ws !== undefined) {
        list.append(html('dt', '', 'Flash wait states'), html('dd', '', String(result.flash_ws)));
    }
    if (focused >= 0) {
        const now = document.querySelectorAll<HTMLElement>('#pinned button, #summary button');
        now[focused]?.focus({ preventScroll: true });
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

function goTo(node: ClockNode): void {
    showSheet(sheetOf(node), node.id);
    select(node.id);
}

/** One error; clicking it jumps to the node. */
function errorItem(error: Issue, stopped: string[]): HTMLLIElement {
    const node = nodeById(error.id);
    const sheet = node ? sheets().find((s) => s.id === sheetOf(node)) : undefined;
    const prefix = sheets().length > 1 && sheet ? `[${sheet.title}] ` : '';
    const item = html('li', '', `${prefix}${node ? node.label : error.id}: ${error.msg}`);
    if (stopped.length) {
        const text = `stops ${stopped.length} clock${stopped.length > 1 ? 's' : ''} behind it`;
        const effect = html('div', 'effect', text);
        const more = stopped.length > NAMED ? '\n…' : '';
        effect.title = stopped.slice(0, NAMED).join('\n') + more;
        item.append(effect);
    }
    if (node) {
        item.classList.add('click');
        item.onclick = () => goTo(node);
    }
    return item;
}

function paintErrors(result: EvalResult): void {
    const list = byId('errors');
    const stopped = stoppedBy(chip().nodes, app.state, result);
    const shown = new Set<string>();
    list.replaceChildren(
        ...result.errors.map((error) => {
            // once per node
            const behind = shown.has(error.id) ? [] : (stopped.get(error.id) ?? []);
            shown.add(error.id);
            return errorItem(error, behind);
        }),
    );
    if (result.fatal) {
        list.appendChild(html('li', '', result.fatal));
    }
    const count = result.errors.length + (result.fatal ? 1 : 0);
    if (!count) {
        list.appendChild(html('li', 'none', 'No errors'));
    }
    const badge = byId('errorBadge');
    badge.hidden = !count;
    badge.textContent = `${count} error${count > 1 ? 's' : ''}`;
    badge.title = 'Go to the next error';
    markFailedSheets();
}

/** The badge in the header: from one node with an error to the next. */
export function initErrorBadge(): void {
    byId('errorBadge').onclick = () => {
        const ids = [...new Set(app.result?.errors.map((e) => e.id))];
        const nodes = ids.map(nodeById).filter((n) => n !== undefined);
        if (nodes.length) {
            const current = nodes.findIndex((n) => n.id === app.selected);
            goTo(nodes[(current + 1) % nodes.length]);
        } else {
            byId('errors').scrollIntoView({ block: 'nearest' });
        }
    };
}

export function paintSidebar(result: EvalResult): void {
    if (!app.chip) {
        return;
    }
    paintSummary(result);
    paintEngine(result);
    paintErrors(result);
}
