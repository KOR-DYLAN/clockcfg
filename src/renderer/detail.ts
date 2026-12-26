/*
 * Panel of the selected node: its values, clock limits, "set rate", port toggle and registers.
 */
import type {
    ClockNode,
    DecodeResult,
    FieldView,
    Issue,
    RateResult,
    RegisterView,
    State,
} from '../shared/types';
import { calculate, formatFormula, rateSteps } from '../shared/rate-formula.js';
import { api } from './api.js';
import { affectedLine, changesText } from './change-text.js';
import { applyChanges, commitValue, evaluate, paint } from './controller.js';
import { build, setSelected, showSheet } from './diagram.js';
import { button, byId, html, option, setStatus, svgRoot, isTyping } from './dom.js';
import { formatClock, formatError, formatHex, formatHz } from './format.js';
import { layoutChanged, pushUndo } from './layout-edit.js';
import { dismissModal, isModalOpen } from './modal.js';
import { isPinned, setPinned } from './pins.js';
import { openSequence } from './sequence-dialog.js';
import { canSolve, openSolver } from './solver-dialog.js';
import {
    app,
    bypassNote,
    consumersOf,
    inputsOf,
    isPort,
    limitOf,
    nodeById,
    sheetOf,
} from './store.js';
import { updateTree } from './tree-view.js';
import { inputSelect, pllEditor, powerSwitch, valueEditor, type Editor } from './widgets.js';

/** A relative error above this is shown as a problem. */
const FAR_OFF = 0.05;

interface FieldWidgets {
    name: string;
    input: HTMLInputElement | HTMLSelectElement;
    /** Cell with the raw bits. */
    bits: HTMLTableCellElement;
    row: HTMLTableRowElement;
}

interface RegisterWidgets {
    id: string;
    hex: HTMLInputElement;
    /** Current register value. */
    value: number;
    fields: FieldWidgets[];
}

/** Cells of the panel that change with every evaluation. */
interface LiveCells {
    frequency: HTMLElement;
    usage?: HTMLElement;
    status: HTMLElement;
    calculation: HTMLElement;
}

/** What the panel was built for; it is rebuilt only when this changes. */
let builtFor: string | null = null;
let live: LiveCells;
let registers: RegisterWidgets[] = [];
let editors: Editor[] = [];

function use(editor: Editor): HTMLElement {
    editors.push(editor);
    return editor.element;
}

export function select(id: string | null): void {
    if (app.selected === id) {
        return;
    }
    setSelected(app.selected, false);
    app.selected = id;
    setSelected(id, true);
    builtFor = null;
    updateDetail();
    updateTree();
}

/** Forget the panel, e.g. after loading another chip. */
export function resetDetail(): void {
    builtFor = null;
}

export function initDetail(): void {
    // a click on the empty canvas deselects
    const canvas = svgRoot();
    canvas.addEventListener('pointerdown', (event) => {
        if (event.target === canvas && !app.panKey && event.button === 0) {
            select(null);
        }
    });
    addEventListener('keydown', (event) => {
        if (event.key !== 'Escape') {
            return;
        }
        if (isModalOpen()) {
            dismissModal();
        } else if (!isTyping(event.target)) {
            select(null);
        }
    });
}

/* ---- live values ---------------------------------------------------------------------------- */

function updateRegister(widgets: RegisterWidgets, register: RegisterView): void {
    if (document.activeElement !== widgets.hex) {
        widgets.hex.value = formatHex(register.value);
    }
    widgets.value = register.value;

    for (const field of widgets.fields) {
        const view = register.fields.find((f) => f.name === field.name);
        if (!view) {
            continue;
        }
        const width = view.hi - view.lo + 1;
        field.bits.textContent = view.ok
            ? `${view.raw.toString(2).padStart(width, '0')}b`
            : 'invalid';
        field.row.classList.toggle('bad', !view.ok);

        if (document.activeElement === field.input) {
            continue;
        }
        if (view.kind === 'map') {
            // -1 when the node value has no encoding
            (field.input as HTMLSelectElement).selectedIndex = view.sel!;
        } else {
            field.input.value = view.ok ? String(view.raw) : '';
        }
    }
}

