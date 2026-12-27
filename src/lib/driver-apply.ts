/*
 * Puts the settings of a chip into the simulator.
 *
 * Mapping between a chip description and a clk_sim library (see document/driver-api.md):
 *   source with range  external clock     set_rate(hz)
 *   pll                PLL                set_enable + set_rate(hz); 0 Hz turns it off
 *   mux                mux                set_parent(input)
 *   divider            divider            div_set_value(value - 1)
 *   gate               gate               set_enable(on)
 * A node with `hw` holds a setting of that simulator node instead of its own id: a simulator
 * mux that also divides or gates is drawn as a selector (`<clock>_sel`), a divider
 * (`<clock>_div`, or `<clock>` without a gate) and a gate (`<clock>`).
 */
import type { Chip, ClockNode, Issue, PllField, PllParams, State, Value } from '../shared/types';
import { paramsOf } from '../shared/pll-params';
import { isSourceGate } from '../shared/structure';
import { CLK_SIM_NODE, CLK_SIM_NOTSUP, CLK_SIM_OK } from './clk-sim';
import { type DriverSession, hwOf } from './driver-session';
import { valueProblem } from './problems';

/** An error that may only be the result of one at `follows` or before it. */
export type DriverIssue = Issue & { follows?: string };

export const asNumber = (v: Value | undefined, fallback: number): number =>
    typeof v === 'number' ? v : fallback;

/** The rate a source or a PLL is set to; 0 if it is off. */
export const wantedRate = (n: ClockNode, state: State): number =>
    Math.round(asNumber(state[n.id], 0));

/** What the steps of applyState have in common. */
interface Target {
    session: DriverSession;
    /** Settings of all nodes. */
    wanted: State;
    /** Problems are added here. */
    errors: DriverIssue[];
}

function report({ session, errors }: Target, node: ClockNode, what: string, status: number): void {
    errors.push({ id: node.id, msg: `${what}: ${session.describe(status)}` });
}

function reportRate(
    { session, errors }: Target,
    node: ClockNode,
    hz: number,
    status: number,
): void {
    errors.push({ id: node.id, ...session.rateProblem(node, hz, status) });
}

function setSource(target: Target, n: ClockNode): void {
    const hz = wantedRate(n, target.wanted);
    const status = target.session.setRate(hwOf(n), hz);
    if (status !== CLK_SIM_OK) {
        reportRate(target, n, hz, status);
    }
}

/** Sets the fields of a PLL; false if that does not give the rate `hz`. */
function setRatio(session: DriverSession, hw: string, params: PllParams, hz: number): boolean {
    return (
        session.setParams(hw, params) === CLK_SIM_OK && Math.abs(session.getRate(hw)[1] - hz) <= 1
    );
}

/**
 * The settings inside a PLL that has its rate. The rate decides: a stored ratio that gives another
 * one is left over from before the rate was changed. The modulation is kept then.
 */
function setPllParams(target: Target, n: ClockNode, hz: number): void {
    const { session, wanted } = target;
    const hw = hwOf(n);
    const stored = Object.entries(paramsOf(wanted, n.id));
    const fields = stored.length ? session.getPll(hw)?.fields : undefined;
    const pick = (...groups: PllField['group'][]): PllParams =>
        Object.fromEntries(
            stored.filter(([name]) =>
                fields?.some((f) => f.name === name && groups.includes(f.group)),
            ),
        );
    const all = pick('ratio', 'spread');
    if (!Object.keys(all).length || setRatio(session, hw, all, hz)) {
        return;
    }
    setPllRate(session, hw, hz);
    const status = session.setParams(hw, pick('spread'));
    if (status !== CLK_SIM_OK) {
        report(target, n, 'spread spectrum is not possible', status);
    }
}

/**
 * Sets a PLL to a rate it had before. The library reports whole Hz, rounded down, so a rate it
 * reported can be a little lower than what the PLL makes, and asking for it gives the next setting
 * below. Then 1 Hz more leads back to it.
 */
