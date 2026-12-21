/*
 * Host side of the chipset driver interface (include/clkdrv/clkdrv.h): loads a driver library
 * through the native addon and turns the node settings of a chip into driver calls.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Chip, ClockNode, EvalResult, Issue, Pll, State, Value } from '../shared/types';
import { evaluateFromRates, normalizeState } from './clock-model';
import { ROOT } from './paths';
import { BadRequest } from './solver';

const OK = 0;
const EINVAL = -1;

const STATUS: Record<number, string> = {
    0: 'OK',
    [-1]: 'EINVAL (invalid argument)',
    [-2]: 'ENOENT (unknown clock)',
    [-3]: 'ENOTSUP (not supported for this clock)',
    [-4]: 'ERANGE (out of range)',
    [-5]: 'ENOMEM (out of memory or buffer too small)',
    [-6]: 'EIO (driver error)',
};

export const EXT =
    process.platform === 'win32' ? '.dll' : process.platform === 'darwin' ? '.dylib' : '.so';

export const DEFAULT_ADDON = path.join(ROOT, 'native', 'build', 'Release', 'clkdrv_addon.node');

export interface PllConfig {
    m: number;
    n: number;
    frac: number;
    fracDiv: number;
    outDiv: number[];
}

export interface RateRequest {
    rate: number;
    min: number;
    max: number;
}

/** Every driver operation returns [status, value]. */
export type Result<T> = [status: number, value: T];

/** A loaded driver library, as the addon reports it. */
interface Library {
    handle: unknown;
    abi: number;
    expected: number;
    name: string;
}

/** Functions exported by native/clkdrv_addon.c. */
interface Addon {
    load(file: string): Library;
    create(handle: unknown): Result<unknown>;
    lastError(ctx: unknown): string;
    setRate(ctx: unknown, id: string, hz: number): Result<null>;
    getRate(ctx: unknown, id: string): Result<number>;
    determineRate(ctx: unknown, id: string, request: RateRequest): Result<number>;
    gateEnable(ctx: unknown, id: string): Result<null>;
    gateDisable(ctx: unknown, id: string): Result<null>;
    setMux(ctx: unknown, id: string, parent: string): Result<null>;
    getMux(ctx: unknown, id: string): Result<string>;
    setDiv(ctx: unknown, id: string, div: number): Result<null>;
    getDiv(ctx: unknown, id: string): Result<number>;
    setPll(ctx: unknown, id: string, config: PllConfig): Result<null>;
    getPll(ctx: unknown, id: string): Result<PllConfig>;
}

/** One driver context. */
export class DriverSession {
    readonly name: string;
    private readonly ctx: unknown;

    constructor(
        private readonly addon: Addon,
        library: Library,
    ) {
        const [status, ctx] = addon.create(library.handle);
        if (status !== OK) {
            const reason = STATUS[status] || status;
            throw new Error(`${library.name}: create() failed: ${reason}`);
        }
        this.ctx = ctx;
        this.name = library.name;
    }

    setRate(id: string, hz: number) {
        return this.addon.setRate(this.ctx, id, hz);
    }

    getRate(id: string) {
        return this.addon.getRate(this.ctx, id);
    }

    determineRate(id: string, request: RateRequest) {
        return this.addon.determineRate(this.ctx, id, request);
    }

    gateEnable(id: string) {
        return this.addon.gateEnable(this.ctx, id);
    }

    gateDisable(id: string) {
        return this.addon.gateDisable(this.ctx, id);
    }

    setMux(id: string, parent: string) {
        return this.addon.setMux(this.ctx, id, parent);
    }

    getMux(id: string) {
        return this.addon.getMux(this.ctx, id);
    }

    setDiv(id: string, div: number) {
        return this.addon.setDiv(this.ctx, id, div);
    }

    getDiv(id: string) {
        return this.addon.getDiv(this.ctx, id);
    }

    setPll(id: string, config: PllConfig) {
        return this.addon.setPll(this.ctx, id, config);
    }

    getPll(id: string) {
        return this.addon.getPll(this.ctx, id);
    }

    /** Status text, followed by the driver's own explanation if it gave one. */
    describe(status: number): string {
        const detail = this.addon.lastError(this.ctx);
        return (STATUS[status] || 'unknown status') + (detail ? ': ' + detail : '');
    }
}