export function updateDetail(): void {
    const panel = byId('detail');
    if (!app.selected || !app.chip) {
        panel.hidden = true;
        panel.replaceChildren();
        builtFor = null;
        registers = [];
        return;
    }
    const result = app.result;
    if (!result) {
        return;
    }
    const node = nodeById(app.selected)!;
    panel.hidden = false;

    const key = app.chipName + ':' + app.selected;
    if (builtFor !== key) {
        buildDetail(node);
        builtFor = key;
    }

    const hz = result.freq[node.id];
    const limit = limitOf(node);
    const messages = new Set(result.errors.filter((e) => e.id === node.id).map((e) => e.msg));

    editors.forEach((e) => e.sync());
    updateCalculation(node);
    const bypass = bypassNote(node);
    live.frequency.textContent = formatClock(hz) + bypass;
    live.frequency.className = messages.size ? 'bad' : '';
    if (live.usage) {
        // the limits are about what the PLL makes itself
        const percent =
            limit.max && hz && !bypass ? `${((hz / limit.max) * 100).toFixed(1)} % of max` : '';
        live.usage.textContent = percent;
        (live.usage.previousElementSibling as HTMLElement).hidden = live.usage.hidden = !percent;
    }
    updateStatus(node, result.errors);
    const label = live.status.previousElementSibling as HTMLElement;
    label.hidden = live.status.hidden = messages.size === 0;

    for (const widgets of registers) {
        const register = result.registers.find((r) => r.id === widgets.id);
        if (register) {
            updateRegister(widgets, register);
        }
    }
}

/** What is wrong with the node; a button corrects a rate that was entered in the wrong unit. */
function updateStatus(node: ClockNode, errors: Issue[]): void {
    const own = errors.filter((e) => e.id === node.id);
    const lines: HTMLElement[] = [...new Set(own.map((e) => e.msg))].map((msg) =>
        html('div', '', msg),
    );
    const suggest = own.find((e) => e.suggest !== undefined)?.suggest;
    if (suggest !== undefined) {
        lines.push(suggestion(suggest, () => commitValue(node.id, suggest)));
    }
    live.status.replaceChildren(...lines);
}

function suggestion(hz: number, onUse: () => void): HTMLElement {
    const use = button(`Use ${formatHz(hz)}`, onUse);
    use.title = 'The field is in MHz';
    const box = html('div', 'suggest', 'Entered in Hz or kHz? ');
    box.append(use);
    return box;
}

/** Text with exponents (`2^3`) raised. */
function mathText(className: string, text: string): HTMLElement {
    const element = html('div', className);
    text.split(/\^(\w+)/).forEach((part, i) => {
        element.append(i % 2 ? html('sup', '', part) : part);
    });
    return element;
}

/** The formula of the node, and the way from the source to it in numbers. */
function updateCalculation(node: ClockNode): void {
    const box = live.calculation;
    const result = app.result!;
    const steps = rateSteps(nodeById, node.id, app.state, result);
    const own = steps.at(-1)!;
    const names = (name: string): string => (name === 'fin' ? 'Fin' : name.toUpperCase());
    const { text, hz, stoppedBy } = calculate(steps, formatHz);
    const rate = result.freq[node.id] ?? 0;

    const parts: HTMLElement[] = [];
    if (own.kind === 'bypass') {
        parts.push(html('div', '', 'The PLL is off and passes its input on.'));
    }
    if (own.formula && own.kind !== 'stop') {
        parts.push(mathText('formula', `Fout = ${formatFormula(own.formula, names)}`));
    }
    if (stoppedBy !== undefined) {
        const failed = result.errors.some((e) => e.id === stoppedBy);
        parts.push(html('div', '', `no clock: ${stoppedBy} ${failed ? 'has an error' : 'is off'}`));
    } else if (text && own.kind !== 'source') {
        parts.push(mathText('numbers', `= ${text}`));
        if (text !== formatHz(hz)) {
            parts.push(html('div', '', `= ${formatHz(hz)}`));
        }
        // the formula does not cover everything a chipset does
        if (Math.abs(hz - rate) > Math.max(2, rate * 1e-6)) {
            parts.push(html('div', 'bad', `the evaluation gives ${formatClock(rate)}`));
        }
    }
    const shown = steps.filter((s) => s.kind !== 'pass' && s !== own);
    if (stoppedBy === undefined && shown.length) {
        const way = html('ol');
        for (const step of [...shown, own]) {
            const item = html('li');
            const link = button(step.id, () => select(step.id));
            link.className = 'link';
            item.append(link, html('span', '', formatClock(step.hz)));
            way.append(item);
        }
        parts.push(way);
    }
    box.replaceChildren(...parts);
    box.hidden = !parts.length;
}

/* ---- building the panel --------------------------------------------------------------------- */

/** Add a name/value line and return the value cell. */
function line(list: HTMLDListElement, name: string, value: string): HTMLElement {
    const cell = html('dd', '', value);
    list.append(html('dt', '', name), cell);
    return cell;
}

