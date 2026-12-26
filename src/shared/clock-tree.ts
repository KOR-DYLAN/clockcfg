/*
 * The clock tree as it is set up now, one line per clock, in the spirit of the clock summary of
 * the chipset simulator: each clock sits below the clock it currently runs from (a mux below its
 * selected input). The nodes that hold the settings of one driver clock (`hw`: selector, divider,
 * gate) make one line.
 */
import type { ClockNode, State, Value } from './types';

/**
 * on: running. off: switched off itself (gate, PLL, unused source). no-input: its own switches are
 * on, but the clock it runs from is not running. pll-off: a PLL that is switched off while the
 * simulator still reports a rate at its output.
 */
export type TreeStatus = 'on' | 'off' | 'no-input' | 'pll-off';

export const STATUS_TEXT: Record<TreeStatus, string> = {
    on: 'on',
    off: 'off',
    'no-input': 'no input',
    'pll-off': 'PLL off',
};

export interface TreeLine {
    depth: number;
    /** Name of the clock: the driver clock, else the node id. */
    name: string;
    /** Node whose output is the clock, to show it in the diagram. */
    node: string;
    /** Rate at the output, as in the diagram: 0 behind a gate that is off. */
    hz: number;
    /** Rate the clock is set to, whether it is gated off or not. */
    setHz: number;
    status: TreeStatus;
    /** The clock it runs from now. */
    source?: string;
    /** Nodes of the clock, in the order it passes through them. */
    members: string[];
    /** Settings, e.g. "sel: pll0", "div: 2", "enabled". */
    details: string[];
}

interface Unit {
    name: string;
    members: ClockNode[];
    head: ClockNode;
    tail: ClockNode;
}

const settingOf = (node: ClockNode, state: State): Value | undefined =>
    state[node.id] ?? node.default;

/** The input a node runs from now; undefined for a source. */
function currentInput(node: ClockNode, state: State): string | undefined {
    if (node.type === 'mux') {
        const selected = settingOf(node, state);
        return typeof selected === 'string' && node.inputs!.includes(selected)
            ? selected
            : undefined;
    }
    return node.in;
}

function detailsOf(node: ClockNode, state: State): string[] {
    const value = settingOf(node, state);
    switch (node.type) {
        case 'mux':
            return [`sel: ${value}`];
        case 'divider':
            return [`div: ${value}`];
        case 'multiplier':
            return [`mul: ${value}`];
        case 'gate':
            return [value ? 'enabled' : 'disabled'];
        case 'pll':
            return typeof value === 'number' && value === 0 ? ['disabled'] : [];
        default:
            return [];
    }
}

function statusOf(unit: Unit, state: State, hz: number, hasInput: boolean): TreeStatus {
    const isOff = (n: ClockNode): boolean =>
        (n.type === 'gate' && !settingOf(n, state)) ||
        (n.type === 'pll' && settingOf(n, state) === 0);
    const switchedOff = unit.members.some(isOff);
    if (hz > 0) {
        return switchedOff ? 'pll-off' : 'on';
    }
    return switchedOff || !hasInput ? 'off' : 'no-input';
}

function unitsOf(nodes: ClockNode[]): Map<string, Unit> {
    const byName = new Map<string, ClockNode[]>();
    for (const n of nodes) {
        const name = n.hw ?? n.id;
        byName.set(name, [...(byName.get(name) ?? []), n]);
    }
    const units = new Map<string, Unit>();
    for (const [name, members] of byName) {
        const ids = new Set(members.map((n) => n.id));
        const usedInside = new Set(members.flatMap((n) => (n.in && ids.has(n.in) ? [n.in] : [])));
        const head = members.find((n) => !(n.in && ids.has(n.in))) ?? members[0];
        const tail = members.find((n) => !usedInside.has(n.id)) ?? members[members.length - 1];
        // settings in the order the clock passes through them
        const ordered: ClockNode[] = [];
        for (let n: ClockNode | undefined = tail; n && !ordered.includes(n);) {
            ordered.unshift(n);
            n = n === head ? undefined : members.find((m) => m.id === n!.in);
        }
        units.set(name, { name, members: ordered, head, tail });
    }
    return units;
}

