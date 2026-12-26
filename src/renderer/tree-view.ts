/*
 * The clock tree as a table that can be edited: one row per clock below the clock it runs from.
 * It takes the place of the diagram; the panel at the side stays. The source of a clock is
 * changed by dragging its row onto another clock or with the list in its row.
 */
import {
    clockTree,
    hasChildren,
    STATUS_TEXT,
    treeText,
    treeView,
    type TreeLine,
    type TreeStatus,
} from '../shared/clock-tree.js';
import { clockList } from '../shared/clock-list.js';
import { fileNamePart, toCsv } from '../shared/csv.js';
import type { ClockNode } from '../shared/types';
import { commitValue } from './controller.js';
import { select } from './detail.js';
import { showSheet } from './diagram.js';
import { button, byId, html, saveFile, setStatus } from './dom.js';
import { formatClock, formatHz } from './format.js';
import { app, bypassNote, chip, limitOf, nodeById, sheetOf } from './store.js';
import { initRowDrag } from './tree-drag.js';
import {
    inputSelect,
    pllEditor,
    powerSwitch,
    spreadNote,
    valueEditor,
    type Editor,
} from './widgets.js';

const STATUS_TITLE: Record<TreeStatus, string> = {
    on: 'Running',
    off: 'Switched off, or a source without a frequency',
    'no-input': 'Enabled, but the clock it runs from is not running',
    'pll-off': 'The PLL is off; the simulator still reports this rate',
};

const COLUMNS: [text: string, className: string, title: string][] = [
    ['Clock', '', 'Drag a clock with a source list onto another clock to change its source'],
    ['State', '', ''],
    ['Frequency', 'num', 'Output frequency; in brackets what a clock that is off is set to'],
    ['Source', '', 'The clock it runs from now'],
    ['Setting', '', 'Divider, multiplier, or the frequency and ratio of a PLL'],
];

interface Row {
    element: HTMLTableRowElement;
    name: string;
    /** Nodes of this clock. */
    members: ClockNode[];
    /** Its input selector, if it has one. */
    mux?: ClockNode;
    show(line: TreeLine, parent: boolean): void;
}

let rows = new Map<string, Row>();
let lines: TreeLine[] = [];
let index = new Map<string, number>();
/** Indexes of the lines shown. */
let shown: number[] = [];
let builtFor: unknown = null;
let filterText = '';
let collapsedAll = new Set<string>();
/** A filter starts with everything open and leaves the unfiltered tree as it was. */
let collapsedFiltered = new Set<string>();
/** The one row that Tab reaches. */
let current = '';

const filtering = (): boolean => filterText.trim() !== '';
const collapsed = (): Set<string> => (filtering() ? collapsedFiltered : collapsedAll);

/* ---- rows ----------------------------------------------------------------------------------- */

function setText(element: HTMLElement, text: string): void {
    if (element.textContent !== text) {
        element.textContent = text;
    }
}

