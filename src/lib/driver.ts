/*
 * Host side of the chipset simulator (prebuilt/include/clk_sim.h): turns the node settings of a
 * chip into clk_sim calls and reads the rates back.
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
import type {
    Chip,
    ClockNode,
    EvalResult,
    Issue,
    PllRatio,
    PllRatioResult,
    State,
    RegisterStep,
    Value,
} from '../shared/types';
import { applyChipPresetDefaults, type GenLike } from './sim-defaults';
import { evaluateFromRates, normalizeState } from './clock-model';
import {
    CLK_SIM_NODE,
    CLK_SIM_NOTSUP,
    CLK_SIM_OK,
    type ClkSimPllConfig,
    ClkSimSession,
    ClkSimStore,
    DEFAULT_CLK_SIM_ADDON,
} from './clk-sim';
import { BadRequest } from './solver';

export { DEFAULT_CLK_SIM_ADDON as DEFAULT_ADDON };

/** clk_sim stores the raw divider field: the clock is divided by field + 1. */
const DIV_OFFSET = 1;

/** A simulator session for one chip, or the reason why there is none. */
export type OpenResult =
    { session: DriverSession; why?: undefined } | { session?: undefined; why: string };

/** One register write as the library lists it. */
export type RegWrite = Omit<RegisterStep, 'mask' | 'wait'>;

/** One loaded clk_sim library, addressed by the node ids of a chip description. */
export class DriverSession {
    readonly name: string;
    private shared: Map<string, Set<string>> | null = null;

    constructor(private readonly sim: ClkSimSession) {
        this.name = sim.chipsetName;
    }

    exclusive<T>(body: () => T): T {
        return this.sim.exclusive(body);
    }

    /** Reset the library session to its power-on state. */
    reset(): void {
        this.sim.reset();
    }

    /** Status text of the library, e.g. "RANGE". */
    describe(status: number): string {
        return this.sim.statusString(status) || `status ${status}`;
    }

    private id(name: string): number {
        const id = this.sim.idOf(name);
        if (id === undefined) {
            throw new DriverError(`the simulator has no node '${name}'`);
        }
        return id;
    }

    nameOf(id: number): string | undefined {
        const [status, info] = this.sim.getNodeInfo(id);
        return status === CLK_SIM_OK && info.name ? info.name : undefined;
    }

    has(name: string): boolean {
        return this.sim.idOf(name) !== undefined;
    }

    getRate(name: string): [number, number] {
        return this.sim.getRate(this.id(name));
    }

    setRate(name: string, hz: number): number {
        return this.sim.setRate(this.id(name), hz)[0];
    }

    determineRate(name: string, hz: number): [number, number] {
        const [status, response] = this.sim.determineRate(this.id(name), { rate: hz });
        return [status, response.rate];
    }

    setEnable(name: string, on: boolean): number {
        return this.sim.setEnable(this.id(name), on)[0];
    }

    getEnable(name: string): [number, boolean] {
        return this.sim.getEnable(this.id(name));
    }

    setParent(name: string, parent: string): number {
        return this.sim.setParent(this.id(name), this.id(parent))[0];
    }

    getParent(name: string): string | undefined {
        const [status, parent] = this.sim.getParent(this.id(name));
        return status === CLK_SIM_OK ? this.nameOf(parent) : undefined;
    }

    /** The input a clock runs from; `expected` decides between inputs of the same rate. */
    getSource(name: string, expected: string): [number, string | undefined] {
        const [status, parent] = this.sim.getSource(this.id(name), this.sim.idOf(expected));
        return [status, status === CLK_SIM_OK ? this.nameOf(parent) : undefined];
    }

    setDiv(name: string, divisor: number): number {
        return this.sim.divSetValue(this.id(name), divisor - DIV_OFFSET)[0];
    }

    getDiv(name: string): [number, number] {
        const [status, raw] = this.sim.divGetValue(this.id(name));
        return [status, raw + DIV_OFFSET];
    }

    /** The ratio of a PLL, undefined if the library does not report one. */
    getRatio(name: string): PllRatio | undefined {
        const [status, config] = this.sim.pllGetConfig(this.id(name));
        if (status !== CLK_SIM_OK) {
            return undefined;
        }
        const ratio: PllRatio = {};
        for (const field of RATIO_FIELDS) {
            const value = config[field];
            if (value !== undefined) {
                ratio[field] = value;
            }
        }
        return Object.values(ratio).some((v) => v !== 0) ? ratio : undefined;
    }