function pinButton(node: ClockNode): Editor {
    const pin = button('Pin', () => {
        setPinned(node.id, !isPinned(node.id));
        paint();
    });
    const sync = (): void => {
        const pinned = isPinned(node.id);
        pin.ariaPressed = String(pinned);
        pin.title = pinned
            ? 'Take this clock out of the summary'
            : 'Keep this clock in the summary';
    };
    return { element: pin, sync };
}

function buildHeader(node: ClockNode): HTMLElement {
    const header = html('h2');
    const close = button('\u00d7', () => select(null));
    close.title = 'Close (Esc)';
    header.append(html('span', '', node.label), use(pinButton(node)), close);
    return header;
}

function buildValues(node: ClockNode): HTMLDListElement {
    const list = html('dl', 'kv');
    line(list, 'Node', `${node.id} (${node.type})`);
    const inputs = inputsOf(node);
    if (node.type === 'mux') {
        line(list, 'Input', '').append(use(inputSelect(node)));
    } else if (inputs.length) {
        const link = button(inputs[0], () => {
            const source = nodeById(inputs[0])!;
            select(source.id);
            if (app.view === 'diagram') {
                showSheet(sheetOf(source), source.id);
            }
        });
        link.className = 'link';
        line(list, 'Input', '').append(link);
    }
    // the rate of a PLL is set in the row below, like the one of any clock
    const editor = node.type === 'pll' ? null : valueEditor(node, 'done');
    if (editor) {
        const name =
            node.type === 'source'
                ? 'Set (MHz)'
                : node.type === 'divider'
                  ? 'Divide by'
                  : 'Multiply by';
        line(list, name, '').append(use(editor));
    }
    if (node.type === 'pll' && app.result?.pll) {
        line(list, 'Ratio', '').append(use(pllEditor(node, 'ratio')));
        if (app.result.pll[node.id]?.spread) {
            line(list, 'Spread spectrum', '').append(use(pllEditor(node, 'spread')));
        }
    }
    if (node.type === 'gate' || node.type === 'pll') {
        line(list, 'Enabled', '').append(use(powerSwitch(node)));
    }
    const users = consumersOf(node.id).length;
    if (users) {
        line(list, 'Used by', `${users} node${users > 1 ? 's' : ''}`);
    }
    const frequency = line(list, 'Frequency', '');
    const calculation = html('dd', 'calc');
    list.append(calculation);

    let usage: HTMLElement | undefined;
    const limit = limitOf(node);
    line(list, 'Min clock', limit.min !== undefined ? formatHz(limit.min) : 'unknown');
    line(list, 'Max clock', limit.max !== undefined ? formatHz(limit.max) : 'unknown');
    if (limit.max !== undefined) {
        usage = line(list, 'Usage', '');
    }
    if (node.range && node.type !== 'source' && node.type !== 'pll') {
        line(list, 'Value range', `${node.range[0]} \u2013 ${node.range[1]}`);
    }
    const status = line(list, 'Status', '');
    status.className = 'bad';

    live = { frequency, usage, status, calculation };
    return list;
}

