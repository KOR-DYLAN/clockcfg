/*
 * Host side of the clk_sim chipset simulator interface (prebuilt/include/clk_sim.h):
 * loads libclk_sim_<target>.so / clk_sim_<target>.dll through clk_sim_addon.node.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ROOT } from './paths';

export const CLK_SIM_OK = 0;
/** The node does not have this control. */
export const CLK_SIM_NODE = -4;
export const CLK_SIM_NOTSUP = -14;
export const CLK_SIM_NO_NODE = 0xffffffff;
export const CLK_SIM_RATE_F_AUTO = 0;

/** Controls of a node. */
export const CLK_SIM_CAP_RATE = 1;
export const CLK_SIM_CAP_PARENT = 2;
export const CLK_SIM_CAP_DIV = 4;
export const CLK_SIM_CAP_ENABLE = 8;

/** The parameter takes part in the ratio of output to input. */
export const CLK_SIM_PARAM_F_RATIO = 1;
/** The parameter belongs to the spread spectrum modulation. */
export const CLK_SIM_PARAM_F_SPREAD = 2;

/** File names of the libraries, before and after the target. */
function libraryAffixes(platform: string): [prefix: string, ending: string] {
    if (platform === 'win32') {
        return ['clk_sim_', '.dll'];
    }
    return ['libclk_sim_', platform === 'darwin' ? '.dylib' : '.so'];
}

export function clkSimFileName(target: string, platform: string = process.platform): string {
    const [prefix, ending] = libraryAffixes(platform);
    return prefix + target.toLowerCase() + ending;
}

/** Node's names of this platform and CPU, e.g. "linux-x64", "linux-arm64", "win32-x64". */
export const CLK_SIM_PLATFORM = `${process.platform}-${process.arch}`;

/** A library only loads on the platform it was built for, so each one has its own directory. */
export const DEFAULT_PREBUILT_LIB_DIR = path.join(ROOT, 'prebuilt', 'lib', CLK_SIM_PLATFORM);

/** The addon in the repository or package, for a platform like CLK_SIM_PLATFORM. */
export const clkSimAddon = (platform: string): string =>
    `native/build-${platform}/Release/clk_sim_addon.node`;
export const DEFAULT_CLK_SIM_ADDON = path.join(ROOT, clkSimAddon(CLK_SIM_PLATFORM));

/** Targets with a library in `dir`. */
export function listClkSimTargets(
    dir: string = DEFAULT_PREBUILT_LIB_DIR,
    platform: string = process.platform,
): string[] {
    const [prefix, ending] = libraryAffixes(platform);
    const files = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
    return files
        .filter((f) => f.startsWith(prefix) && f.endsWith(ending))
        .map((f) => f.slice(prefix.length, -ending.length))
        .sort();
}

export type ClkSimResult<T> = [status: number, value: T];

export interface ClkSimVersion {
    vendorId: number;
    moduleId: number;
    swMajor: number;
    swMinor: number;
    swPatch: number;
}

export interface ClkSimNodeInfo {
    name: string;
    /** CLK_SIM_CAP_* bits. */
    caps: number;
    blockId: number;
    numParents: number;
    isReserved: number;
}

export interface ClkSimRateReq {
    rate: number;
    minRate?: number;
    maxRate?: number;
}

export interface ClkSimRateResp {
    rate: number;
    minRate: number;
    maxRate: number;
    bestParentId: number;
    bestParentRate: number;
}

/** A setting only this kind of node has; the library decides on names and order. */
export interface ClkSimParam {
    name: string;
    /** CLK_SIM_PARAM_F_* bits. */
    flags: number;
    value: number;
    /** Values it can hold; missing if the library does not tell. */
    min?: number;
    max?: number;
}

/** Spread spectrum modulation: frequency in Hz, depth in ppm of the rate. */
export interface ClkSimSpread {
    on: boolean;
    freq: number;
    depth: number;
}

/** 0: not known. */
export interface ClkSimRateRange {
    min: number;
    max: number;
}

export interface ClkSimSfrBlockInfo {
    alias: string;
    title: string;
    regMapName: string;
}

export interface ClkSimMmioPathInfo {
    name: string;
    alias: string | null;
}

export interface ClkSimRegWrite {
    nodeId: number;
    blockId: number;
    physAddr: number;
    offset: number;
    value: number;
    clockName: string;
    regName: string;
    detail: string;
}

interface ClkSimLibrary {
    handle: unknown;
    abi: number;
    expected: number;
    chipsetName: string;
}