    setRatio(name: string, ratio: PllRatio): number {
        const id = this.id(name);
        const [status, config] = this.sim.pllGetConfig(id);
        return status === CLK_SIM_OK
            ? this.sim.pllSetConfig(id, { ...config, ...ratio })[0]
            : status;
    }

    /** The address maps of the chipset: the same register differs per bus master. */
    mmioPaths(): string[] {
        const paths: string[] = [];
        for (;;) {
            const [status, info] = this.sim.getMmioPathInfo(paths.length);
            if (status !== CLK_SIM_OK) {
                return paths;
            }
            paths.push(info.alias ? `${info.name} (${info.alias})` : info.name);
        }
    }

    /** Writes that bring a clock and its inputs to their present settings, in order. */
    registerWrites(name: string, path = 0): [number, RegWrite[]] {
        const [status, writes] = this.sim.dumpNodeRegs(this.id(name), path);
        const steps = (writes ?? []).map((w) => ({
            clock: w.clockName,
            block: this.sim.getSfrBlockInfo(w.blockId)[1].regMapName,
            register: w.regName,
            address: w.physAddr,
            offset: w.offset,
            value: w.value,
            detail: w.detail,
        }));
        return [status, steps];
    }

    /** "block+offset" -> its clocks, for registers that hold settings of several clocks. */
    sharedRegisters(): Map<string, Set<string>> {
        if (!this.shared) {
            const users = new Map<string, Set<string>>();
            this.reset();
            for (const name of this.sim.nodeNames()) {
                for (const w of this.registerWrites(name)[1]) {
                    const key = `${w.block}+${w.offset}`;
                    users.set(key, (users.get(key) ?? new Set()).add(w.clock));
                }
            }
            this.shared = new Map([...users].filter(([, clocks]) => clocks.size > 1));
        }
        return this.shared;
    }

    /**
     * Build the UI state of a chip default preset (same path as chipgen, without rewriting YAML).
     */
    presetState(chip: Chip, defaultsRoot: string, preset: string): State {
        return this.exclusive(() => {
            const scratch: GenLike[] = chip.nodes.map((n) => ({
                id: n.id,
                type: n.type,
                hw: n.hw,
                freq: n.freq,
                default: n.default,
                range: n.range,
                summary_rate: n.summary_rate,
            }));
            const chipset = chip.driver ?? chip.chip;
            applyChipPresetDefaults(this.sim, scratch, defaultsRoot, chipset, preset);
            const raw: State = {};
            for (const n of scratch) {
                const node = chip.nodes.find((x) => x.id === n.id);
                if (!node) {
                    continue;
                }
                if (node.type === 'source' && n.freq !== undefined) {
                    raw[n.id] = n.freq;
                } else if (n.default !== undefined) {
                    raw[n.id] = n.default;
                }
            }
            return normalizeState(chip, raw).state;
        });
    }
}

/** The fields of a PLL configuration that set its rate; a PLL has those of its kind. */
const RATIO_FIELDS = [
    'mult',
    'indiv',
    'outshift',
    'fine',
    'outdiv1',
    'outdiv2',
    'frac',
] as const satisfies (keyof ClkSimPllConfig)[];

class DriverError extends Error {}

/** Opens the clk_sim library of a chip (libclk_sim_<driver>.so in one directory). */
export class DriverStore {
    private readonly store: ClkSimStore;

    constructor(dir: string, addonPath: string = DEFAULT_CLK_SIM_ADDON) {
        this.store = new ClkSimStore(dir, addonPath);
    }

    fileFor(name: string): string {
        return this.store.fileFor(name);
    }

    open(name: string): OpenResult {
        const { session, why } = this.store.open(name);
        return session ? { session: new DriverSession(session) } : { why: why! };
    }
}

/* ---- chip description -> simulator calls ---------------------------------------------------- */

/** The simulator node that holds the setting of `node`. */
export const hwOf = (node: ClockNode): string => node.hw ?? node.id;

const asNumber = (v: Value | undefined, fallback: number): number =>
    typeof v === 'number' ? v : fallback;

