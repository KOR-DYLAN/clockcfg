/*
 * The clock tree as it is set up now, as text: one line per clock below the clock it runs from.
 * A line goes to its node in the diagram; the text can be copied.
 */
import { clockTree, treeLineText, treeText, type TreeLine } from '../shared/clock-tree.js';
import { showSheet } from './diagram.js';
import { button, byId, html, setStatus } from './dom.js';
import { closeModal, openModal } from './modal.js';
import { app, chip, nodeById, sheetOf } from './store.js';

/** Lines whose clock matches `filter`, with the clocks they run from. */
function visibleLines(lines: TreeLine[], filter: string): Set<TreeLine> {
    const wanted = filter.trim().toLowerCase();
    if (!wanted) {
        return new Set(lines);
    }
    const shown = new Set<TreeLine>();
    const path: TreeLine[] = [];
    for (const line of lines) {
        path.length = line.depth;
        path.push(line);
        if (line.name.toLowerCase().includes(wanted)) {
            path.forEach((l) => shown.add(l));
        }
    }
    return shown;
}

function fill(body: HTMLElement): void {
    const lines = clockTree(chip().nodes, app.state, app.result?.freq ?? {}, app.result?.freq_hw);

    const filter = html('input');
    filter.type = 'text';
    filter.placeholder = 'Filter by clock name';
    const count = html('span', 'count');
    const copy = button('Copy text', () => {
        const shown = visibleLines(lines, filter.value);
        navigator.clipboard
            .writeText(treeText(lines.filter((l) => shown.has(l))))
            .then(() => setStatus('clock tree copied'))
            .catch((e: Error) => setStatus('copy failed: ' + e.message, true));
    });
    const bar = html('div', 'treebar');
    bar.append(filter, count, copy);

    const list = html('div', 'tree');
    const rows = lines.map((line) => {
        const row = html('div', 'tline', treeLineText(line));
        const node = nodeById(line.node)!;
        row.title = `${node.label} \u2014 show in the diagram`;
        row.onclick = () => {
            closeModal();
            showSheet(sheetOf(node), node.id);
        };
        if (line.details.includes('disabled') || !line.hz) {
            row.classList.add('off');
        }
        list.appendChild(row);
        return row;
    });

    const update = (): void => {
        const shown = visibleLines(lines, filter.value);
        rows.forEach((row, i) => (row.hidden = !shown.has(lines[i])));
        count.textContent = `${shown.size} / ${lines.length} clocks`;
    };
    filter.oninput = update;
    update();

    const actions = html('div', 'acts');
    actions.append(button('Close', closeModal));
    body.append(bar, list, actions);
}

export function initTree(): void {
    byId('treeBtn').onclick = () => {
        if (app.chip) {
            openModal(`Clock tree \u2014 ${chip().title || app.chipName}`, fill, 'full');
        }
    };
}
