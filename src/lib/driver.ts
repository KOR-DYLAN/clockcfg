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
    Limit,
    MemoryBlock,
    MemoryMap,
    PllField,
    PllInfo,
    PllParams,
    PllResult,
    PllSpread,
    State,
    RegisterStep,
    Value,
} from '../shared/types';
import { applyChipPresetDefaults, type GenLike } from './sim-defaults';
import { paramsOf, pllSettings } from '../shared/pll-params';
import { evaluateFromRates, normalizeState } from './clock-model';
import { rateProblem, valueProblem } from './problems';
import {
    CLK_SIM_CAP_ENABLE,
    CLK_SIM_NODE,
    CLK_SIM_NOTSUP,
    CLK_SIM_OK,
    CLK_SIM_PARAM_F_RATIO,
    CLK_SIM_PARAM_F_SPREAD,
    ClkSimSession,
    ClkSimStore,
    DEFAULT_CLK_SIM_ADDON,
} from './clk-sim';
import { BadRequest, type PllRates } from './solver';

export { DEFAULT_CLK_SIM_ADDON as DEFAULT_ADDON };

/** clk_sim stores the raw divider field: the clock is divided by field + 1. */
const DIV_OFFSET = 1;

/** A simulator session for one chip, or the reason why there is none. */
export type OpenResult =
    { session: DriverSession; why?: undefined } | { session?: undefined; why: string };

/** One register write as the library lists it. */
export type RegWrite = Omit<RegisterStep, 'mask' | 'wait'>;

/** A rate every PLL can make (Hz). */
const PROBE_RATE = 1e9;

/** One loaded clk_sim library, addressed by the node ids of a chip description. */
export class DriverSession {
    readonly name: string;
    private shared: Map<string, Set<string>> | null = null;
    private registers?: Set<number>[];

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

    /** Clock limits of the nodes the library knows them of. */
    limits(chip: Chip): Record<string, Limit> {
        const known: Record<string, Limit> = {};
        for (const n of chip.nodes) {
            const id = this.sim.idOf(hwOf(n));
            if (id === undefined) {
                continue;
            }
            const [status, { min, max }] = this.sim.getRateRange(id);
            if (status === CLK_SIM_OK && (min > 0 || max > 0)) {
                known[n.id] = { ...(min > 0 && { min }), ...(max > 0 && { max }) };
            }
        }
        return known;
    }