/** "Set rate": ask the chipset driver (or the solver) for a rate on this node, then apply it. */
function buildRateRow(node: ClockNode): Editor {
    const row = html('div', 'raterow');
    const input = html('input');
    input.type = 'number';
    input.step = 'any';
    input.min = '0';
    input.placeholder = 'New rate';
    input.title = 'Target rate in MHz';
    input.ariaLabel = `New rate of ${node.label} in MHz`;
    const message = html('div', 'ratemsg');
    /** The settings the message is about; it goes when they change. */
    let about: State | undefined;
    /** A PLL shows its rate in the field: the settings it was filled from. */
    let filled: State | undefined;
    const fill = (): void => {
        const hz = Number(app.state[node.id]);
        input.value = hz > 0 ? String(hz / 1e6) : '';
        filled = app.state;
    };

    const show = (text: string, isError = false): void => {
        message.textContent = text;
        message.className = isError ? 'ratemsg bad' : 'ratemsg';
        about = app.state;
    };

    const link = (text: string, onClick: () => void): HTMLElement => {
        const element = button(text, onClick);
        element.className = 'link';
        return element;
    };

    /** The search may change more than the library does for one clock. */
    const offerSolve = (hz: number): void => {
        if (canSolve(node.id)) {
            const box = html('div');
            box.append(
                link('Find a closer rate with Solve…', () =>
                    openSolver({ node: node.id, freq: hz }),
                ),
            );
            message.append(box);
        }
    };

    const showResult = (result: RateResult, asked: number, commit: boolean): void => {
        const error = Math.abs(result.rate - asked) / asked;
        const exact = Math.abs(result.rate - asked) <= 1;
        show('');
        const head = `${commit ? 'Set' : 'Closest'}: ${formatHz(result.rate)}`;
        const off = exact ? '' : `, ${formatError(error)} off the ${formatHz(asked)} asked for`;
        message.append(html('div', error > FAR_OFF ? 'bad' : 'head', head + off));
        const add = (text: string, className = ''): void => {
            message.append(html('div', className, text));
        };
        if (result.via) {
            add(`This rate is decided by ${result.via}.`);
        }
        const changes = changesText(result.changes ?? []);
        if (changes) {
            add(`${commit ? 'Changed' : 'Would change'}: ${changes}`);
        } else {
            add('No setting changes.');
        }
        if (result.affected?.length) {
            message.append(affectedLine(result.affected, 'head'));
        }
        for (const e of result.errors ?? []) {
            add(`Error at ${e.id}: ${e.msg}`, 'bad');
        }
        if (result.runs === false) {
            const box = html('div', 'head', 'The clock is off. ');
            if (node.type === 'gate' && app.state[node.id] === false) {
                box.append(link('Turn on', () => commitValue(node.id, true)));
            }
            message.append(box);
        }
        if (!exact) {
            offerSolve(asked);
        }
    };

    const run = async (commit: boolean): Promise<void> => {
        const mhz = +input.value;
        if (!(mhz > 0)) {
            show('Enter a rate in MHz.', true);
            return;
        }
        determine.disabled = set.disabled = true;
        const asked = Math.round(mhz * 1e6);
        const state = app.state;
        try {
            const result = await api<RateResult>('rate', 'POST', {
                chip: app.chipName,
                state,
                node: node.id,
                rate: asked,
                commit,
            });
            if (app.state !== state) {
                show('The settings changed meanwhile: try again.', true);
            } else if (!result.ok) {
                show(result.error || 'cannot reach this rate', true);
                const { suggest } = result;
                if (suggest !== undefined) {
                    message.append(
                        suggestion(suggest, () => {
                            input.value = String(suggest / 1e6);
                            void run(commit);
                        }),
                    );
                } else {
                    offerSolve(asked);
                }
            } else {
                if (commit) {
                    applyChanges(result.state!);
                    if (node.type === 'pll') {
                        fill();
                    }
                }
                showResult(result, asked, commit);
            }
        } catch (e) {
            show((e as Error).message, true);
        }
        determine.disabled = set.disabled = false;
    };

    const determine = button('Determine', () => run(false));
    determine.title = 'Show the closest rate that can be reached, and what it changes';
    const set = button('Set', () => run(true));
    set.title = 'Change the settings to reach this rate';
    input.onkeydown = (event) => {
        if (event.key === 'Enter') {
            run(true);
        }
    };

    row.append(input, html('span', 'unit', 'MHz'), determine, set, message);
    const sync = (): void => {
        if (node.type === 'pll' && filled !== app.state && document.activeElement !== input) {
            fill();
        }
        if (about !== undefined && about !== app.state) {
            message.replaceChildren();
            about = undefined;
        }
    };
    return { element: row, sync };
}

function buildPortToggle(node: ClockNode): HTMLElement {
    const label = html('label', 'chk');
    label.title = 'Users of this clock show a tag instead of a wire. Kept with "Save layout".';

    const checkbox = html('input');
    checkbox.type = 'checkbox';
    checkbox.id = 'portChk';
    checkbox.checked = isPort(node);
    checkbox.onchange = () => {
        pushUndo(structuredClone(app.positions));
        app.positions[node.id] = { ...app.positions[node.id], port: checkbox.checked };
        layoutChanged();
        build();
        paint();
    };

    label.append(checkbox, 'Show as port (no wires)');
    return label;
}

/** Editor of one register field. `write` stores a raw field value in the register. */
function buildFieldInput(
    field: FieldView,
    write: (raw: number) => void,
): HTMLInputElement | HTMLSelectElement {
    if (field.kind === 'map') {
        const choice = html('select');
        field.options!.forEach((o, i) => {
            choice.appendChild(option(i, `${o.label}  (${o.pattern})`));
        });
        choice.onchange = () => write(field.options![+choice.value].raw);
        return choice;
    }

    const mask = 2 ** (field.hi - field.lo + 1) - 1;
    const number = html('input');
    number.type = 'number';
    number.min = '0';
    number.max = String(mask);
    number.step = '1';
    if (field.range) {
        number.title = `valid ${field.range[0]} \u2013 ${field.range[1]}`;
    }
    number.onchange = () => {
        const value = Number(number.value);
        if (number.value === '' || !Number.isInteger(value) || value < 0 || value > mask) {
            setStatus(`${field.name}: must be 0\u2013${mask}`, true);
            updateDetail();
            return;
        }
        write(value);
    };
    return number;
}