interface ClkSimAddon {
    load(filePath: string, target: string): ClkSimLibrary;
    lock(): void;
    unlock(): void;
    init(handle: unknown): void;
    /** NOTSUP if the library is too old. */
    reset(handle: unknown): ClkSimResult<null>;
    deinit(handle: unknown): void;
    getVersion(handle: unknown): ClkSimResult<ClkSimVersion>;
    getNumNodes(handle: unknown): ClkSimResult<number>;
    getNodeInfo(handle: unknown, nodeId: number): ClkSimResult<ClkSimNodeInfo>;
    findNode(handle: unknown, name: string): ClkSimResult<number>;
    determineRate(
        handle: unknown,
        nodeId: number,
        flags: number,
        req: ClkSimRateReq,
    ): ClkSimResult<ClkSimRateResp>;
    setRate(handle: unknown, nodeId: number, rate: number, flags: number): ClkSimResult<null>;
    parentToRateFlags(handle: unknown, nodeId: number, parentId: number): ClkSimResult<number>;
    getRate(handle: unknown, nodeId: number): ClkSimResult<number>;
    setParent(handle: unknown, nodeId: number, parentId: number): ClkSimResult<null>;
    getParent(handle: unknown, nodeId: number): ClkSimResult<number>;
    getPossibleParents(handle: unknown, nodeId: number): ClkSimResult<number[]>;
    setEnable(handle: unknown, nodeId: number, enable: boolean): ClkSimResult<null>;
    getEnable(handle: unknown, nodeId: number): ClkSimResult<boolean>;
    getRateRange(handle: unknown, nodeId: number): ClkSimResult<ClkSimRateRange>;
    getParams(handle: unknown, nodeId: number): ClkSimResult<ClkSimParam[]>;
    setParams(handle: unknown, nodeId: number, values: number[]): ClkSimResult<null>;
    getRateFormula(handle: unknown, nodeId: number): string;
    getSpread(handle: unknown, nodeId: number): ClkSimResult<ClkSimSpread>;
    setSpread(handle: unknown, nodeId: number, freq: number, depth: number): ClkSimResult<null>;
    getSettleTime(handle: unknown, nodeId: number): ClkSimResult<number>;
    muxSetValue(handle: unknown, nodeId: number, value: number): ClkSimResult<null>;
    muxGetValue(handle: unknown, nodeId: number): ClkSimResult<number>;
    divSetValue(handle: unknown, nodeId: number, value: number): ClkSimResult<null>;
    divGetValue(handle: unknown, nodeId: number): ClkSimResult<number>;
    getSfrBlockInfo(handle: unknown, blockId: number): ClkSimResult<ClkSimSfrBlockInfo>;
    getMmioPathInfo(handle: unknown, pathId: number): ClkSimResult<ClkSimMmioPathInfo>;
    getSfrSize(handle: unknown, blockId: number): ClkSimResult<number>;
    getSfrBase(handle: unknown, blockId: number, pathId: number): ClkSimResult<number>;
    readSfr(handle: unknown, blockId: number, offset: number): ClkSimResult<number>;
    writeSfr(handle: unknown, blockId: number, offset: number, value: number): ClkSimResult<null>;
    setupClock(handle: unknown, nodeId: number, rate: number): ClkSimResult<number>;
    setupSourceThenLeaf(
        handle: unknown,
        sourceId: number,
        sourceRate: number,
        leafId: number,
        leafRate: number,
    ): ClkSimResult<null>;
    dumpNodeRegs(handle: unknown, nodeId: number, pathId: number): ClkSimResult<ClkSimRegWrite[]>;
    statusString(handle: unknown, status: number): string;
}

export class ClkSimSession {
    readonly chipsetName: string;
    private readonly handle: unknown;
    private names: Map<string, number> | null = null;
    private blocks: [id: number, size: number][] | null = null;

    constructor(
        private readonly addon: ClkSimAddon,
        library: ClkSimLibrary,
    ) {
        this.handle = library.handle;
        this.chipsetName = library.chipsetName;
    }

    /**
     * Runs `body` while holding the process wide simulator lock. The library has one global
     * clock tree, so a whole configure-and-read sequence must not interleave with another.
     */
    exclusive<T>(body: () => T): T {
        this.addon.lock();
        try {
            return body();
        } finally {
            this.addon.unlock();
        }
    }

    /** Names of all nodes that have one. */
    nodeNames(): string[] {
        this.idOf('');
        return [...this.names!.keys()];
    }

    /** Node id of `name`, or undefined if the library has no such node. */
    idOf(name: string): number | undefined {
        if (!this.names) {
            const names = new Map<string, number>();
            const [status, count] = this.getNumNodes();
            for (let i = 0; status === CLK_SIM_OK && i < count; i++) {
                const [rc, info] = this.getNodeInfo(i);
                if (rc === CLK_SIM_OK && info.name) {
                    names.set(info.name, i);
                }
            }
            this.names = names;
        }
        return this.names.get(name);
    }

