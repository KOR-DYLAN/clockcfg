/*
 * Reads the clock tree of a chipset out of its clk_sim library: nodes, connections, value ranges
 * and the current settings. What a node is follows from the controls the library reports for it; a
 * clock with several of them becomes one node per setting.
 */
import type { ClockNode } from '../../shared/types';
import {
    CLK_SIM_CAP_DIV,
    CLK_SIM_CAP_ENABLE,
    CLK_SIM_CAP_PARENT,
    CLK_SIM_CAP_RATE,
    CLK_SIM_NO_NODE,
    CLK_SIM_OK,
    ClkSimSession,
} from '../../lib/clk-sim';

/** Adjustable range offered for an external clock input (Hz). */
const EXTERNAL_RANGE: [number, number] = [0, 2000000000];

const SOURCE_SUFFIX = '_src';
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

/**
 * Smallest and largest raw divider field the library accepts, probing 0, 1 and 2^k - 1, and from
 * the largest of these upwards for a divider that does not use its whole field.
 */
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
    for (let step = (max + 1) / 2; step >= 1; step /= 2) {
        if (ok(max + step)) {
            max += step;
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

        const has = (cap: number): boolean => (info.caps & cap) !== 0;

        if (!info.numParents) {
            // an oscillator that can be switched off is a source with a gate behind it
            const gated = has(CLK_SIM_CAP_ENABLE);
            const sourceId = gated ? name + SOURCE_SUFFIX : name;
            nodes.push({
                id: sourceId,
                type: 'source',
                label: gated ? name + ' src' : name,
                freq: hz,
                ...(has(CLK_SIM_CAP_RATE) && { range: EXTERNAL_RANGE, unit: 'Hz' }),
                ...(gated && { hw: name }),
                block,
            });
            if (gated) {
                const [, on] = sim.getEnable(id);
                nodes.push({
                    id: name,
                    type: 'gate',
                    label: name,
                    in: sourceId,
                    default: on,
                    block,
                });
            }
            continue;
        }

        if (has(CLK_SIM_CAP_RATE)) {
            // without an enable control it always runs
            const on = !has(CLK_SIM_CAP_ENABLE) || sim.getEnable(id)[1];
            const [rangeStatus, limits] = sim.getRateRange(id);
            nodes.push({
                id: name,
                type: 'pll',
                label: name,
                in: parent ?? fail(`PLL '${name}' has no reference clock`),
                default: on ? hz : 0,
                block,
                // 0 turns the PLL off, so the lower end of the range is 0, not the minimum rate
                ...(rangeStatus === CLK_SIM_OK && limits.max > 0 && { range: [0, limits.max] }),
            });
            continue;
        }

        // the clock passes its selector, divider and gate; the last one is the clock itself, the
        // others hold a setting of the same simulator node (`hw`)
        const settings: { suffix: string; title: string; node: Partial<GenNode> }[] = [];
        if (has(CLK_SIM_CAP_PARENT)) {
            const [, possible] = sim.getPossibleParents(id);
            const inputs = [...new Set(possible.map(nameOf).filter((n): n is string => !!n))];
            if (!inputs.length) {
                fail(`mux '${name}' has no named input`);
            }
            const selected = parent && inputs.includes(parent) ? parent : inputs[0];
            settings.push({
                suffix: SELECTOR_SUFFIX,
                title: ' sel',
                node: { type: 'mux', inputs, default: selected },
            });
        }
        if (has(CLK_SIM_CAP_DIV)) {
            const [, raw] = sim.divGetValue(id);
            const range = probeDivider(sim, id, raw);
            // a mux whose divider cannot be set has none
            if (range || !has(CLK_SIM_CAP_PARENT)) {
                settings.push({
                    suffix: DIVIDER_SUFFIX,
                    title: ' div',
                    node: {
                        type: 'divider',
                        default: startDivisor(raw, range),
                        ...(range && { range: [range[0] + 1, range[1] + 1] }),
                    },
                });
            }
        }
        if (has(CLK_SIM_CAP_ENABLE)) {
            const [, on] = sim.getEnable(id);
            settings.push({ suffix: '', title: '', node: { type: 'gate', default: on } });
        }
        if (!settings.length) {
            settings.push({ suffix: '', title: '', node: { type: 'out' } });
        }

        let input = parent;
        settings.forEach(({ suffix, title, node }, i) => {
            const last = i === settings.length - 1;
            const nodeId = last ? name : name + suffix;
            nodes.push({
                id: nodeId,
                type: node.type!,
                label: last ? name : name + title,
                ...(node.type !== 'mux' && { in: input ?? fail(`'${name}' has no input`) }),
                ...node,
                ...(!last && { hw: name }),
                block,
            });
            input = nodeId;
        });
    }

    const ids = new Set<string>();
    for (const n of nodes) {
        if (ids.has(n.id)) {
            fail(
                `duplicate node id '${n.id}' (a name ending in ` +
                    `'${SOURCE_SUFFIX}', '${SELECTOR_SUFFIX}' or '${DIVIDER_SUFFIX}'?)`,
            );
        }
        ids.add(n.id);
    }
    return nodes;
}