/**
 * Lines of the tree, depth first, clocks in the order of the chip description; sources that
 * neither run nor feed anything come last. `freq` are the rates of the diagram, `freqHw` those
 * without regard to gates.
 */
export function clockTree(
    nodes: ClockNode[],
    state: State,
    freq: Record<string, number>,
    freqHw?: Record<string, number>,
): TreeLine[] {
    const units = unitsOf(nodes);
    const unitOfNode = new Map<string, string>();
    for (const unit of units.values()) {
        for (const n of unit.members) {
            unitOfNode.set(n.id, unit.name);
        }
    }

    const children = new Map<string, Unit[]>();
    const roots: Unit[] = [];
    for (const unit of units.values()) {
        const input = currentInput(unit.head, state);
        const parent = input === undefined ? undefined : unitOfNode.get(input);
        if (parent === undefined || parent === unit.name) {
            roots.push(unit);
        } else {
            children.set(parent, [...(children.get(parent) ?? []), unit]);
        }
    }

    const lines: TreeLine[] = [];
    const seen = new Set<string>();
    const visit = (unit: Unit, depth: number): void => {
        if (seen.has(unit.name)) {
            return;
        }
        seen.add(unit.name);
        const tail = unit.tail.id;
        const hz = freq[tail] ?? 0;
        const source = currentInput(unit.head, state);
        lines.push({
            depth,
            name: unit.name,
            node: tail,
            hz,
            setHz: freqHw?.[tail] ?? hz,
            status: statusOf(unit, state, hz, source !== undefined),
            source,
            members: unit.members.map((n) => n.id),
            details: unit.members.flatMap((n) => detailsOf(n, state)),
        });
        for (const child of children.get(unit.name) ?? []) {
            visit(child, depth + 1);
        }
    };
    const idle = (unit: Unit): boolean => !freq[unit.tail.id] && !children.has(unit.name);
    roots.filter((unit) => !idle(unit)).forEach((unit) => visit(unit, 0));
    roots
        .filter(idle)
        .sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }))
        .forEach((unit) => visit(unit, 0));
    // clocks in a loop of muxes have no root
    for (const unit of units.values()) {
        visit(unit, 0);
    }
    return lines;
}

export interface TreeView {
    /** Indexes of the lines to show, in order. */
    rows: number[];
    /** Names that match the filter; the other rows are the clocks they run from. */
    matches: Set<string>;
}

/** The lines left by a name filter and by collapsed clocks. */
export function treeView(
    lines: TreeLine[],
    filter: string,
    collapsed: ReadonlySet<string>,
): TreeView {
    const wanted = filter.trim().toLowerCase();
    const matches = new Set<string>();
    const kept = new Set<number>();
    const path: number[] = [];
    lines.forEach((line, i) => {
        path.length = line.depth;
        path.push(i);
        if (line.name.toLowerCase().includes(wanted)) {
            matches.add(line.name);
            path.forEach((k) => kept.add(k));
        }
    });

    const rows: number[] = [];
    let hiddenBelow = Infinity;
    lines.forEach((line, i) => {
        if (line.depth > hiddenBelow) {
            return;
        }
        hiddenBelow = Infinity;
        if (kept.has(i)) {
            rows.push(i);
            if (collapsed.has(line.name)) {
                hiddenBelow = line.depth;
            }
        }
    });
    return { rows, matches };
}

export function hasChildren(lines: TreeLine[], i: number): boolean {
    return (lines[i + 1]?.depth ?? 0) > lines[i].depth;
}

const NAME_WIDTH = 56;

/** One line of the text form, e.g. "    pll0        rate:  3,200,000,000 [Hz], div: 2". */
export function treeLineText(line: TreeLine): string {
    const name = ' '.repeat(4 * line.depth) + line.name;
    const rate = Math.round(line.hz).toLocaleString('en-US').padStart(15);
    const notes = [...line.details];
    if (line.status === 'no-input') {
        notes.push('no input clock');
    }
    if (!line.hz && line.setHz) {
        notes.push(`set to ${Math.round(line.setHz).toLocaleString('en-US')} [Hz]`);
    }
    return `${name.padEnd(NAME_WIDTH)} rate: ${rate} [Hz]${notes.map((n) => ', ' + n).join('')}`;
}

export function treeText(lines: TreeLine[]): string {
    return lines.map(treeLineText).join('\n') + '\n';
}