    init(): void {
        this.addon.init(this.handle);
    }

    /**
     * Back to the power-on state. An older library cannot do that itself: init() keeps the
     * registers, so they are cleared here (its register memory starts out as zeros).
     */
    reset(): void {
        this.init();
        if (this.addon.reset(this.handle)[0] === CLK_SIM_OK) {
            return;
        }
        for (const [block, size] of this.sfrBlocks()) {
            for (let offset = 0; offset < size; offset += 4) {
                this.writeSfr(block, offset, 0);
            }
        }
    }

    sfrBlocks(): [id: number, size: number][] {
        if (!this.blocks) {
            this.blocks = [];
            for (let id = 0; ; id++) {
                const [status, size] = this.getSfrSize(id);
                if (status !== CLK_SIM_OK) {
                    break;
                }
                this.blocks.push([id, size]);
            }
        }
        return this.blocks;
    }

    deinit(): void {
        this.addon.deinit(this.handle);
    }

    getVersion() {
        return this.addon.getVersion(this.handle);
    }

    getNumNodes() {
        return this.addon.getNumNodes(this.handle);
    }

    getNodeInfo(nodeId: number) {
        return this.addon.getNodeInfo(this.handle, nodeId);
    }

    findNode(name: string) {
        return this.addon.findNode(this.handle, name);
    }

    determineRate(nodeId: number, req: ClkSimRateReq, flags = CLK_SIM_RATE_F_AUTO) {
        return this.addon.determineRate(this.handle, nodeId, flags, req);
    }

    setRate(nodeId: number, rate: number, flags = CLK_SIM_RATE_F_AUTO) {
        return this.addon.setRate(this.handle, nodeId, rate, flags);
    }

    parentToRateFlags(nodeId: number, parentId: number) {
        return this.addon.parentToRateFlags(this.handle, nodeId, parentId);
    }

    getRate(nodeId: number) {
        return this.addon.getRate(this.handle, nodeId);
    }

    setParent(nodeId: number, parentId: number) {
        return this.addon.setParent(this.handle, nodeId, parentId);
    }

    getParent(nodeId: number) {
        return this.addon.getParent(this.handle, nodeId);
    }

    /**
     * The input a clock really runs from. For some composite clocks getParent() names the
     * source also when the clock runs from the divider behind it; the rate tells them apart.
     * `expected` is preferred when the rate fits more than one input.
     */
    getSource(nodeId: number, expected?: number): ClkSimResult<number> {
        const [status, parent] = this.getParent(nodeId);
        if (status !== CLK_SIM_OK || parent === expected) {
            const fits = status !== CLK_SIM_OK || this.runsFrom(nodeId, parent);
            if (fits) {
                return [status, parent];
            }
        }
        const [, inputs] = this.getPossibleParents(nodeId);
        const behind = inputs.filter((i) => {
            const [rc, input] = this.getParent(i);
            return i !== parent && rc === CLK_SIM_OK && input === parent;
        });
        const candidates = [parent, ...behind];
        if (expected !== undefined && candidates.includes(expected)) {
            candidates.unshift(expected);
        }
        return [status, candidates.find((i) => this.runsFrom(nodeId, i)) ?? parent];
    }

    /** The rate of a clock is the rate of `input` through its divider (rounded down). */
    private runsFrom(nodeId: number, input: number): boolean {
        const [, rate] = this.getRate(nodeId);
        const [, inputRate] = this.getRate(input);
        const [status, raw] = this.divGetValue(nodeId);
        const divisor = status === CLK_SIM_OK ? raw + 1 : 1;
        return Math.abs(rate * divisor - inputRate) <= divisor;
    }

    getPossibleParents(nodeId: number) {
        return this.addon.getPossibleParents(this.handle, nodeId);
    }

    setEnable(nodeId: number, enable: boolean) {
        return this.addon.setEnable(this.handle, nodeId, enable);
    }

    getEnable(nodeId: number) {
        return this.addon.getEnable(this.handle, nodeId);
    }

    getRateRange(nodeId: number) {
        return this.addon.getRateRange(this.handle, nodeId);
    }

    /** The parameters of a node; none is not an error. */
    getParams(nodeId: number) {
        return this.addon.getParams(this.handle, nodeId);
    }

    /** Changes the named parameters and keeps the others. */
    setParams(nodeId: number, changes: Record<string, number>): number {
        const [status, params] = this.getParams(nodeId);
        if (status !== CLK_SIM_OK) {
            return status;
        }
        if (Object.keys(changes).some((name) => !params.some((p) => p.name === name))) {
            return CLK_SIM_NODE;
        }
        const values = params.map((p) => changes[p.name] ?? p.value);
        return this.addon.setParams(this.handle, nodeId, values)[0];
    }