/**
 * Apply all settings from the power-on state. The library keeps its configuration between calls,
 * and selecting a mux input depends on it (a clock tries to keep its rate, and fails if its
 * divider cannot do that), so without the reset the result would depend on earlier settings.
 * Order: external clocks and PLLs (a mux refuses an input that is not running; a PLL that is off
 * runs at its default rate until the muxes are set), muxes (selecting an input may change the
 * divider of that clock), dividers, the refused muxes once more followed by the dividers again,
 * gates, and last the PLLs that are off.
 */
export function applyState(
    chip: Chip,
    session: DriverSession,
    effective: State,
    errors: Issue[],
): void {
    const report = (node: ClockNode, operation: string, status: number): void => {
        errors.push({ id: node.id, msg: `simulator ${operation}: ${session.describe(status)}` });
    };

    session.reset();
    for (const n of chip.nodes) {
        if (n.type === 'source' && n.range && effective[n.id] !== undefined) {
            const status = session.setRate(hwOf(n), Math.round(asNumber(effective[n.id], 0)));
            if (status !== CLK_SIM_OK) {
                report(n, 'set_rate', status);
            }
        }
    }

    const setPll = (n: ClockNode, hz: number): void => {
        const enable = session.setEnable(hwOf(n), hz > 0);
        // some PLLs have no enable control; they are only configured through set_rate
        const noEnable = enable === CLK_SIM_NODE || enable === CLK_SIM_NOTSUP;
        if (enable !== CLK_SIM_OK && !noEnable) {
            report(n, 'set_enable', enable);
        } else if (hz > 0) {
            const status = session.setRate(hwOf(n), hz);
            if (status !== CLK_SIM_OK) {
                const summaryOnly =
                    status === CLK_SIM_NODE &&
                    n.summary_rate !== undefined &&
                    Math.abs(hz - n.summary_rate) < 2;
                if (!summaryOnly) {
                    report(n, 'set_rate', status);
                }
            }
        }
    };
    const plls = chip.nodes.filter((n) => n.type === 'pll');
    const wantedRate = (n: ClockNode): number => Math.round(asNumber(effective[n.id], 0));
    const parked = plls.filter((n) => !(wantedRate(n) > 0) && asNumber(n.default, 0) > 0);
    for (const n of plls) {
        setPll(n, parked.includes(n) ? asNumber(n.default, 0) : wantedRate(n));
    }

    const setMux = (n: ClockNode): number => {
        const selected = effective[n.id] as string;
        const status = session.setParent(hwOf(n), selected);
        // refused because the input is not running, but selected already
        return status !== CLK_SIM_OK && session.getParent(hwOf(n)) === selected
            ? CLK_SIM_OK
            : status;
    };
    const muxes = chip.nodes.filter((n) => n.type === 'mux' && typeof effective[n.id] === 'string');
    const refused = muxes.filter((n) => setMux(n) !== CLK_SIM_OK);

    const dividers = chip.nodes.filter(
        (n) => n.type === 'divider' && effective[n.id] !== undefined,
    );
    const setDividers = (final: boolean): void => {
        for (const n of dividers) {
            const div = asNumber(effective[n.id], 0);
            if (!(div >= 1) || !Number.isInteger(div) || div > 0x100000000) {
                if (final) {
                    errors.push({ id: n.id, msg: 'divider value must be a positive integer' });
                }
                continue;
            }
            const [current, now] = session.getDiv(hwOf(n));
            if (current === CLK_SIM_OK && now === div) {
                continue;
            }
            const status = session.setDiv(hwOf(n), div);
            if (status !== CLK_SIM_OK && final) {
                report(n, 'div_set_value', status);
            }
        }
    };
    setDividers(!refused.length);

    if (refused.length) {
        for (const n of refused) {
            const status = setMux(n);
            if (status !== CLK_SIM_OK) {
                report(n, 'set_parent', status);
            }
        }
        setDividers(true);
    }

    const gates = chip.nodes.filter((n) => n.type === 'gate');
    const setGates = (): void => {
        for (const n of gates) {
            const v = effective[n.id];
            const on = typeof v === 'boolean' ? v : !!n.default;
            const status = session.setEnable(hwOf(n), on);
            if (status !== CLK_SIM_OK) {
                report(n, 'set_enable', status);
            }
        }
    };
    setGates();

    // Composite clocks: library get_rate may stay 0 until parent is set again after div/gate.
    for (const n of muxes) {
        if (hwOf(n) === n.id) {
            continue;
        }
        const hw = hwOf(n);
        const [, hz] = session.getRate(hw);
        if (hz > 0) {
            continue;
        }
        session.setParent(hw, effective[n.id] as string);
    }
    setGates();
    parked.forEach((n) => setPll(n, 0));
}

