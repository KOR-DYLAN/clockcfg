/*
 * The clock tree as it is set up now, one line per clock, in the spirit of the clock summary of
 * the chipset simulator: each clock sits below the clock it currently runs from (a mux below its
 * selected input). The nodes that hold the settings of one driver clock (`hw`: selector, divider,
 * gate) make one line.
 */
import type { ClockNode, State, Value } from './types';

export interface TreeLine {
    depth: number;
    /** Name of the clock: the driver clock, else the node id. */
    name: string;
    /** Node whose output is the clock, to show it in the diagram. */
    node: string;
    hz: number;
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

/** Lines of the tree, depth first, clocks in the order of the chip description. */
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
        const hz = freqHw !== undefined ? (freqHw[tail] ?? freq[tail] ?? 0) : (freq[tail] ?? 0);
        lines.push({
            depth,
            name: unit.name,
            node: tail,
            hz,
            details: unit.members.flatMap((n) => detailsOf(n, state)),
        });
        for (const child of children.get(unit.name) ?? []) {
            visit(child, depth + 1);
        }
    };
    roots.forEach((unit) => visit(unit, 0));
    // clocks in a loop of muxes have no root
    for (const unit of units.values()) {
        visit(unit, 0);
    }
    return lines;
}

const NAME_WIDTH = 56;

/** One line of the text form, e.g. "    pll0        rate:  3,200,000,000 [Hz], div: 2". */
export function treeLineText(line: TreeLine): string {
    const name = ' '.repeat(4 * line.depth) + line.name;
    const rate = Math.round(line.hz).toLocaleString('en-US').padStart(15);
    const details = line.details.length ? ', ' + line.details.join(', ') : '';
    return `${name.padEnd(NAME_WIDTH)} rate: ${rate} [Hz]${details}`;
}

export function treeText(lines: TreeLine[]): string {
    return lines.map(treeLineText).join('\n') + '\n';
}
