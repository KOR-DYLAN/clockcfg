/*
 * "Solve": find settings for target frequencies.
 */
import type { ClockNode, Solution, SolveResult } from '../shared/types';
import { api } from './api.js';
import { evaluate } from './controller.js';
import { syncControls } from './diagram.js';
import { button, byId, html, option, setStatus } from './dom.js';
import { formatError, formatHz, formatValue } from './format.js';
import { closeModal, openModal } from './modal.js';
import { stateChanged } from './projects.js';
import { app, chip, nodeById } from './store.js';

const MHz = (hz: number): number => +(hz / 1e6).toPrecision(9);

interface Target {
    node: string;
    freq: number;
}

interface TargetRow {
    element: HTMLElement;
    read(): Target;
}

/** A node selector with a frequency in MHz. */
function targetRow(
    choices: ClockNode[],
    node: string,
    mhz: number,
    onRemove: () => void,
): TargetRow {
    const element = html('div', 'trow');
    const select = html('select');
    for (const n of choices) {
        const label = n.label.replace(/\s*\/$/, '');
        select.appendChild(option(n.id, `${label}  (${n.id})`));
    }
    select.value = node;

    const input = html('input');
    input.type = 'number';
    input.step = 'any';
    input.min = '0';
    input.value = String(mhz);

    const remove = button('×', onRemove);
    remove.title = 'Remove';

    element.append(select, input, html('span', 'unit', 'MHz'), remove);
    const read = (): Target => ({ node: select.value, freq: Number(input.value) * 1e6 });
    return { element, read };
}

function applySolution(solution: Solution): void {
    app.state = { ...chip().default_state, ...solution.state };
    syncControls();
    evaluate();
    stateChanged();
    closeModal();

    const count = solution.changes.length;
    setStatus(
        count
            ? `applied: ${count} setting${count > 1 ? 's' : ''} changed`
            : 'settings already match',
    );
}

function solutionCard(solution: Solution): HTMLElement {
    const card = html('div', 'res');
    const exact = solution.error < 1e-9;

    const title = html('div', 'rt');
    const quality = exact ? 'Exact' : 'Error ' + formatError(solution.error);
    title.append(
        html('span', exact ? 'ok' : 'near', quality),
        button('Apply', () => applySolution(solution)),
    );

    const reached = html('div', 'rl');
    solution.targets.forEach((t, i) => {
        const wanted = t.error > 1e-9 ? ` (target ${formatHz(t.target)})` : '';
        reached.append(i ? '  ·  ' : '', html('b', '', t.node), ` ${formatHz(t.actual)}${wanted}`);
    });

    const changes = solution.changes
        .map((c) => `${c.id} ${formatValue(c.from)} → ${formatValue(c.to)}`)
        .join(', ');
    const summary = changes
        ? 'Changes: ' + changes
        : 'No changes needed: the current settings already do this.';

    card.append(title, reached, html('div', 'rl', summary));
    return card;
}

function showSolutions(result: SolveResult, box: HTMLElement, message: HTMLElement): void {
    const count = result.solutions.length;
    if (!count) {
        message.className = 'msg bad';
        message.textContent = result.truncated
            ? 'Search stopped before finding a solution (too large). Try fixing more settings.'
            : 'No setting reaches these targets within the clock limits. Check the targets, or unlock settings that are kept fixed.';
        return;
    }

    message.className = 'msg';
    message.textContent = result.exact
        ? `${count} exact solution${count > 1 ? 's' : ''}, fewest changes first.`
        : `No exact solution. Closest within ${formatError(result.tolerance!)}, smallest error first.`;
    if (result.truncated) {
        message.textContent += ' (search was cut short; there may be better ones)';
    }
    box.append(...result.solutions.map(solutionCard));
}

/** Settings the user can pin so that the search leaves them alone. */
function pinList(): { element: HTMLElement; checked(): string[] } {
    const adjustable = chip().nodes.filter(
        (n) =>
            n.type === 'mux' ||
            ((n.type === 'divider' || n.type === 'multiplier') && (n.values || n.range)),
    );

    const pins = html('div', 'pins');
    const boxes = adjustable.map((n) => {
        const label = html('label');
        label.title = n.label;
        const checkbox = html('input');
        checkbox.type = 'checkbox';
        checkbox.value = n.id;
        label.append(checkbox, n.id);
        pins.appendChild(label);
        return checkbox;
    });

    const element = html('details');
    element.append(html('summary', '', 'Keep these settings fixed'), pins);
    const checked = (): string[] => boxes.filter((b) => b.checked).map((b) => b.value);
    return { element, checked };
}

function fillDialog(body: HTMLElement): void {
    const choices = (chip().summary || []).map((id) => nodeById(id)!).filter(Boolean);
    const currentMHz = (id: string): number => MHz(app.result?.freq[id] || 0);

    const rowBox = html('div');
    const results = html('div');
    const message = html('p', 'msg', '');
    const rows = new Set<TargetRow>();

    const addRow = (node: ClockNode): void => {
        const row: TargetRow = targetRow(choices, node.id, currentMHz(node.id), () => {
            rows.delete(row);
            row.element.remove();
        });
        rows.add(row);
        rowBox.appendChild(row.element);
    };
    if (choices.length) {
        addRow(choices[0]);
    }

    const add = button('Add target', () => {
        const used = new Set([...rows].map((r) => r.read().node));
        const free = choices.find((n) => !used.has(n.id));
        if (free) {
            addRow(free);
        }
    });

    const pins = pinList();
    const solve = button('Solve', async () => {
        const targets = [...rows].map((r) => r.read());
        if (!targets.length || targets.some((t) => !(t.freq > 0))) {
            message.textContent = 'Enter a positive frequency for every target.';
            message.className = 'msg bad';
            return;
        }
        message.textContent = 'Searching…';
        message.className = 'msg';
        results.replaceChildren();
        solve.disabled = true;
        try {
            const result = await api<SolveResult>('solve', 'POST', {
                chip: app.chipName,
                targets,
                state: app.state,
                fixed: pins.checked(),
                max_solutions: 5,
            });
            showSolutions(result, results, message);
        } catch (e) {
            message.textContent = (e as Error).message;
            message.className = 'msg bad';
        }
        solve.disabled = false;
    });

    const actions = html('div', 'acts');
    actions.append(add, button('Close', closeModal), solve);
    body.append(rowBox, pins.element, actions, message, results);
}

export function initSolver(): void {
    byId('solveBtn').onclick = () => openModal('Solve for target frequencies', fillDialog, true);
}
