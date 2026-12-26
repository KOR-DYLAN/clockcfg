/*
 * Two settings of one chip side by side: which settings differ, and which clocks.
 */
import type { ClockNode, EvalResult, State, Value } from './types';
import { nodeOfKey, paramKey, paramsOf } from './pll-params.js';

export interface Side {
    state: State;
    result: EvalResult;
}

export interface SettingDifference {
    /** The node the setting belongs to. */
    node: string;
    /** Set for a setting inside a PLL. */
    param?: string;
    a: Value | null;
    b: Value | null;
}

export interface ClockDifference {
    node: string;
    a: number;
    b: number;
}

export interface Comparison {
    settings: SettingDifference[];
    clocks: ClockDifference[];
}

/** The inner settings a PLL works with; without a simulator the ones that are stored. */
function innerSettings(side: Side, pll: string): Record<string, number> {
    const info = side.result.pll?.[pll];
    return info
        ? Object.fromEntries(info.fields.map((f) => [f.name, f.value]))
        : paramsOf(side.state, pll);
}

function compareSettings(nodes: ClockNode[], a: Side, b: Side): SettingDifference[] {
    const out: SettingDifference[] = [];
    for (const { id, type } of nodes) {
        const from = a.state[id] ?? null;
        const to = b.state[id] ?? null;
        if (from !== to) {
            out.push({ node: id, a: from, b: to });
        }
        // the ratio of a PLL that is off says nothing
        if (type !== 'pll' || !from || !to) {
            continue;
        }
        const own = innerSettings(a, id);
        const other = innerSettings(b, id);
        // nor does one of a PLL that could not be set: all zeros
        if ([own, other].some((s) => Object.keys(s).length && !Object.values(s).some(Boolean))) {
            continue;
        }
        for (const param of new Set([...Object.keys(own), ...Object.keys(other)])) {
            const x = own[param] ?? null;
            const y = other[param] ?? null;
            if (x !== y) {
                out.push({ node: id, param, a: x, b: y });
            }
        }
    }
    return out;
}

function compareClocks(nodes: ClockNode[], a: Side, b: Side): ClockDifference[] {
    const rates = (id: string): [number, number] => [
        a.result.freq[id] ?? 0,
        b.result.freq[id] ?? 0,
    ];
    // rates of the simulator are whole Hz; a clock that starts or stops always counts
    const differs = ([x, y]: [number, number]): boolean => Math.abs(x - y) > 1 || !x !== !y;

    /** Selectors and dividers that only lead to a clock with the same two rates. */
    const passed = new Set<string>();
    for (const node of nodes) {
        const inputs = node.type === 'mux' ? (node.inputs ?? []) : node.in ? [node.in] : [];
        const [x, y] = rates(node.id);
        for (const input of inputs) {
            const [u, v] = rates(input);
            if (u === x && v === y) {
                passed.add(input);
            }
        }
    }
    return nodes
        .filter(
            ({ id, type }) =>
                differs(rates(id)) &&
                !(
                    (type === 'mux' || type === 'divider' || type === 'multiplier') &&
                    passed.has(id)
                ),
        )
        .map(({ id }) => ({ node: id, a: rates(id)[0], b: rates(id)[1] }));
}

export function compare(nodes: ClockNode[], a: Side, b: Side): Comparison {
    return { settings: compareSettings(nodes, a, b), clocks: compareClocks(nodes, a, b) };
}

/** `into` with everything that `from` says about the given nodes (for a PLL also its ratio). */
export function takeSettings(into: State, from: State, ids: Iterable<string>): State {
    const wanted = new Set(ids);
    const keep = Object.entries(into).filter(([key]) => !wanted.has(nodeOfKey(key)));
    const taken = Object.entries(from).filter(([key]) => wanted.has(nodeOfKey(key)));
    return Object.fromEntries([...keep, ...taken]);
}

export const settingName = (d: SettingDifference): string =>
    d.param === undefined ? d.node : paramKey(d.node, d.param);
