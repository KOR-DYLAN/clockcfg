/*
 * Reads the clock tree of a chipset out of its clk_sim library: nodes, connections, value ranges
 * and the current settings. A mux that also divides or gates becomes one node per setting.
 */
import type { ClockNode } from '../../shared/types';
import {
    CLK_SIM_NO_NODE,
    CLK_SIM_NODE,
    CLK_SIM_NOTSUP,
    CLK_SIM_OK,
    ClkSimSession,
} from '../../lib/clk-sim';

const KIND = { FIXED: 0, EXTERNAL: 1, PLL: 2, MUX: 3, DIV: 4, GATE: 5, OTHER: 6 } as const;

/** Adjustable range offered for an external clock input (Hz). */
const EXTERNAL_RANGE: [number, number] = [0, 2000000000];

const SELECTOR_SUFFIX = '_sel';
const DIVIDER_SUFFIX = '_div';

/** A generated node with the SFR block it is in. */
export interface GenNode extends Omit<ClockNode, 'sheet'> {
    block: number;
}

function fail(message: string): never {
    throw new Error(message);
}

/**
 * The divisor a divider starts with. Some reset values (raw 0) are refused by div_set_value, and
 * the whole state is written on every evaluation, so the default must be one that can be set.
 */
const startDivisor = (raw: number, range: [number, number] | null): number =>
    range ? Math.min(Math.max(raw, range[0]), range[1]) + 1 : raw + 1;

/** Smallest and largest raw divider field the library accepts, probing 0, 1 and 2^k - 1. */
function probeDivider(sim: ClkSimSession, id: number, current: number): [number, number] | null {
    const ok = (raw: number): boolean => sim.divSetValue(id, raw)[0] === CLK_SIM_OK;
    let min = -1;
    if (ok(0)) {
        min = 0;
    } else if (ok(1)) {
        min = 1;
    }
    let max = -1;
    for (let bits = 1; bits <= 32; bits++) {
        const raw = 2 ** bits - 1;
        if (ok(raw)) {
            max = raw;
        }
    }
    sim.divSetValue(id, current);
    return min >= 0 && max >= min ? [min, max] : null;
}

export function readTree(sim: ClkSimSession): GenNode[] {
    const [status, count] = sim.getNumNodes();
    if (status !== CLK_SIM_OK) {
        fail('get_num_nodes failed: ' + sim.statusString(status));
    }
    const nameOf = (id: number): string | undefined => {
        if (id === CLK_SIM_NO_NODE) {
            return undefined;
        }
        const [rc, info] = sim.getNodeInfo(id);
        return rc === CLK_SIM_OK && info.name ? info.name : undefined;
    };

    const nodes: GenNode[] = [];
    for (let id = 0; id < count; id++) {
        const [rc, info] = sim.getNodeInfo(id);
        if (rc !== CLK_SIM_OK || !info.name || info.isReserved) {
            continue;
        }
        const name = info.name;
        const block = info.blockId;
        const [, hz] = sim.getRate(id);
        const [parentStatus, parentId] = sim.getParent(id);
        const parent = parentStatus === CLK_SIM_OK ? nameOf(parentId) : undefined;

        switch (info.kind) {
            case KIND.FIXED:
                nodes.push({ id: name, type: 'source', label: name, freq: hz, block });
                break;

            case KIND.EXTERNAL:
                nodes.push({
                    id: name,
                    type: 'source',
                    label: name,
                    freq: hz,
                    range: EXTERNAL_RANGE,
                    unit: 'Hz',
                    block,
                });
                break;

            case KIND.PLL: {
                const [, enabled] = sim.getEnable(id);
                const enableStatus = sim.setEnable(id, enabled)[0];
                // without an enable control the PLL always runs
                const on =
                    enabled || enableStatus === CLK_SIM_NODE || enableStatus === CLK_SIM_NOTSUP;
                const [maxStatus, max] = sim.pllGetMaxRate(id);
                const node: GenNode = {
                    id: name,
                    type: 'pll',
                    label: name,
                    in: parent ?? fail(`PLL '${name}' has no reference clock`),
                    default: on ? hz : 0,
                    block,
                };
                // 0 turns the PLL off, so the lower end of the range is 0, not the minimum rate
                if (maxStatus === CLK_SIM_OK && max > 0) {
                    node.range = [0, max];
                }
                nodes.push(node);
                break;
            }

            case KIND.MUX: {
                const [, possible] = sim.getPossibleParents(id);
                const inputs = [...new Set(possible.map(nameOf).filter((n): n is string => !!n))];
                if (!inputs.length) {
                    fail(`mux '${name}' has no named input`);
                }
                const selected = parent && inputs.includes(parent) ? parent : inputs[0];
                const [divStatus, raw] = sim.divGetValue(id);
                const range = divStatus === CLK_SIM_OK ? probeDivider(sim, id, raw) : null;
                const [enableStatus, on] = sim.getEnable(id);
                const gated = enableStatus === CLK_SIM_OK;
                if (!range && !gated) {
                    nodes.push({
                        id: name,
                        type: 'mux',
                        label: name,
                        inputs,
                        default: selected,
                        block,
                    });
                    break;
                }
                // a mux that also divides or gates: one node per setting, the last one is the
                // clock itself; the others hold a setting of the same simulator node (`hw`)
                const selector = name + SELECTOR_SUFFIX;
                nodes.push({
                    id: selector,
                    type: 'mux',
                    label: name + ' sel',
                    inputs,
                    default: selected,
                    hw: name,
                    block,
                });
                let last = selector;
                if (range) {
                    const divider = gated ? name + DIVIDER_SUFFIX : name;
                    nodes.push({
                        id: divider,
                        type: 'divider',
                        label: gated ? name + ' div' : name,
                        in: selector,
                        default: startDivisor(raw, range),
                        range: [range[0] + 1, range[1] + 1],
                        ...(gated && { hw: name }),
                        block,
                    });
                    last = divider;
                }
                if (gated) {
                    nodes.push({
                        id: name,
                        type: 'gate',
                        label: name,
                        in: last,
                        default: on,
                        block,
                    });
                }
                break;
            }

            case KIND.DIV: {
                const [, raw] = sim.divGetValue(id);
                const range = probeDivider(sim, id, raw);
                nodes.push({
                    id: name,
                    type: 'divider',
                    label: name,
                    in: parent ?? fail(`divider '${name}' has no input`),
                    default: startDivisor(raw, range),
                    ...(range && { range: [range[0] + 1, range[1] + 1] as [number, number] }),
                    block,
                });
                break;
            }

            case KIND.GATE: {
                const [, on] = sim.getEnable(id);
                nodes.push({
                    id: name,
                    type: 'gate',
                    label: name,
                    in: parent ?? fail(`gate '${name}' has no input`),
                    default: on,
                    block,
                });
                break;
            }

            default:
                nodes.push(
                    parent
                        ? { id: name, type: 'out', label: name, in: parent, block }
                        : { id: name, type: 'source', label: name, freq: hz, block },
                );
        }
    }

    const ids = new Set<string>();
    for (const n of nodes) {
        if (ids.has(n.id)) {
            fail(
                `duplicate node id '${n.id}' (a name ending in '${SELECTOR_SUFFIX}' or '${DIVIDER_SUFFIX}'?)`,
            );
        }
        ids.add(n.id);
    }
    return nodes;
}