function buildRow(line: TreeLine): Row {
    const members = line.members.map((id) => nodeById(id)!);
    const mux = members.find((n) => n.type === 'mux');
    const editors: Editor[] = [];
    const use = (editor: Editor): HTMLElement => {
        editors.push(editor);
        return editor.element;
    };

    const element = html('tr');
    element.tabIndex = -1;
    element.dataset.clock = line.name;

    const name = html('td', 'nm');
    const twisty = html('span', 'twisty');
    twisty.ariaHidden = 'true';
    name.append(twisty, html('span', 'cn', line.name));
    if (mux) {
        name.classList.add('grab');
        name.title = 'Drag onto another clock to run from it';
    }

    const rate = html('td', 'num');
    const rateText = html('span');
    const rateSet = html('span', 'set');
    rate.append(rateText, rateSet);

    const source = html('td', 'src');
    const sourceText = html('span');
    source.append(mux ? use(inputSelect(mux)) : sourceText);

    const setting = html('td', 'setting');
    const box = html('div');
    for (const n of members) {
        const editor = valueEditor(n, 'done');
        if (!editor) {
            continue;
        }
        const label = html('label');
        if (n.type === 'divider' || n.type === 'multiplier') {
            label.append(
                html('span', 'op', n.type === 'divider' ? '\u00f7' : '\u00d7'),
                use(editor),
            );
        } else {
            label.append(use(editor), html('span', 'unit', 'MHz'));
        }
        box.append(label);
        if (n.type === 'pll') {
            box.append(use(pllEditor(n, 'ratio')), use(spreadNote(n)));
        }
    }
    setting.append(box);

    const state = html('td', 'state');
    const switched = members.find((n) => n.type === 'gate' || n.type === 'pll');
    const mark = html('span', 'tstate');
    if (switched) {
        state.append(use(powerSwitch(switched)));
    }
    state.append(mark);
    element.append(name, state, rate, source, setting);

    const show = (now: TreeLine, parent: boolean): void => {
        element.ariaLevel = String(now.depth + 1);
        name.style.setProperty('--depth', String(now.depth));
        twisty.classList.toggle('leaf', !parent);
        setText(rateText, formatClock(now.hz));
        const isSet = !now.hz && now.setHz ? `(${formatHz(now.setHz)})` : '';
        setText(rateSet, isSet || bypassNote(switched));
        setText(sourceText, now.source ?? '');
        mark.className = 'tstate ' + now.status;
        setText(mark, STATUS_TEXT[now.status]);
        mark.title = STATUS_TITLE[now.status];
        element.classList.toggle('off', !now.hz);
        editors.forEach((e) => e.sync());
    };
    return { element, name: line.name, members, mux, show };
}

const rowOf = (element: HTMLElement): Row => rows.get(element.dataset.clock!)!;
const elementAt = (i: number): HTMLTableRowElement => rows.get(lines[i].name)!.element;

/* ---- showing -------------------------------------------------------------------------------- */

/** Bring the table in line with the settings and the last evaluation. */
export function updateTree(): void {
    if (app.view !== 'tree' || !app.chip) {
        return;
    }
    const body = byId('treeRows');
    if (builtFor !== app.chip) {
        builtFor = app.chip;
        rows = new Map();
        lines = [];
        filterText = byId<HTMLInputElement>('treeFilter').value = '';
        collapsedAll = new Set();
        collapsedFiltered = new Set();
        current = '';
        body.replaceChildren();
    }

    const before = lines.map((l) => l.name).join();
    lines = clockTree(chip().nodes, app.state, app.result?.freq ?? {}, app.result?.freq_hw);
    index = new Map(lines.map((l, i) => [l.name, i]));
    lines.forEach((line, i) => {
        let row = rows.get(line.name);
        if (!row) {
            row = buildRow(line);
            rows.set(line.name, row);
        }
        row.show(line, hasChildren(lines, i));
    });
    if (lines.map((l) => l.name).join() !== before) {
        // moving an element takes the focus away from it
        const focused = document.activeElement;
        body.append(...lines.map((_, i) => elementAt(i)));
        if (focused instanceof HTMLElement && body.contains(focused)) {
            focused.focus({ preventScroll: true });
        }
    }

    const failed = new Set(app.result?.errors.map((e) => e.id));
    for (const row of rows.values()) {
        row.element.classList.toggle(
            'err',
            row.members.some((n) => failed.has(n.id)),
        );
        row.element.classList.toggle(
            'sel',
            row.members.some((n) => n.id === app.selected),
        );
    }
    filterRows();
}

/** Apply the filter and the collapsed clocks. */
function filterRows(): void {
    const view = treeView(lines, filterText, collapsed());
    shown = view.rows;
    const visible = new Set(shown);
    lines.forEach((line, i) => {
        const { element } = rows.get(line.name)!;
        const matches = view.matches.has(line.name);
        element.hidden = !visible.has(i);
        element.classList.toggle('match', filtering() && matches);
        element.classList.toggle('context', filtering() && !matches);
        element.ariaExpanded = hasChildren(lines, i) ? String(!collapsed().has(line.name)) : null;
    });
    byId('treeNone').hidden = shown.length > 0;
    byId('treeCount').textContent = filtering()
        ? `${view.matches.size} of ${lines.length} clocks match`
        : `${lines.length} clocks`;
    setCurrent(shown.find((i) => lines[i].name === current) ?? shown[0]);
}