function setPllRate(session: DriverSession, hw: string, hz: number): number {
    const status = session.setRate(hw, hz);
    if (status !== CLK_SIM_OK || session.getRate(hw)[1] === hz) {
        return status;
    }
    if (session.setRate(hw, hz + 1) === CLK_SIM_OK && session.getRate(hw)[1] === hz) {
        return CLK_SIM_OK;
    }
    return session.setRate(hw, hz);
}

function setPll(target: Target, n: ClockNode, hz: number): void {
    const { session, wanted } = target;
    const hw = hwOf(n);
    let enable = session.setEnable(hw, hz > 0);
    if (enable !== CLK_SIM_OK && hz > 0) {
        // some PLLs do not start without a ratio
        const status = session.setRate(hw, hz);
        if (status === CLK_SIM_OK) {
            enable = session.setEnable(hw, true);
        } else if (enable !== CLK_SIM_NODE && enable !== CLK_SIM_NOTSUP) {
            const params = paramsOf(wanted, n.id);
            if (!Object.keys(params).length || !setRatio(session, hw, params, hz)) {
                reportRate(target, n, hz, status);
                return;
            }
            enable = session.setEnable(hw, true);
        }
    }
    // some PLLs have no enable control; they are only configured through set_rate
    const noEnable = enable === CLK_SIM_NODE || enable === CLK_SIM_NOTSUP;
    if (enable !== CLK_SIM_OK && !noEnable) {
        report(target, n, `cannot be switched ${hz > 0 ? 'on' : 'off'}`, enable);
        return;
    }
    if (!(hz > 0)) {
        return;
    }
    const status = setPllRate(session, hw, hz);
    if (status !== CLK_SIM_OK) {
        const summaryOnly =
            status === CLK_SIM_NODE &&
            n.summary_rate !== undefined &&
            Math.abs(hz - n.summary_rate) < 2;
        // some PLLs take a ratio only, not a rate
        const byRatio = setRatio(session, hw, paramsOf(wanted, n.id), hz);
        if (!byRatio && !summaryOnly) {
            reportRate(target, n, hz, status);
        }
    } else if (hz === wantedRate(n, wanted)) {
        setPllParams(target, n, hz);
    }
}

function setMux({ session, wanted }: Target, n: ClockNode): number {
    const selected = wanted[n.id] as string;
    const status = session.setParent(hwOf(n), selected);
    // refused because the input is not running, but selected already
    return status !== CLK_SIM_OK && session.getParent(hwOf(n)) === selected ? CLK_SIM_OK : status;
}

/** `final`: a divider that is refused now is an error. */
function setDivider(target: Target, n: ClockNode, final: boolean): void {
    const { session, wanted, errors } = target;
    const div = asNumber(wanted[n.id], 0);
    if (!(div >= 1) || !Number.isInteger(div) || div > 0x100000000) {
        if (final) {
            errors.push({ id: n.id, msg: 'divider value must be a positive integer' });
        }
        return;
    }
    const [current, now] = session.getDiv(hwOf(n));
    if (current === CLK_SIM_OK && now === div) {
        return;
    }
    const status = session.setDiv(hwOf(n), div);
    if (status !== CLK_SIM_OK && final) {
        const problem = valueProblem(n, div);
        if (problem) {
            errors.push({ id: n.id, ...problem });
        } else {
            report(target, n, `cannot divide by ${div}`, status);
        }
    }
}

function isWantedOn(n: ClockNode, wanted: State): boolean {
    const value = wanted[n.id];
    return typeof value === 'boolean' ? value : !!n.default;
}

function setGate(target: Target, n: ClockNode, on = isWantedOn(n, target.wanted)): void {
    const status = target.session.setEnable(hwOf(n), on);
    if (status !== CLK_SIM_OK) {
        report(target, n, `cannot be switched ${on ? 'on' : 'off'}`, status);
    }
}

