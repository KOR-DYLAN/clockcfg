/*
 * All clocks as a table for a spreadsheet: what each one is set to and what comes out.
 */
import { clockTree, STATUS_TEXT } from './clock-tree.js';
import { paramsOf } from './pll-params.js';
import type { ClockNode, EvalResult, Limit, State } from './types';

const HEAD = [
    'Clock',
    'Level',
    'Source',
    'State',
    'Frequency (Hz)',
    'Set to (Hz)',
    'Divider',
    'Multiplier',
    'PLL settings',
    'Min (Hz)',
    'Max (Hz)',
    'Error',
];

/** The ratio of a PLL that is on, and its modulation if that is on too: "m=3 p=400". */
function pllText(id: string, state: State, result: EvalResult): string {
    const info = result.pll?.[id];
    const settings = info
        ? info.fields
              .filter((f) => f.group === 'ratio' || info.spread?.on)
              .map((f): [string, number] => [f.name, f.value])
        : Object.entries(paramsOf(state, id));
    return settings.map(([name, value]) => `${name}=${value}`).join(' ');
}

/** Rows of text with a header, in the order of the tree; a clock of several nodes is one row. */
export function clockList(
    nodes: ClockNode[],
    state: State,
    result: EvalResult,
    limitOf: (node: ClockNode) => Limit,
): string[][] {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const settingOf = (n: ClockNode): string => String(state[n.id] ?? n.default ?? '');

    const rows = clockTree(nodes, state, result.freq, result.freq_hw).map((line) => {
        const members = line.members.map((id) => byId.get(id)!);
        const settings = (type: ClockNode['type']): string =>
            members
                .filter((n) => n.type === type)
                .map(settingOf)
                .join(' / ');
        const plls = members.filter((n) => n.type === 'pll' && Number(settingOf(n)) > 0);
        const { min, max } = limitOf(byId.get(line.node)!);
        const errors = result.errors.filter((e) => line.members.includes(e.id));
        return [
            line.name,
            String(line.depth),
            line.source ?? '',
            STATUS_TEXT[line.status],
            String(line.hz),
            String(line.setHz),
            settings('divider'),
            settings('multiplier'),
            plls.map((n) => pllText(n.id, state, result)).join(' / '),
            String(min ?? ''),
            String(max ?? ''),
            [...new Set(errors.map((e) => e.msg))].join('; '),
        ];
    });
    return [HEAD, ...rows];
}