/** Read the settings back. Nodes the simulator cannot report keep the value in `effective`. */
function readBack(chip: Chip, session: DriverSession, effective: State): State {
    const out: State = { ...effective };
    for (const n of chip.nodes) {
        const hw = hwOf(n);
        if (n.type === 'mux') {
            const [status, parent] = session.getSource(hw, effective[n.id] as string);
            if (status === CLK_SIM_OK && parent && n.inputs!.includes(parent)) {
                out[n.id] = parent;
            }
        } else if (n.type === 'divider') {
            const [status, div] = session.getDiv(hw);
            if (status === CLK_SIM_OK) {
                out[n.id] = div;
            }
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
            const want = Math.round(asNumber(effective[n.id], 0));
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
function readRates(
    chip: Chip,
    session: DriverSession,
    state: State,
    errors: Issue[],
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
            errors.push({ id: n.id, msg: 'simulator get_rate: ' + session.describe(status) });
        }
        let rate = status === CLK_SIM_OK ? hz : 0;
        const pllWant = n.type === 'pll' ? Math.round(asNumber(state[n.id], 0)) : 0;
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
        const errors: Issue[] = [];
        applyState(chip, session, effective, errors);
        const actual = readBack(chip, session, effective);
        const freq = readRates(chip, session, actual, errors);
        const pll: Record<string, PllRatio> = {};
        for (const n of chip.nodes) {
            const ratio = n.type === 'pll' && actual[n.id] ? session.getRatio(hwOf(n)) : undefined;
            if (ratio) {
                pll[n.id] = ratio;
            }
        }
        const freqHw = readRates(chip, session, actual, [], false);
        return {
            ...evaluateFromRates(chip, effective, freq, errors),
            freq_hw: Object.fromEntries(freqHw),
            pll,
            engine: 'driver',
            driver: session.name,
            notes: differences(effective, actual),
        };
    });
}

/**
 * The output rate of a PLL with another ratio, on top of `state`. The rate is what a project
 * stores; the library finds the ratio again when it sets that rate.
 */
export function driverPllRatio(
    chip: Chip,
    session: DriverSession,
    state: unknown,
    node: string,
    ratio: PllRatio,
): PllRatioResult {
    const pll = chip.nodes.find((n) => n.id === node && n.type === 'pll');
    if (!pll) {
        throw new BadRequest('not a PLL: ' + node);
    }
    const effective = normalizeState(chip, state).state;
    return session.exclusive(() => {
        const failed = (error: string): PllRatioResult => ({ ok: false, rate: 0, error });
        applyState(chip, session, effective, []);
        const known = session.getRatio(hwOf(pll));
        const wrong = Object.keys(ratio).find((field) => known?.[field] === undefined);
        if (!known || wrong) {
            return failed(known ? `this PLL has no field '${wrong}'` : 'the PLL has no ratio now');
        }
        const status = session.setRatio(hwOf(pll), ratio);
        if (status !== CLK_SIM_OK) {
            return failed(`the simulator refuses this ratio (${session.describe(status)})`);
        }
        const [rateStatus, rate] = session.getRate(hwOf(pll));
        return rateStatus === CLK_SIM_OK && rate > 0
            ? { ok: true, rate }
            : failed('get_rate: ' + session.describe(rateStatus));
    });
}

export interface DriverRate {
    ok: boolean;
    rate: number;
    error?: string;
    state?: State;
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

    return session.exclusive(() => {
        applyState(chip, session, effective, []);
        if (!commit) {
            const [status, hz] = session.determineRate(node, rate);
            if (status !== CLK_SIM_OK) {
                return failed('determine_rate: ' + session.describe(status));
            }
            return { ok: true, rate: hz };
        }

        const setStatus = session.setRate(node, rate);
        if (setStatus !== CLK_SIM_OK) {
            return failed('set_rate: ' + session.describe(setStatus));
        }
        const [getStatus, hz] = session.getRate(node);
        if (getStatus !== CLK_SIM_OK) {
            return failed('get_rate failed after set_rate');
        }
        return { ok: true, rate: hz, state: readBack(chip, session, effective) };
    });
}