/** The nodes a PLL gets its reference clock through. */
function referencePath(chip: Chip, plls: ClockNode[], wanted: State): Set<ClockNode> {
    const byId = new Map(chip.nodes.map((n) => [n.id, n]));
    const path = new Set<ClockNode>();
    for (const pll of plls) {
        let n = byId.get(pll.in ?? '');
        while (n && n.type !== 'pll' && !path.has(n)) {
            path.add(n);
            n = byId.get((n.type === 'mux' ? (wanted[n.id] as string) : n.in) ?? '');
        }
    }
    return path;
}

/**
 * Apply all settings from the power-on state. The library keeps its configuration between calls,
 * and selecting a mux input depends on it (a clock tries to keep its rate, and fails if its
 * divider cannot do that), so without the reset the result would depend on earlier settings.
 * Order: external clocks, oscillators and PLLs (a mux refuses an input that is not running; an
 * oscillator that is off runs, and a PLL that is off runs at its default rate, until the muxes are
 * set), before the PLLs what their reference clock comes through, muxes (selecting an input may
 * change the divider of that clock), dividers, the refused muxes once more followed by the
 * dividers again, gates, and last the PLLs and then the oscillators that are off.
 */
export function applyState(
    chip: Chip,
    session: DriverSession,
    effective: State,
    errors: DriverIssue[],
): void {
    const target: Target = { session, wanted: effective, errors };
    const isSet = (n: ClockNode): boolean => effective[n.id] !== undefined;
    const sources = chip.nodes.filter((n) => n.type === 'source' && n.range && isSet(n));
    const plls = chip.nodes.filter((n) => n.type === 'pll');
    const muxes = chip.nodes.filter((n) => n.type === 'mux' && typeof effective[n.id] === 'string');
    const dividers = chip.nodes.filter((n) => n.type === 'divider' && isSet(n));
    const byId = new Map(chip.nodes.map((n) => [n.id, n]));
    const oscillators = chip.nodes.filter((n) => n.in && isSourceGate(byId.get(n.in)!, n));
    const gates = chip.nodes.filter((n) => n.type === 'gate' && !oscillators.includes(n));

    session.reset();
    sources.forEach((n) => setSource(target, n));
    oscillators.forEach((n) => setGate(target, n, true));
    const reference = referencePath(chip, plls, effective);
    muxes.filter((n) => reference.has(n)).forEach((n) => setMux(target, n));
    dividers.filter((n) => reference.has(n)).forEach((n) => setDivider(target, n, false));

    const parked = plls.filter(
        (n) => !(wantedRate(n, effective) > 0) && asNumber(n.default, 0) > 0,
    );
    for (const n of plls) {
        setPll(target, n, parked.includes(n) ? asNumber(n.default, 0) : wantedRate(n, effective));
    }

    const refused = muxes.filter((n) => setMux(target, n) !== CLK_SIM_OK);
    dividers.forEach((n) => setDivider(target, n, !refused.length));
    if (refused.length) {
        for (const n of refused) {
            const status = setMux(target, n);
            if (status !== CLK_SIM_OK) {
                const input = effective[n.id] as string;
                const msg = `cannot use ${input}: ${session.describe(status)}`;
                errors.push({ id: n.id, msg, follows: input });
            }
        }
        dividers.forEach((n) => setDivider(target, n, true));
    }

    gates.forEach((n) => setGate(target, n));
    // a clock with a divider or a gate may report no rate until its input is set after them
    for (const n of muxes) {
        if (hwOf(n) !== n.id && !(session.getRate(hwOf(n))[1] > 0)) {
            session.setParent(hwOf(n), effective[n.id] as string);
        }
    }
    gates.forEach((n) => setGate(target, n));
    parked.forEach((n) => setPll(target, n, 0));
    oscillators.filter((n) => !isWantedOn(n, effective)).forEach((n) => setGate(target, n));
}