function buildFieldRow(
    field: FieldView,
    registerId: string,
    widgets: RegisterWidgets,
    selected: string,
): HTMLTableRowElement {
    const row = html('tr', field.node === selected ? 'mine' : '');

    const name = html('td', 'fn', field.name + ' ');
    const range = field.hi === field.lo ? `[${field.hi}]` : `[${field.hi}:${field.lo}]`;
    name.appendChild(html('small', '', range));

    // replace the bits of this field and keep the others
    const write = (raw: number): void => {
        const mask = 2 ** (field.hi - field.lo + 1) - 1;
        const cleared = widgets.value & ~((mask * 2 ** field.lo) >>> 0);
        const value = (cleared | ((raw * 2 ** field.lo) >>> 0)) >>> 0;
        applyRegister(registerId, value);
    };
    const input = buildFieldInput(field, write);

    const valueCell = html('td', 'fv');
    valueCell.appendChild(input);
    const bits = html('td', 'fr');
    row.append(name, valueCell, bits);
    widgets.fields.push({ name: field.name, input, bits, row });
    return row;
}

function buildRegister(register: RegisterView, selected: string): HTMLElement {
    const box = html('div', 'reg');

    const head = html('div', 'rh');
    head.append(html('span', '', register.name), html('span', 'ra', register.address));

    const hex = html('input');
    hex.spellcheck = false;
    hex.title = 'Register value (hex). Enter to apply.';
    hex.onchange = () => {
        const match = /^(0x)?([0-9a-f]{1,8})$/i.exec(hex.value.trim());
        if (!match) {
            setStatus('invalid hex value', true);
            updateDetail();
            return;
        }
        applyRegister(register.id, parseInt(match[2], 16) >>> 0);
    };
    const reset = button('Reset', () => applyRegister(register.id, register.reset));
    reset.title = 'Write the reset value ' + formatHex(register.reset);
    const valueRow = html('div', 'rv');
    valueRow.append(hex, reset);

    const widgets: RegisterWidgets = { id: register.id, hex, value: register.value, fields: [] };
    const table = html('table');
    for (const field of register.fields) {
        table.appendChild(buildFieldRow(field, register.id, widgets, selected));
    }
    registers.push(widgets);

    box.append(head, valueRow, table, html('p', 'note', 'Bits not listed keep their reset value.'));
    return box;
}

function buildDetail(node: ClockNode): void {
    const panel = byId('detail');
    registers = [];
    editors = [];
    panel.replaceChildren(buildHeader(node), buildValues(node));

    // a source has its own field; the selector of a clock has the rate of its input
    if (node.type !== 'source' && !(node.type === 'mux' && node.hw && node.hw !== node.id)) {
        panel.appendChild(use(buildRateRow(node)));
    }
    if (node.type !== 'source' && app.result?.engine === 'driver') {
        const sequence = button('Register sequence\u2026', () => openSequence(node), 'seqbtn');
        sequence.title = 'Register writes that set this clock (C, U-Boot, TRACE32, devmem, \u2026)';
        panel.appendChild(sequence);
    }
    if (consumersOf(node.id).length) {
        panel.appendChild(buildPortToggle(node));
    }

    const mapped = app.result!.registers.filter((r) => r.fields.some((f) => f.node === node.id));
    if (!mapped.length) {
        return;
    }
    panel.appendChild(html('h2', '', 'Registers'));
    panel.append(...mapped.map((r) => buildRegister(r, node.id)));
}

/** Apply a raw register value: the backend turns it into node values, then we re-evaluate. */
async function applyRegister(id: string, value: number): Promise<void> {
    try {
        const result = await api<DecodeResult>('decode', 'POST', {
            chip: app.chipName,
            register: id,
            value,
        });
        applyChanges(result.changes);
        const problems = result.errors.map((e) => `${e.field}: ${e.msg}`).join('; ');
        setStatus(problems || `${id} = ${formatHex(value)}`, result.errors.length > 0);
    } catch (e) {
        setStatus('register write failed: ' + (e as Error).message, true);
        evaluate();
    }
}