    /** Why a node refuses a rate. */
    rateProblem(node: ClockNode, hz: number, status: number): Omit<Issue, 'id'> {
        const [known, span] = this.sim.getRateRange(this.id(hwOf(node)));
        const [min, max] = node.range ?? [0, 0];
        const usable = known === CLK_SIM_OK && span.max > 0 ? span : { min, max };
        return rateProblem(hz, usable, this.describe(status));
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

    /** Asks for the rate: the capabilities of a node do not tell it for every gate. */
    canSetRate(name: string, hz: number): boolean {
        if (!this.has(name)) {
            return false;
        }
        const [status] = this.determineRate(name, hz);
        return status !== CLK_SIM_NOTSUP && status !== CLK_SIM_NODE;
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

    /**
     * The settings inside a PLL, undefined if the library does not report any. A PLL that is off
     * or was refused its rate has them too, so that it can be set; they may be all zeros. One that
     * always runs without a ratio is not controlled through them.
     */
    getPll(name: string): PllInfo | undefined {
        const id = this.id(name);
        const [status, params] = this.sim.getParams(id);
        const fields = (status === CLK_SIM_OK ? params : [])
            .filter((p) => p.flags & (CLK_SIM_PARAM_F_RATIO | CLK_SIM_PARAM_F_SPREAD))
            .map(({ name, flags, value, min, max }): PllField => {
                const group = flags & CLK_SIM_PARAM_F_RATIO ? 'ratio' : 'spread';
                return { name, group, value, min, max };
            });
        const ratio = fields.filter((f) => f.group === 'ratio');
        if (!ratio.length) {
            return undefined;
        }
        if (ratio.every((f) => f.value === 0)) {
            const canBeOff = this.sim.getNodeInfo(id)[1].caps & CLK_SIM_CAP_ENABLE;
            const [status, hz] = this.getRate(name);
            const runs = this.getEnable(name)[1] && status === CLK_SIM_OK && hz > 0;
            if (!canBeOff || runs) {
                return undefined;
            }
        }
        const [spreadStatus, spread] = this.sim.getSpread(id);
        const formula = this.sim.getRateFormula(id);
        return {
            fields,
            ...(formula && { formula }),
            ...(spreadStatus === CLK_SIM_OK && { spread }),
        };
    }

    setParams(name: string, params: PllParams): number {
        return this.sim.setParams(this.id(name), params);
    }

    setSpread(name: string, { freq, depth }: PllSpread): number {
        return this.sim.setSpread(this.id(name), freq, depth);
    }

    /** Time (us) until a clock is stable after its registers were written. */
    settleTime(name: string): number | undefined {
        const [status, us] = this.sim.getSettleTime(this.id(name));
        return status === CLK_SIM_OK ? us : undefined;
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

    /** Where the clock registers are, in every address map. */
    memoryMap(): MemoryMap {
        const paths = this.mmioPaths();
        const blocks = this.sim.sfrBlocks().map(([id, size]): MemoryBlock => {
            const [, info] = this.sim.getSfrBlockInfo(id);
            const bases = paths.map((_, path) => {
                const [status, base] = this.sim.getSfrBase(id, path);
                if (status !== CLK_SIM_OK) {
                    throw new BadRequest('the simulator library is too old for memory images');
                }
                return base;
            });
            return { name: info.regMapName, title: info.title, size, bases };
        });
        return { paths, blocks };
    }

    /** `block`: index in the memory map. */
    readRegister(block: number, offset: number): number {
        return this.sim.readSfr(this.sim.sfrBlocks()[block][0], offset)[1];
    }

    writeRegister(block: number, offset: number, value: number): boolean {
        const [status] = this.sim.writeSfr(this.sim.sfrBlocks()[block][0], offset, value);
        return status === CLK_SIM_OK;
    }

    /** Offsets of the registers that hold settings, for every block of the memory map. */
    clockRegisters(): Set<number>[] {
        if (!this.registers) {
            const blocks = this.sim.sfrBlocks();
            const offsets = blocks.map(() => new Set<number>());
            const collect = (): void => {
                for (const name of this.sim.nodeNames()) {
                    for (const w of this.sim.dumpNodeRegs(this.id(name), 0)[1] ?? []) {
                        offsets[blocks.findIndex(([id]) => id === w.blockId)]?.add(w.offset);
                    }
                }
            };
            this.reset();
            collect();
            // some are only used while a clock runs, or not listed but written
            for (const name of this.sim.nodeNames()) {
                this.setRate(name, PROBE_RATE);
                this.setEnable(name, true);
            }
            collect();
            blocks.forEach(([, size], block) => {
                for (let offset = 0; offset < size; offset += 4) {
                    if (this.readRegister(block, offset) !== 0) {
                        offsets[block].add(offset);
                    }
                }
            });
            this.registers = offsets;
        }
        return this.registers;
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
                // the rate alone does not tell about the modulation
                const pll = node.type === 'pll' && raw[n.id] ? this.getPll(hwOf(node)) : undefined;
                if (pll?.spread?.on) {
                    const params = Object.fromEntries(pll.fields.map((f) => [f.name, f.value]));
                    Object.assign(raw, pllSettings(n.id, Number(raw[n.id]), params));
                }
            }
            return normalizeState(chip, raw).state;
        });
    }
}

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
    errors: DriverIssue[],
): void {
    const report = (node: ClockNode, what: string, status: number): void => {
        errors.push({ id: node.id, msg: `${what}: ${session.describe(status)}` });
    };
    const reportRate = (node: ClockNode, hz: number, status: number): void => {
        errors.push({ id: node.id, ...session.rateProblem(node, hz, status) });
    };

    session.reset();
    for (const n of chip.nodes) {
        if (n.type === 'source' && n.range && effective[n.id] !== undefined) {
            const hz = Math.round(asNumber(effective[n.id], 0));
            const status = session.setRate(hwOf(n), hz);
            if (status !== CLK_SIM_OK) {
                reportRate(n, hz, status);
            }
        }
    }

    const wantedRate = (n: ClockNode): number => Math.round(asNumber(effective[n.id], 0));
    // The rate decides: a stored ratio that gives another one is left over from before the rate
    // was changed. The modulation is kept then.
    const setPllParams = (n: ClockNode, hz: number): void => {
        const hw = hwOf(n);
        const stored = Object.entries(paramsOf(effective, n.id));
        const fields = stored.length ? session.getPll(hw)?.fields : undefined;
        const pick = (...groups: PllField['group'][]): PllParams =>
            Object.fromEntries(
                stored.filter(([name]) =>
                    fields?.some((f) => f.name === name && groups.includes(f.group)),
                ),
            );
        const all = pick('ratio', 'spread');
        if (!Object.keys(all).length) {
            return;
        }
        if (
            session.setParams(hw, all) === CLK_SIM_OK &&
            Math.abs(session.getRate(hw)[1] - hz) <= 1
        ) {
            return;
        }
        session.setRate(hw, hz);
        const status = session.setParams(hw, pick('spread'));
        if (status !== CLK_SIM_OK) {
            report(n, 'spread spectrum is not possible', status);
        }
    };
    const setPll = (n: ClockNode, hz: number): void => {
        const enable = session.setEnable(hwOf(n), hz > 0);
        // some PLLs have no enable control; they are only configured through set_rate
        const noEnable = enable === CLK_SIM_NODE || enable === CLK_SIM_NOTSUP;
        if (enable !== CLK_SIM_OK && !noEnable) {
            report(n, `cannot be switched ${hz > 0 ? 'on' : 'off'}`, enable);
        } else if (hz > 0) {
            const status = session.setRate(hwOf(n), hz);
            if (status !== CLK_SIM_OK) {
                const summaryOnly =
                    status === CLK_SIM_NODE &&
                    n.summary_rate !== undefined &&
                    Math.abs(hz - n.summary_rate) < 2;
                // some PLLs take a ratio only, not a rate
                const byRatio =
                    session.setParams(hwOf(n), paramsOf(effective, n.id)) === CLK_SIM_OK &&
                    Math.abs(session.getRate(hwOf(n))[1] - hz) <= 1;
                if (!byRatio && !summaryOnly) {
                    reportRate(n, hz, status);
                }
            } else if (hz === wantedRate(n)) {
                setPllParams(n, hz);
            }
        }
    };
    const plls = chip.nodes.filter((n) => n.type === 'pll');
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
                const problem = valueProblem(n, div);
                if (problem) {
                    errors.push({ id: n.id, ...problem });
                } else {
                    report(n, `cannot divide by ${div}`, status);
                }
            }
        }
    };
    setDividers(!refused.length);

    if (refused.length) {
        for (const n of refused) {
            const status = setMux(n);
            if (status !== CLK_SIM_OK) {
                const input = effective[n.id] as string;
                errors.push({
                    id: n.id,
                    msg: `cannot use ${input}: ${session.describe(status)}`,
                    follows: input,
                });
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
                report(n, `cannot be switched ${on ? 'on' : 'off'}`, status);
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
/**
 * The settings that the registers hold. Clocks that are not set through registers keep the ones
 * of `known`. Changes registers.
 */
export function readSettings(chip: Chip, session: DriverSession, known: State): State {
    const out: State = { ...known };
    for (const n of chip.nodes) {
        const hw = hwOf(n);
        if (n.type === 'divider') {
            const [status, div] = session.getDiv(hw);
            if (status === CLK_SIM_OK) {
                out[n.id] = div;
            }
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
            const [status, parent] = session.getSource(hwOf(n), known[n.id] as string);
            if (status === CLK_SIM_OK && parent && n.inputs!.includes(parent)) {
                out[n.id] = parent;
            }
        }
    }
    return out;
}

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

/** An error that may only be the result of one at `follows` or before it. */
type DriverIssue = Issue & { follows?: string };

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
        if (target.type === 'pll' && !(asNumber(effective[node], 0) > 0)) {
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
        const [getStatus, hz] = session.getRate(node);
        if (getStatus !== CLK_SIM_OK) {
            return failed('no clock: ' + session.describe(getStatus));
        }
        return { ok: true, rate: hz, state: readBack(chip, session, effective) };
    });
}