function setCurrent(i: number | undefined, focus = false): void {
    const old = rows.get(current);
    if (old) {
        old.element.tabIndex = -1;
    }
    if (i === undefined) {
        return;
    }
    current = lines[i].name;
    elementAt(i).tabIndex = 0;
    if (focus) {
        elementAt(i).focus();
    }
}

/** Switch the main area between the diagram and the tree. */
export function setView(view: typeof app.view): void {
    if (app.view === view) {
        return;
    }
    app.view = view;
    const tree = view === 'tree';
    byId('treePane').hidden = !tree;
    byId('canvasWrap').inert = tree;
    byId('treeBtn').ariaPressed = String(tree);
    byId('diagramBtn').ariaPressed = String(!tree);
    document.body.classList.toggle('tree-view', tree);
    if (tree) {
        updateTree();
        // what is selected in the diagram
        const row = [...rows.values()].find((r) => r.members.some((n) => n.id === app.selected));
        const i = row && index.get(row.name);
        if (i !== undefined && shown.includes(i)) {
            setCurrent(i, true);
            elementAt(i).scrollIntoView({ block: 'center' });
        } else {
            byId('treeFilter').focus();
        }
    }
}

/* ---- actions -------------------------------------------------------------------------------- */

function setOpen(i: number, open: boolean): void {
    if (open) {
        collapsed().delete(lines[i].name);
    } else {
        collapsed().add(lines[i].name);
    }
    filterRows();
}

function choose(i: number): void {
    current = lines[i].name;
    select(lines[i].node);
}

function showInDiagram(i: number): void {
    const node = nodeById(lines[i].node)!;
    select(node.id);
    showSheet(sheetOf(node), node.id);
}

/** The input of `row` that is an output of `onto`; undefined if it cannot run from there. */
function inputFrom(row: Row, onto: Row): string | undefined {
    if (!row.mux || row === onto) {
        return undefined;
    }
    // not from a clock that runs from it
    const from = index.get(row.name)!;
    const to = index.get(onto.name)!;
    if (to > from) {
        const end = lines.findIndex((l, i) => i > from && l.depth <= lines[from].depth);
        if (end < 0 || to < end) {
            return undefined;
        }
    }
    const outputs = new Set(onto.members.map((n) => n.id));
    return row.mux.inputs!.find((id) => outputs.has(id));
}

function setSource(row: Row, onto: Row): void {
    const input = inputFrom(row, onto)!;
    if (app.state[row.mux!.id] === input) {
        return;
    }
    // so that the clock can be seen at its new place
    collapsed().delete(onto.name);
    current = row.name;
    select(lines[index.get(row.name)!].node);
    commitValue(row.mux!.id, input);
    updateTree();
    elementAt(index.get(row.name)!).scrollIntoView({ block: 'nearest' });
    setStatus(`${row.name} runs from ${input}`);
}

/** Arrow keys as in any tree: right opens or enters, left closes or goes to the parent. */
function onKey(event: KeyboardEvent): void {
    const focused = document.activeElement;
    // keys in an editor of a row belong to the editor
    if (!(focused instanceof HTMLTableRowElement) || event.ctrlKey || event.altKey) {
        return;
    }
    const i = index.get(focused.dataset.clock ?? '');
    if (i === undefined) {
        return;
    }
    const at = shown.indexOf(i);
    const isOpen = hasChildren(lines, i) && !collapsed().has(lines[i].name);
    switch (event.key) {
        case 'ArrowDown':
            setCurrent(shown[Math.min(at + 1, shown.length - 1)], true);
            break;
        case 'ArrowUp':
            setCurrent(shown[Math.max(at - 1, 0)], true);
            break;
        case 'Home':
            setCurrent(shown[0], true);
            break;
        case 'End':
            setCurrent(shown[shown.length - 1], true);
            break;
        case 'ArrowRight':
            if (isOpen) {
                const next = shown[at + 1];
                setCurrent(lines[next]?.depth > lines[i].depth ? next : i, true);
            } else if (hasChildren(lines, i)) {
                setOpen(i, true);
            }
            break;
        case 'ArrowLeft':
            if (isOpen) {
                setOpen(i, false);
            } else {
                const above = shown.slice(0, at).reverse();
                setCurrent(above.find((k) => lines[k].depth < lines[i].depth) ?? i, true);
            }
            break;
        case 'Enter':
            showInDiagram(i);
            break;
        case ' ':
            choose(i);
            break;
        default:
            return;
    }
    event.preventDefault();
}

