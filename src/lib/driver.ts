/*
 * What the application asks of the simulator of a chip: rates, PLL ratios, "set rate".
 *
 *   driver-session.ts  one loaded library
 *   driver-apply.ts    settings -> library
 *   driver-read.ts     library -> settings and rates
 */
import type {
    Chip,
    EvalResult,
    Issue,
    PllInfo,
    PllParams,
    PllResult,
    PllSpread,
    State,
} from '../shared/types';
import { CLK_SIM_OK } from './clk-sim';
import { evaluateFromRates, normalizeState } from './clock-model';
import { applyState, asNumber, type DriverIssue } from './driver-apply';
import { readBack, readRates } from './driver-read';
import { type DriverSession, hwOf } from './driver-session';
import { BadRequest, type PllRates } from './solver';

/** The simulator may round or refuse a value: tell the user. */
function differences(wanted: State, actual: State): Issue[] {
    const notes: Issue[] = [];
    const entries = Object.entries(wanted).sort(([a], [b]) => (a < b ? -1 : 1));

    for (const [id, want] of entries) {
        const got = actual[id];
        if (got === undefined || got === want) {
            continue;
        }
        if (typeof want === 'number' && typeof got === 'number' && Math.abs(want - got) < 1e-6) {
            continue;
        }
        const msg = `the simulator uses ${JSON.stringify(got)} instead of ${JSON.stringify(want)}`;
        notes.push({ id, msg });
    }
    return notes;
}

/**
 * One wrong setting stops all clocks behind it, and each of them fails in the simulator. Keeps
 * only the causes.
 */
function causes(chip: Chip, state: State, errors: DriverIssue[]): Issue[] {
    const byId = new Map(chip.nodes.map((n) => [n.id, n]));
    const own = new Set(errors.filter((e) => e.follows === undefined).map((e) => e.id));
    const failing = new Set(errors.map((e) => e.id));
    const inputOf = (id: string): string | undefined => {
        const n = byId.get(id);
        return n?.type === 'mux' ? String(state[id] ?? n.default) : n?.in;
    };
    const isResult = ({ id, follows }: DriverIssue): boolean => {
        const seen = new Set<string>();
        for (let at = follows; at !== undefined && !seen.has(at); at = inputOf(at)) {
            seen.add(at);
            if (own.has(at) || (at !== id && failing.has(at))) {
                return true;
            }
        }
        return false;
    };
    return errors
        .filter((e) => e.follows === undefined || !isResult(e))
        .map(({ id, msg, suggest }) => ({ id, msg, ...(suggest !== undefined && { suggest }) }));
}

/** Nodes of the chip description that the library does not know. */
function unknownNodes(chip: Chip, session: DriverSession): Issue[] {
    return chip.nodes
        .filter((n) => !session.has(hwOf(n)))
        .map((n) => ({ id: n.id, msg: `the simulator has no node '${hwOf(n)}'` }));
}

/** Same result as evaluate(), but the rates come from the simulator. */
export function evaluateWithDriver(chip: Chip, session: DriverSession, state: unknown): EvalResult {
    const effective = normalizeState(chip, state).state;
    const missing = unknownNodes(chip, session);
    if (missing.length) {
        return {
            ...evaluateFromRates(chip, effective, new Map(), missing),
            engine: 'driver',
            driver: session.name,
        };
    }

    return session.exclusive(() => {
        const errors: DriverIssue[] = [];
        applyState(chip, session, effective, errors);
        const actual = readBack(chip, session, effective);
        const freq = readRates(chip, session, actual, errors);
        const pll: Record<string, PllInfo> = {};
        for (const n of chip.nodes) {
            const info = n.type === 'pll' ? session.getPll(hwOf(n)) : undefined;
            if (info) {
                pll[n.id] = info;
            }
        }
        const freqHw = readRates(chip, session, actual, [], false);
        return {
            ...evaluateFromRates(chip, effective, freq, causes(chip, effective, errors)),
            freq_hw: Object.fromEntries(freqHw),
            pll,
            engine: 'driver',
            driver: session.name,
            notes: differences(effective, actual),
        };
    });
}

/**
 * Changes settings inside a PLL on top of `state`: single fields, or the modulation in physical
 * units. A PLL that is off is turned on. A project stores the rate and all of the settings.
 */