/** Either a session, or the reason why there is none. */
export type OpenResult =
    { session: DriverSession; why?: undefined } | { session?: undefined; why: string };

/** Finds driver libraries (clkdrv_<name>.so / .dylib / .dll) in one directory. */
export class DriverStore {
    private readonly libraries = new Map<string, Library>();
    private addon: Addon | null = null;

    constructor(
        private readonly dir: string,
        private readonly addonPath: string = DEFAULT_ADDON,
    ) {}

    fileFor(name: string): string {
        return path.join(this.dir, `clkdrv_${name}${EXT}`);
    }

    open(name: string): OpenResult {
        try {
            if (!this.libraries.has(name)) {
                const why = this.load(name);
                if (why) {
                    return { why };
                }
            }
            return { session: new DriverSession(this.addon!, this.libraries.get(name)!) };
        } catch (e) {
            return { why: (e as Error).message };
        }
    }

    /** Loads the library of `name`; returns why it could not, or '' on success. */
    private load(name: string): string {
        const file = this.fileFor(name);
        if (!fs.existsSync(file)) {
            return `driver '${name}' not found (expected ${file})`;
        }
        if (!this.addon) {
            try {
                this.addon = require(this.addonPath) as Addon;
            } catch (e) {
                const error = e as NodeJS.ErrnoException;
                return `driver addon not built (npm run build): ${error.code || error.message}`;
            }
        }

        const base = path.basename(file);
        let library: Library;
        try {
            library = this.addon.load(file);
        } catch (e) {
            return `${base}: cannot load (${(e as Error).message})`;
        }
        if (library.abi !== library.expected) {
            const { abi, expected } = library;
            return `${base}: built for driver ABI ${abi}, clockcfg uses ${expected}`;
        }
        this.libraries.set(name, library);
        return '';
    }
}

/* ---- chip description -> driver calls ------------------------------------------------------- */

interface Plan {
    nodes: Map<string, ClockNode>;
    plls: Pll[];
    /** Nodes that are configured through set_pll(), not one by one. */
    inPll: Set<string>;
}

function makePlan(chip: Chip): Plan {
    const nodes = new Map(chip.nodes.map((n) => [n.id, n]));
    const plls = chip.plls || [];
    const inPll = new Set(plls.flatMap((pll) => [pll.m, pll.n, ...pll.outputs]));
    return { nodes, plls, inPll };
}

const asNumber = (v: Value | undefined, fallback: number): number =>
    typeof v === 'number' ? v : fallback;

/**
 * Apply all settings to the session. A failure becomes an error on the node; "EINVAL" is left to
 * the generic check when the chip description already lists the allowed values.
 *
 * The order is oscillators, PLLs, muxes, dividers, gates. Drivers must not depend on it.
 */
function applyState(
    chip: Chip,
    plan: Plan,
    session: DriverSession,
    effective: State,
    errors: Issue[],
): void {
    const report = (id: string, operation: string, status: number): void => {
        const node = plan.nodes.get(id)!;
        if (status === EINVAL && (node.values || node.range)) {
            return;
        }
        errors.push({ id, msg: `driver ${operation}: ${session.describe(status)}` });
    };

    // oscillators
    for (const n of chip.nodes) {
        if (n.type !== 'source' || !n.range || effective[n.id] === undefined) {
            continue;
        }
        const hz = asNumber(effective[n.id], 0);
        if (hz > 0) {
            const [status] = session.setRate(n.id, Math.round(hz));
            if (status !== OK) {
                report(n.id, 'set_rate', status);
            }
        }
    }

    // PLLs
    for (const pll of plan.plls) {
        const value = (id: string): number => Math.trunc(asNumber(effective[id], 0));
        const [status] = session.setPll(pll.id, {
            m: value(pll.m),
            n: value(pll.n),
            frac: 0,
            fracDiv: 0,
            outDiv: pll.outputs.map(value),
        });
        if (status !== OK) {
            const msg = `driver set_pll(${pll.id}): ${session.describe(status)}`;
            errors.push({ id: pll.m, msg });
        }
    }

    // muxes
    for (const n of chip.nodes) {
        const selected = effective[n.id];
        if (n.type !== 'mux' || typeof selected !== 'string') {
            continue;
        }
        const [status] = session.setMux(n.id, selected);
        if (status !== OK) {
            report(n.id, 'set_mux', status);
        }
    }

    // dividers
    for (const n of chip.nodes) {
        if (plan.inPll.has(n.id)) {
            continue;
        }
        if (n.type === 'divider' && effective[n.id] !== undefined) {
            const div = asNumber(effective[n.id], 0);
            if (!(div >= 1) || !Number.isInteger(div) || div > 0xffffffff) {
                errors.push({ id: n.id, msg: 'divider value must be a positive integer' });
                continue;
            }
            const [status] = session.setDiv(n.id, div);
            if (status !== OK) {
                report(n.id, 'set_div', status);
            }
        } else if (n.type === 'multiplier') {
            errors.push({
                id: n.id,
                msg: "this multiplier has no driver operation; add it to a PLL group ('plls' in the chip description)",
            });
        }
    }

    // gates
    for (const n of chip.nodes) {
        if (n.type !== 'gate') {
            continue;
        }
        const v = effective[n.id];
        const on = typeof v === 'boolean' ? v : !!n.default;
        const [status] = on ? session.gateEnable(n.id) : session.gateDisable(n.id);
        if (status !== OK) {
            report(n.id, on ? 'gate_enable' : 'gate_disable', status);
        }
    }
}