function onClick(event: MouseEvent): void {
    const target = event.target instanceof Element ? event.target : null;
    const element = target?.closest<HTMLTableRowElement>('tbody tr');
    const i = element ? index.get(element.dataset.clock!) : undefined;
    if (!target || i === undefined) {
        return;
    }
    if (target.closest('.twisty') && hasChildren(lines, i)) {
        setOpen(i, collapsed().has(lines[i].name));
        setCurrent(i, true);
        return;
    }
    choose(i);
    if (!target.closest('input, select, button, label')) {
        setCurrent(i, true);
    }
}

function setAll(open: boolean): void {
    const names = open ? [] : lines.filter((_, i) => hasChildren(lines, i)).map((l) => l.name);
    if (filtering()) {
        collapsedFiltered = new Set(names);
    } else {
        collapsedAll = new Set(names);
    }
    filterRows();
}

function copyText(copy: HTMLButtonElement): void {
    navigator.clipboard
        .writeText(treeText(shown.map((i) => lines[i])))
        .then(() => {
            copy.textContent = 'Copied';
            setTimeout(() => (copy.textContent = 'Copy text'), 1500);
        })
        .catch((e: Error) => setStatus('copy failed: ' + e.message, true));
}

function saveCsv(): void {
    if (!app.result) {
        return;
    }
    const rows = clockList(chip().nodes, app.state, app.result, limitOf);
    const name = [app.chipName, app.project ?? '', 'clocks'].map(fileNamePart).filter(Boolean);
    saveFile(`${name.join('_')}.csv`, toCsv(rows));
}

export function initTree(): void {
    byId('treeBtn').onclick = () => setView('tree');
    byId('diagramBtn').onclick = () => setView('diagram');

    const head = html('tr');
    for (const [text, className, title] of COLUMNS) {
        const cell = html('th', className, text);
        cell.title = title;
        head.append(cell);
    }
    byId('treeHead').append(head);

    const filter = byId<HTMLInputElement>('treeFilter');
    filter.oninput = () => {
        filterText = filter.value;
        collapsedFiltered = new Set();
        filterRows();
    };
    filter.onkeydown = (event) => {
        if (event.key === 'ArrowDown' && shown.length) {
            event.preventDefault();
            setCurrent(shown[0], true);
        }
    };
    const copy = button('Copy text', () => copyText(copy));
    copy.title = 'Copy the rows shown as text';
    const save = button('Save CSV', saveCsv);
    save.title = 'All clocks as a file for a spreadsheet, also the ones not shown';
    byId('treeTools').append(
        button('Expand all', () => setAll(true)),
        button('Collapse all', () => setAll(false)),
        copy,
        save,
    );

    const list = byId('treeList');
    list.addEventListener('click', onClick);
    list.addEventListener('keydown', onKey);
    list.addEventListener('dblclick', (event) => {
        const target = event.target instanceof Element ? event.target : null;
        const element = target?.closest<HTMLElement>('tbody tr');
        if (element && !target!.closest('.twisty, input, select, button')) {
            showInDiagram(index.get(element.dataset.clock!)!);
        }
    });
    initRowDrag(list, {
        canDrag: (row, target) => !!target.closest('td.grab') && !target.closest('.twisty'),
        label: (row) => rowOf(row).name,
        canDrop: (row, onto) => inputFrom(rowOf(row), rowOf(onto)) !== undefined,
        drop: (row, onto) => setSource(rowOf(row), rowOf(onto)),
    });

    // Ctrl + F: find a clock, from anywhere
    addEventListener('keydown', (event) => {
        if (event.ctrlKey && event.key === 'f' && app.view === 'tree' && byId('modal').hidden) {
            event.preventDefault();
            setView('tree');
            filter.focus();
            filter.select();
        } else if (event.key === 'Escape' && event.target === filter) {
            filter.value = '';
            filter.dispatchEvent(new Event('input'));
        }
    });
}
