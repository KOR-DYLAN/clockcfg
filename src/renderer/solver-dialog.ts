/*
 * "Solve": find settings for target frequencies.
 */
import type { ClockNode, Solution, SolveResult, Value } from '../shared/types';
import { api } from './api.js';
import { applyStateWithHighlight } from './controller.js';
import { button, byId, html, option, setStatus } from './dom.js';
import { formatError, formatHz, formatValue } from './format.js';
import { closeModal, openModal } from './modal.js';
import { app, chip, limitOf, inputsOf, nodeById } from './store.js';

const MHz = (hz: number): number => +(hz / 1e6).toPrecision(9);

interface Target {
    node: string;
    freq: number;
}

interface TargetRow {
    element: HTMLElement;
    read(): Target;
}

const CHOICES_ID = 'solveChoices';

/** A PLL whose rate can be set: its range is known. */
const isSettablePll = (n: ClockNode): boolean => n.type === 'pll' && limitOf(n).max !== undefined;

const isAdjustable = (n: ClockNode): boolean =>
    isSettablePll(n) ||
    n.type === 'mux' ||
    ((n.type === 'divider' || n.type === 'multiplier') && !!(n.values || n.range));

/**
 * Clocks that can be a target: those the solver can change, i.e. with a PLL, mux or divider in
 * their path (it leaves sources alone). The parts of one driver clock (`hw`) are left out in
 * favour of the clock itself. The clocks of the summary come first.
 */
function targetChoices(): ClockNode[] {
    const steerable = new Map<string, boolean>();
    const visit = (n: ClockNode): boolean => {
        const known = steerable.get(n.id);
        if (known !== undefined) {
            return known;
        }
        steerable.set(n.id, false); // a loop of muxes ends here
        const result =
            isAdjustable(n) || (n.type !== 'pll' && inputsOf(n).some((id) => visit(nodeById(id)!)));
        steerable.set(n.id, result);
        return result;
    };
    const summary = new Set(chip().summary || []);
    const choices = chip().nodes.filter(
        (n) => visit(n) && !(n.hw && n.hw !== n.id && nodeById(n.hw)),
    );
    return [
        ...choices.filter((n) => summary.has(n.id)),
        ...choices.filter((n) => !summary.has(n.id)),
    ];
}

/** A clock name (with suggestions) and a frequency in MHz. */
function targetRow(
    node: string,
    currentMHz: (id: string) => number,
    onRemove: () => void,
): TargetRow {
    const element = html('div', 'trow');
    const name = html('input');
    name.type = 'text';
    name.spellcheck = false;
    name.placeholder = 'clock name';
    name.setAttribute('list', CHOICES_ID);
    name.value = node;

    const input = html('input');
    input.type = 'number';
    input.step = 'any';
    input.min = '0';
    input.value = String(currentMHz(node));
    name.onchange = () => {
        if (nodeById(name.value.trim())) {
            input.value = String(currentMHz(name.value.trim()));
        }
    };

    const remove = button('×', onRemove);
    remove.title = 'Remove';

    element.append(name, input, html('span', 'unit', 'MHz'), remove);
    const read = (): Target => ({ node: name.value.trim(), freq: Number(input.value) * 1e6 });
    return { element, read };
}

function applySolution(solution: Solution): void {
    const merged = { ...chip().default_state, ...solution.state };
    applyStateWithHighlight(
        merged,
        solution.changes.map((c) => c.id),
    );
    closeModal();

    const count = solution.changes.length;
    setStatus(
        count
            ? `applied: ${count} setting${count > 1 ? 's' : ''} changed`
            : 'settings already match',
    );
}

/** The setting of a PLL is its rate. */
const settingText = (id: string, value: Value | null): string =>
    typeof value === 'number' && nodeById(id)?.type === 'pll'
        ? value > 0
            ? formatHz(value)
            : 'off'
        : formatValue(value);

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
        .map((c) => `${c.id} ${settingText(c.id, c.from)} → ${settingText(c.id, c.to)}`)
        .join(', ');
    const summary = changes
        ? 'Changes: ' + changes
        : 'No changes needed: the current settings already do this.';

    card.append(title, reached, html('div', 'rl', summary));

    const { affected } = solution;
    if (affected.length) {
        const names = affected.slice(0, 6).join(', ') + (affected.length > 6 ? ', …' : '');
        const count = `${affected.length} other running clock${affected.length > 1 ? 's' : ''}`;
        const side = html('div', 'rl side', `Also changes ${count}: ${names}`);
        side.title = affected.join('\n');
        card.append(side);
    }
    return card;
}

function showSolutions(result: SolveResult, box: HTMLElement, message: HTMLElement): void {
    const count = result.solutions.length;
    if (!count) {
        message.className = 'msg bad';
        message.textContent = app.result?.errors.length
            ? 'No solution without errors. The current settings already have errors: correct those first.'
            : result.truncated
              ? 'Search stopped before finding a solution (too large). Try fixing more settings.'
              : 'No setting reaches these targets within the clock limits. Check the targets, or unlock settings that are kept fixed.';
        return;
    }

    message.className = 'msg';
    const exact = result.solutions.filter((s) => s.error < 1e-9).length;
    message.textContent = exact
        ? `${exact} exact solution${exact > 1 ? 's' : ''}, fewest side effects first.` +
          (count > exact ? ' The others are not exact.' : '')
        : 'No exact solution. These are the closest, smallest error first.';
    if (result.truncated) {
        message.textContent += ' (search was cut short; there may be better ones)';
    }
    box.append(...result.solutions.map(solutionCard));
}

/** Settings the user can pin so that the search leaves them alone. */
function pinList(): { element: HTMLElement; checked(): string[] } {
    const adjustable = chip().nodes.filter(isAdjustable);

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
    const choices = targetChoices();
    const allowed = new Set(choices.map((n) => n.id));
    const list = html('datalist');
    list.id = CHOICES_ID;
    list.append(...choices.map((n) => option(n.id, n.label.replace(/\s*\/$/, ''))));
    const currentMHz = (id: string): number => MHz(app.result?.freq[id] || 0);

    const rowBox = html('div');
    const results = html('div');
    const message = html('p', 'msg', '');
    const rows = new Set<TargetRow>();

    const addRow = (node: ClockNode): void => {
        const row: TargetRow = targetRow(node.id, currentMHz, () => {
            rows.delete(row);
            row.element.remove();
        });
        rows.add(row);
        rowBox.appendChild(row.element);
    };
    if (choices.length) {
        addRow(choices.find((n) => n.id === app.selected) ?? choices[0]);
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
        const unknown = targets.find((t) => !allowed.has(t.node));
        if (unknown) {
            message.textContent = `"${unknown.node}" cannot be a target: pick a clock from the list (sources and PLLs without a rate setting are not changed).`;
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
                max_error: 0.5,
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
    body.append(list, rowBox, pins.element, actions, message, results);
}

export function initSolver(): void {
    byId('solveBtn').onclick = () => openModal('Solve for target frequencies', fillDialog, true);
}