export function driverPll(
    chip: Chip,
    session: DriverSession,
    state: unknown,
    node: string,
    change: { params?: PllParams; spread?: PllSpread },
): PllResult {
    const pll = chip.nodes.find((n) => n.id === node && n.type === 'pll');
    if (!pll) {
        throw new BadRequest('not a PLL: ' + node);
    }
    const hw = hwOf(pll);
    const params = change.params ?? {};
    const effective = normalizeState(chip, state).state;
    return session.exclusive(() => {
        const failed = (error: string): PllResult => ({ ok: false, rate: 0, params: {}, error });
        applyState(chip, session, effective, []);
        const fields = session.getPll(hw)?.fields;
        if (!fields) {
            return failed('this PLL is not set by a ratio');
        }
        const wrong = Object.keys(params).find((name) => !fields.some((f) => f.name === name));
        if (wrong) {
            return failed(`this PLL has no field '${wrong}'`);
        }
        for (const { name, min, max } of fields) {
            const value = params[name];
            if (value !== undefined && (value < (min ?? value) || value > (max ?? value))) {
                return failed(`${value} is not possible, only ${min} to ${max}`);
            }
        }
        let status = CLK_SIM_OK;
        if (Object.keys(params).length) {
            status = session.setParams(hw, params);
        }
        if (status === CLK_SIM_OK && change.spread) {
            status = session.setSpread(hw, change.spread);
        }
        if (status !== CLK_SIM_OK) {
            return failed('not possible: ' + session.describe(status));
        }
        // without an enable control it runs already
        session.setEnable(hw, true);
        const [rateStatus, rate] = session.getRate(hw);
        if (rateStatus !== CLK_SIM_OK || !(rate > 0)) {
            return failed('no clock: ' + session.describe(rateStatus));
        }
        const now = session.getPll(hw)?.fields ?? [];
        return { ok: true, rate, params: Object.fromEntries(now.map((f) => [f.name, f.value])) };
    });
}

/** What the PLLs can do, for the solver. */
export function pllRatesOf(chip: Chip, session: DriverSession): PllRates {
    const limits = session.limits(chip);
    const byId = new Map(chip.nodes.map((n) => [n.id, n]));
    return {
        range: (id) => {
            const { min = 1, max } = limits[id] ?? {};
            return max === undefined ? undefined : { min, max };
        },
        round: (id, hz) => {
            const [status, real] = session.determineRate(hwOf(byId.get(id)!), hz);
            return status === CLK_SIM_OK ? real : undefined;
        },
    };
}

export interface DriverRate {
    ok: boolean;
    rate: number;
    error?: string;
    suggest?: number;
    state?: State;
}

/**
 * The node whose rate decides the rate of `id`: the clock a divider belongs to, or for a gate that
 * only passes its input on, the first one before it that can be set. Undefined if there is none.
 */
export function rateNode(
    chip: Chip,
    session: DriverSession,
    id: string,
    hz: number,
): string | undefined {
    const byId = new Map(chip.nodes.map((n) => [n.id, n]));
    let node = byId.get(id);
    if (node?.type === 'divider') {
        return hwOf(node);
    }
    if (node?.type !== 'gate') {
        return id;
    }
    const seen = new Set<string>();
    while (node && node.type !== 'source' && !seen.has(node.id)) {
        seen.add(node.id);
        const hw = hwOf(node);
        if (session.canSetRate(hw, hz)) {
            return hw;
        }
        // which input a mux takes is not decided here
        node = node.in === undefined ? undefined : byId.get(node.in);
    }
    return undefined;
}

/** determine-rate (commit=false) or set-rate (commit=true) for one node on top of `state`. */
export function driverRate(
    chip: Chip,
    session: DriverSession,
    state: unknown,
    node: string,
    rate: number,
    commit: boolean,
): DriverRate {
    const target = chip.nodes.find((n) => n.id === node);
    if (!target) {
        throw new BadRequest('unknown node: ' + node);
    }
    const failed = (error: string): DriverRate => ({ ok: false, rate: 0, error });
    if (target.hw !== undefined && target.hw !== target.id) {
        return failed(`set the rate on '${target.hw}' instead`);
    }
    const missing = unknownNodes(chip, session);
    if (missing.length) {
        return failed(missing[0].msg);
    }
    const effective = normalizeState(chip, state).state;
    const refused = (status: number): DriverRate => {
        const { msg, suggest } = session.rateProblem(target, rate, status);
        return { ...failed(msg), suggest };
    };

    return session.exclusive(() => {
        applyState(chip, session, effective, []);
        const starts = target.type === 'pll' && !(asNumber(effective[node], 0) > 0);
        if (starts) {
            // one that is off only passes its input; a rate turns it on. Without an enable
            // control this is refused, and not needed
            session.setEnable(node, true);
        }
        if (!commit) {
            const [status, hz] = session.determineRate(node, rate);
            if (status !== CLK_SIM_OK) {
                return refused(status);
            }
            return { ok: true, rate: hz };
        }

        const setStatus = session.setRate(node, rate);
        if (setStatus !== CLK_SIM_OK) {
            return refused(setStatus);
        }
        if (starts) {
            // refused before, if it does not start without a ratio
            session.setEnable(node, true);
        }
        const [getStatus, hz] = session.getRate(node);
        if (getStatus !== CLK_SIM_OK) {
            return failed('no clock: ' + session.describe(getStatus));
        }
        return { ok: true, rate: hz, state: readBack(chip, session, effective) };
    });
}