/** Read the settings back. Nodes the driver cannot report keep the value in `effective`. */
function readBack(chip: Chip, plan: Plan, session: DriverSession, effective: State): State {
    const out: State = { ...effective };
    const take = (id: string, [status, value]: Result<Value>): void => {
        if (status === OK) {
            out[id] = value;
        }
    };

    for (const n of chip.nodes) {
        if (n.type === 'mux') {
            take(n.id, session.getMux(n.id));
        } else if (n.type === 'divider' && !plan.inPll.has(n.id)) {
            take(n.id, session.getDiv(n.id));
        } else if (n.type === 'source' && n.range) {
            take(n.id, session.getRate(n.id));
        }
    }

    for (const pll of plan.plls) {
        const [status, config] = session.getPll(pll.id);
        if (status !== OK) {
            continue;
        }
        out[pll.m] = config.m;
        out[pll.n] = config.n;
        pll.outputs.forEach((id, i) => {
            if (config.outDiv[i]) {
                out[id] = config.outDiv[i];
            }
        });
    }
    return out;
}

/** The driver may round or change a value: tell the user. */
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
        const msg = `the driver uses ${JSON.stringify(got)} instead of ${JSON.stringify(want)}`;
        notes.push({ id, msg });
    }
    return notes;
}

/** Same result as evaluate(), but the rates come from the driver. */
export function evaluateWithDriver(chip: Chip, session: DriverSession, state: unknown): EvalResult {
    const plan = makePlan(chip);
    const effective = normalizeState(chip, state).state;
    const errors: Issue[] = [];
    const freq = new Map<string, number>();

    applyState(chip, plan, session, effective, errors);
    for (const n of chip.nodes) {
        const [status, hz] = session.getRate(n.id);
        if (status !== OK) {
            errors.push({ id: n.id, msg: 'driver get_rate: ' + session.describe(status) });
        }
        freq.set(n.id, status === OK ? hz : 0);
    }

    const notes = differences(effective, readBack(chip, plan, session, effective));
    return {
        ...evaluateFromRates(chip, effective, freq, errors),
        engine: 'driver',
        driver: session.name,
        notes,
    };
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
    const plan = makePlan(chip);
    if (!plan.nodes.has(node)) {
        throw new BadRequest('unknown node: ' + node);
    }
    const effective = normalizeState(chip, state).state;
    applyState(chip, plan, session, effective, []);

    const failed = (error: string): DriverRate => ({ ok: false, rate: 0, error });

    if (!commit) {
        const [status, hz] = session.determineRate(node, { rate, min: 0, max: 0 });
        if (status !== OK) {
            return failed('determine_rate: ' + session.describe(status));
        }
        return { ok: true, rate: hz };
    }

    const [setStatus] = session.setRate(node, rate);
    if (setStatus !== OK) {
        return failed('set_rate: ' + session.describe(setStatus));
    }
    const [getStatus, hz] = session.getRate(node);
    if (getStatus !== OK) {
        return failed('get_rate failed after set_rate');
    }
    return { ok: true, rate: hz, state: readBack(chip, plan, session, effective) };
}