    /** How the parameters make the rate, see clk_sim.h; empty if not known. */
    getRateFormula(nodeId: number): string {
        return this.addon.getRateFormula(this.handle, nodeId);
    }

    getSpread(nodeId: number) {
        return this.addon.getSpread(this.handle, nodeId);
    }

    /** The nearest modulation the node can make; it stays on or off. */
    setSpread(nodeId: number, freq: number, depth: number): number {
        return this.addon.setSpread(this.handle, nodeId, freq, depth)[0];
    }

    /** Time (us) until the clock is stable after its registers were written. */
    getSettleTime(nodeId: number) {
        return this.addon.getSettleTime(this.handle, nodeId);
    }

    muxSetValue(nodeId: number, value: number) {
        return this.addon.muxSetValue(this.handle, nodeId, value);
    }

    muxGetValue(nodeId: number) {
        return this.addon.muxGetValue(this.handle, nodeId);
    }

    divSetValue(nodeId: number, value: number) {
        return this.addon.divSetValue(this.handle, nodeId, value);
    }

    divGetValue(nodeId: number) {
        return this.addon.divGetValue(this.handle, nodeId);
    }

    getSfrBlockInfo(blockId: number) {
        return this.addon.getSfrBlockInfo(this.handle, blockId);
    }

    getMmioPathInfo(pathId: number) {
        return this.addon.getMmioPathInfo(this.handle, pathId);
    }

    getSfrSize(blockId: number) {
        return this.addon.getSfrSize(this.handle, blockId);
    }

    /** Address of a block in an address map. */
    getSfrBase(blockId: number, pathId: number) {
        return this.addon.getSfrBase(this.handle, blockId, pathId);
    }

    readSfr(blockId: number, offset: number) {
        return this.addon.readSfr(this.handle, blockId, offset);
    }

    writeSfr(blockId: number, offset: number, value: number) {
        return this.addon.writeSfr(this.handle, blockId, offset, value);
    }

    setupClock(nodeId: number, rate: number) {
        return this.addon.setupClock(this.handle, nodeId, rate);
    }

    setupSourceThenLeaf(sourceId: number, sourceRate: number, leafId: number, leafRate: number) {
        return this.addon.setupSourceThenLeaf(this.handle, sourceId, sourceRate, leafId, leafRate);
    }

    dumpNodeRegs(nodeId: number, pathId = 0) {
        return this.addon.dumpNodeRegs(this.handle, nodeId, pathId);
    }

    statusString(status: number): string {
        return this.addon.statusString(this.handle, status);
    }
}

export type ClkSimOpenResult =
    { session: ClkSimSession; why?: undefined } | { session?: undefined; why: string };

/** Finds clk_sim libraries in one directory; one initialised session per library. */
export class ClkSimStore {
    private readonly sessions = new Map<string, ClkSimSession>();
    private addon: ClkSimAddon | null = null;

    constructor(
        private readonly dir: string = DEFAULT_PREBUILT_LIB_DIR,
        private readonly addonPath: string = DEFAULT_CLK_SIM_ADDON,
    ) {}

    fileFor(target: string): string {
        return path.join(this.dir, clkSimFileName(target));
    }

    open(target: string): ClkSimOpenResult {
        const key = target.toLowerCase();
        try {
            if (!this.sessions.has(key)) {
                const why = this.load(key);
                if (why) {
                    return { why };
                }
            }
            return { session: this.sessions.get(key)! };
        } catch (e) {
            return { why: (e as Error).message };
        }
    }

    private load(target: string): string {
        const file = this.fileFor(target);
        if (!fs.existsSync(file)) {
            return `clk_sim library '${target}' for ${CLK_SIM_PLATFORM} not found (expected ${file})`;
        }
        if (!this.addon) {
            try {
                this.addon = require(this.addonPath) as ClkSimAddon;
            } catch (e) {
                const error = e as NodeJS.ErrnoException;
                return `clk_sim addon not built (npm run build): ${error.code || error.message}`;
            }
        }

        const base = path.basename(file);
        let library: ClkSimLibrary;
        try {
            library = this.addon.load(file, target);
        } catch (e) {
            return `${base}: cannot load (${(e as Error).message})`;
        }
        if (library.abi !== library.expected) {
            return `${base}: built for clk_sim ABI ${library.abi}, clockcfg uses ${library.expected}`;
        }
        const session = new ClkSimSession(this.addon, library);
        session.exclusive(() => session.init());
        this.sessions.set(target, session);
        return '';
    }
}
