/*
 * One loaded clk_sim library (prebuilt/include/clk_sim.h), addressed by the node ids of a chip
 * description instead of the numbers of the library.
 */
import type {
    Chip,
    ClockNode,
    Issue,
    Limit,
    MemoryBlock,
    MemoryMap,
    PllField,
    PllInfo,
    PllParams,
    PllSpread,
    RegisterStep,
    State,
} from '../shared/types';
import { pllSettings } from '../shared/pll-params';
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
import { normalizeState } from './clock-model';
import { rateProblem } from './problems';
import { applyChipPresetDefaults, type GenLike } from './sim-defaults';
import { BadRequest } from './solver';

/** clk_sim stores the raw divider field: the clock is divided by field + 1. */
const DIV_OFFSET = 1;

/** A rate every PLL can make (Hz). */
export const PROBE_RATE = 1e9;

/** A simulator session for one chip, or the reason why there is none. */
export type OpenResult =
    { session: DriverSession; why?: undefined } | { session?: undefined; why: string };

/** One register write as the library lists it. */
export type RegWrite = Omit<RegisterStep, 'mask' | 'wait'>;

/** The simulator node that holds the setting of `node`. */
export const hwOf = (node: ClockNode): string => node.hw ?? node.id;
class DriverError extends Error {}

/** One loaded clk_sim library, addressed by the node ids of a chip description. */
export class DriverSession {
    readonly name: string;
    private shared: Map<string, Set<string>> | null = null;
    private indexed: Set<string> | null = null;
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

    /** The inputs a clock can select; empty if it has no selector. */
    inputs(name: string): string[] {
        const [status, inputs] = this.sim.getPossibleParents(this.id(name));
        const names = (status === CLK_SIM_OK ? inputs : []).map((id) => this.nameOf(id));
        return names.length > 1 ? names.filter((n) => n !== undefined) : [];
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
     * "block+offset" of the registers that show one of several clocks at a time, which a write
     * selects: what they hold depends on the clock that was looked at last. Changes registers.
     */
    indexedRegisters(): Set<string> {
        if (!this.indexed) {
            const indexed = new Set<string>();
            const shared = this.sharedRegisters();
            const blocks = this.memoryMap().blocks.map((b) => b.name);
            this.reset();
            // clocks with different settings, so that they can be told apart
            for (const name of this.sim.nodeNames()) {
                this.setRate(name, PROBE_RATE);
                this.setEnable(name, true);
            }
            for (const [key, clocks] of shared) {
                const at = key.lastIndexOf('+');
                const block = blocks.indexOf(key.slice(0, at));
                const seen = new Set<number>();
                for (const clock of clocks) {
                    this.getEnable(clock);
                    this.getRate(clock);
                    seen.add(this.readRegister(block, Number(key.slice(at + 1))));
                }
                if (seen.size > 1) {
                    indexed.add(key);
                }
            }
            this.indexed = indexed;
        }
        return this.indexed;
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
