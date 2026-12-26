/*
 * Reads settings and rates back from the simulator.
 */
import type { Chip, ClockNode, State } from '../shared/types';
import { pllSettings } from '../shared/pll-params';
import { CLK_SIM_OK } from './clk-sim';
import { type DriverIssue, wantedRate } from './driver-apply';
import { type DriverSession, hwOf, PROBE_RATE } from './driver-session';

/** Replaces the input in `out` by the one the simulator uses. */
function readMux(session: DriverSession, n: ClockNode, out: State): void {
    const [status, parent] = session.getSource(hwOf(n), out[n.id] as string);
    if (status === CLK_SIM_OK && parent && n.inputs!.includes(parent)) {
        out[n.id] = parent;
    }
}

function readDivider(session: DriverSession, n: ClockNode, out: State): void {
    const [status, div] = session.getDiv(hwOf(n));
    if (status === CLK_SIM_OK) {
        out[n.id] = div;
    }
}

/**
 * The settings that the registers hold. Clocks that are not set through registers keep the ones
 * of `known`. Changes registers.
 */
export function readSettings(chip: Chip, session: DriverSession, known: State): State {
    const out: State = { ...known };
    for (const n of chip.nodes) {
        const hw = hwOf(n);
        if (n.type === 'divider') {
            readDivider(session, n, out);
        } else if (n.type === 'gate') {
            const [status, on] = session.getEnable(hw);
            if (status === CLK_SIM_OK) {
                out[n.id] = on;
            }
        } else if (n.type === 'pll') {
            const [status, on] = session.getEnable(hw);
            const [rateStatus, hz] = session.getRate(hw);
            // some PLLs have no enable control
            const off = status === CLK_SIM_OK && !on;
            if (off) {
                out[n.id] = 0;
            } else if (rateStatus === CLK_SIM_OK && hz > 0) {
                const fields = session.getPll(hw)?.fields ?? [];
                const params = Object.fromEntries(fields.map((f) => [f.name, f.value]));
                Object.assign(out, pllSettings(n.id, hz, params));
            }
        }
    }

    // The input of some muxes only shows in the rate (see getSource). Let every PLL run, at
    // another rate than behind its divider.
    const plls = new Set(chip.nodes.filter((n) => n.type === 'pll').map((n) => n.id));
    for (const n of chip.nodes) {
        if (n.type === 'pll') {
            session.setRate(hwOf(n), PROBE_RATE);
            session.setEnable(hwOf(n), true);
        } else if (n.type === 'divider' && plls.has(n.in!)) {
            session.setDiv(hwOf(n), 2);
        }
    }
    for (const n of chip.nodes) {
        if (n.type === 'mux') {
            readMux(session, n, out);
        }
    }
    return out;
}

/**
 * The settings after applyState. Nodes the simulator cannot report keep the value in `effective`.
 */
export function readBack(chip: Chip, session: DriverSession, effective: State): State {
    const out: State = { ...effective };
    for (const n of chip.nodes) {
        const hw = hwOf(n);
        if (n.type === 'mux') {
            readMux(session, n, out);
        } else if (n.type === 'divider') {
            readDivider(session, n, out);
        } else if (n.type === 'gate') {
            const [status, on] = session.getEnable(hw);
            if (status === CLK_SIM_OK) {
                const want = typeof effective[n.id] === 'boolean' ? effective[n.id] : !!n.default;
                const parent = n.in ? chip.nodes.find((x) => x.id === n.in) : undefined;
                const muxOnly = want && !on && parent?.type === 'mux' && hwOf(parent) === n.id;
                out[n.id] = muxOnly ? want : on;
            }
        } else if (n.type === 'pll') {
            const [status, on] = session.getEnable(hw);
            const [rateStatus, hz] = session.getRate(hw);
            const want = wantedRate(n, effective);
            const summaryStandIn =
                want > 0 &&
                n.summary_rate !== undefined &&
                Math.abs(want - n.summary_rate) < 2 &&
                (!on || hz === 0);
            if (summaryStandIn) {
                out[n.id] = want;
            } else if (status === CLK_SIM_OK && rateStatus === CLK_SIM_OK) {
                out[n.id] = on ? hz : 0;
            }
        } else if (n.type === 'source' && n.range) {
            const [status, hz] = session.getRate(hw);
            if (status === CLK_SIM_OK) {
                out[n.id] = hz;
            }
        }
    }
    return out;
}

/**
 * Rates of all nodes. The selector of a simulator clock passes the rate of its selected input;
 * its divider has the rate of the clock, which the library reports whether it is enabled or not.
 */
export function readRates(
    chip: Chip,
    session: DriverSession,
    state: State,
    errors: DriverIssue[],
    maskGated = true,
): Map<string, number> {
    const freq = new Map<string, number>();
    const selectors: ClockNode[] = [];
    for (const n of chip.nodes) {
        if (n.type === 'mux' && hwOf(n) !== n.id) {
            selectors.push(n);
            continue;
        }
        const [status, hz] = session.getRate(hwOf(n));
        if (status !== CLK_SIM_OK) {
            const msg = 'no clock: ' + session.describe(status);
            errors.push({ id: n.id, msg, follows: n.id });
        }
        let rate = status === CLK_SIM_OK ? hz : 0;
        const pllWant = n.type === 'pll' ? wantedRate(n, state) : 0;
        if (n.type === 'pll' && rate === 0 && pllWant > 0 && n.summary_rate) {
            rate = n.summary_rate;
        } else if (!maskGated && n.type === 'pll' && rate === 0 && n.summary_rate) {
            rate = n.summary_rate;
        }
        freq.set(n.id, rate);
    }
    for (const n of selectors) {
        freq.set(n.id, freq.get(state[n.id] as string) ?? 0);
    }
    if (maskGated) {
        for (const id of gatedOff(chip, state)) {
            freq.set(id, 0);
        }
    }
    return freq;
}

/**
 * Nodes behind a gate that is off. The library reports the rate of a clock whether it is enabled
 * or not; the diagram shows 0 Hz, as the built-in model does.
 */
function gatedOff(chip: Chip, state: State): string[] {
    const byId = new Map(chip.nodes.map((n) => [n.id, n]));
    const off = new Map<string, boolean>();
    const visit = (id: string): boolean => {
        const known = off.get(id);
        if (known !== undefined) {
            return known;
        }
        off.set(id, false); // a loop of muxes ends here
        const n = byId.get(id);
        let result = false;
        if (n?.type === 'gate' && state[n.id] === false) {
            result = true;
        } else if (n) {
            const input = n.type === 'mux' ? (state[n.id] as string) : n.in;
            result = input !== undefined && visit(input);
        }
        off.set(id, result);
        return result;
    };
    return chip.nodes.filter((n) => visit(n.id)).map((n) => n.id);
}
