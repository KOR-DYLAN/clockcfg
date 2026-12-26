/*
 * Types shared by the backend (Node) and the page (Chromium). Types only: no code is emitted,
 * so both builds can import this file.
 */

export type NodeType =
    'source' | 'mux' | 'divider' | 'multiplier' | 'out' | 'mulcond' | 'gate' | 'pll';

/** A setting of one node: a number, the selected mux input, or an on/off switch. */
export type Value = number | string | boolean;

/** Node id -> setting. */
export type State = Record<string, Value>;

export interface Limit {
    min?: number;
    max?: number;
}

/** One block of the clock tree. Which optional fields apply depends on `type`. */
export interface ClockNode {
    id: string;
    type: NodeType;
    label: string;
    /** Sheet id, filled in by the loader from the file the node is in. */
    sheet: string;
    /** Show tags at the users instead of wires (default: true for sources). */
    port?: boolean;
    /** Allowed output clock in Hz. */
    limit?: Limit;
    unit?: string;
    /** source: oscillator frequency in Hz. */
    freq?: number;
    /** mux: ids of the selectable inputs. */
    inputs?: string[];
    /** Every type with exactly one input. */
    in?: string;
    default?: Value;
    /** Allowed settings as a list (divider, multiplier). */
    values?: number[];
    /** Allowed settings as [min, max] (divider, multiplier, adjustable source). */
    range?: [number, number];
    /** mulcond: multiply by `factor` when this divider is not 1. */
    factor_from?: string;
    factor?: number;
    /**
     * Chipset driver node that holds this setting when it is not the node id: the input
     * selector of a driver clock that also divides is drawn as a mux of its own.
     */
    hw?: string;
    /** clk_summary rate when the PLL is off but the kernel still prints a configured rate. */
    summary_rate?: number;
}

export interface FieldMapping {
    /** Bit pattern, MSB first; "x" means don't care. */
    match: string;
    value: Value;
}

export interface RegisterField {
    name: string;
    node: string;
    /** [high, low] */
    bits: [number, number];
    map?: FieldMapping[];
}

export interface Register {
    id: string;
    name?: string;
    address?: string;
    reset?: number | string;
    fields: RegisterField[];
}

export interface Pll {
    id: string;
    label?: string;
    /** Input divider node. */
    m: string;
    /** Multiplier node. */
    n: string;
    /** Output divider nodes. */
    outputs: string[];
}

/** Nodes of one sheet drawn inside a named frame. */
export interface NodeGroup {
    id: string;
    label?: string;
    nodes: string[];
}

export interface Sheet {
    id: string;
    title: string;
}

export interface Position {
    x: number;
    y: number;
    port?: boolean;
}

/** Node id -> position on its sheet. */
export type Layout = Record<string, Position>;

export interface Chip {
    chip: string;
    title?: string;
    /**
     * Saved projects with a lower `state_version` are reopened with chip defaults instead of
     * their stored state (node set or defaults changed).
     */
    state_version?: number;
    /** `chips/defaults/<driver>/<preset>/` used at chipgen (informational). */
    defaults_preset?: string;
    driver?: string;
    flash?: { node: string; step: number };
    summary?: string[];
    sheets: Sheet[];
    nodes: ClockNode[];
    registers: Register[];
    plls: Pll[];
    groups: NodeGroup[];
    /** Default node positions. */
    layout: Layout;
}

export type EngineInfo = { kind: 'driver'; driver: string } | { kind: 'model'; warning: string };

export interface ChipPresetInfo {
    id: string;
    title?: string;
}

export interface ChipResponse extends Chip {
    default_state: State;
    /** Driver: node id -> clock limits the library knows. Not listed: unknown. */
    limits?: Record<string, Limit>;
    engine: EngineInfo;
    /** Default presets under `chips/defaults/<driver>/` (runtime selection). */
    presets: ChipPresetInfo[];
}

export interface PresetApplyResult {
    preset: string;
    state: State;
    changes: Change[];
}

/** A message attached to a node (empty id: not about one node). */
export interface Issue {
    id: string;
    msg: string;
    /** A rate in Hz that was probably meant, e.g. if Hz were entered for MHz. */
    suggest?: number;
}

export interface FieldOption {
    raw: number;
    pattern: string;
    label: string;
}

export interface FieldView {
    name: string;
    hi: number;
    lo: number;
    node: string;
    kind: 'map' | 'direct';
    options?: FieldOption[];
    /** Selected option, -1 if the node value has no encoding. */
    sel?: number;
    range?: [number, number];
    /** False when the node value cannot be encoded; the field then keeps its reset bits. */
    ok: boolean;
    raw: number;
}

export interface RegisterView {
    id: string;
    name: string;
    address: string;
    reset: number;
    value: number;
    fields: FieldView[];
}

/** Settings inside a PLL, by the names the library gives them. */
export type PllParams = Record<string, number>;

export interface PllField {
    name: string;
    /** Divider or multiplier, or part of the spread spectrum modulation. */
    group: 'ratio' | 'spread';
    value: number;
    /** Values it can hold, if known. */
    min?: number;
    max?: number;
}

/** Spread spectrum modulation: frequency in Hz, depth in ppm of the rate; 0: not set. */
export interface PllSpread {
    freq: number;
    depth: number;
}

export interface PllInfo {
    fields: PllField[];
    /** Output rate from the input `fin` and the ratio fields, e.g. `fin * m / (p * 2^s)`. */
    formula?: string;
    /** Set if the PLL can modulate its clock. */
    spread?: PllSpread & { on: boolean };
}

export interface PllResult {
    ok: boolean;
    /** Output rate with these settings, in Hz. */
    rate: number;
    /** All settings of the PLL, to be stored with the rate. */
    params: PllParams;
    error?: string;
}

/** One 32-bit register write. */
export interface RegisterStep {
    /** Simulator clock the write belongs to. */
    clock: string;
    block: string;
    register: string;
    /** Physical address on the chosen address map. */
    address: number;
    offset: number;
    value: number;
    /** The fields of `value` in words. */
    detail: string;
    /** Set if other clocks share the register: only these bits may change. */
    mask?: number;
    /** Time to wait before the next write, in us. */
    wait?: number;
    /** What the writes of this clock change, in words. */
    change?: string;
}

/** One block of clock registers. */
export interface MemoryBlock {
    name: string;
    title: string;
    /** Bytes. */
    size: number;
    /** Address in each address map. */
    bases: number[];
}

export interface MemoryMap {
    /** Names of the address maps. */
    paths: string[];
    blocks: MemoryBlock[];
}

/** A 32 bit word: address (or offset in a block) and value. */
export type Word = [address: number, value: number];

export interface MemoryExport {
    map: MemoryMap;
    /** For every block of the map its registers, by offset. All other words are 0. */
    registers: Word[][];
    notes: string[];
}

export interface MemoryImport {
    ok: boolean;
    error?: string;
    /** Index of the address map the addresses belong to. */
    path: number;
    /** Words inside the clock registers, by block, and the ones elsewhere. */
    used: { block: string; words: number; size: number }[];
    ignored: number;
    /** The settings after the import. */
    state: State;
    changes: Change[];
    notes: string[];
}

export interface RegisterSequence {
    ok: boolean;
    /** The one clock that is set; not for a change of the whole configuration. */
    clock?: string;
    /** Rate of the clock afterwards, in Hz. */
    rate?: number;
    /** Names of the address maps; the request takes an index. */
    paths: string[];
    steps: RegisterStep[];
    notes: string[];
    error?: string;
}

export interface EvalResult {
    /** Driver: PLL id -> its inner settings. All zeros if the PLL is off and was never set. */
    pll?: Record<string, PllInfo>;
    /** Node id -> output clock in Hz. */
    freq: Record<string, number>;
    /** Driver: library get_rate before gated-off masking (clk_summary style). */
    freq_hw?: Record<string, number>;
    errors: Issue[];
    /** Set when the chip description itself cannot be evaluated. */
    fatal?: string;
    registers: RegisterView[];
    choices: Record<string, (string | number)[]>;
    flash_ws?: number;
    engine?: 'model' | 'driver';
    driver?: string;
    driver_warning?: string;
    notes?: Issue[];
}

export interface DecodeResult {
    changes: State;
    errors: { field: string; msg: string }[];
}

export interface Change {
    id: string;
    from: Value | null;
    to: Value;
}

export interface TargetResult {
    node: string;
    target: number;
    actual: number;
    error: number;
}

export interface Solution {
    state: State;
    freq: Record<string, number>;
    changes: Change[];
    /** Running clocks besides the targets and their inputs that get another rate. */
    affected: string[];
    targets: TargetResult[];
    error: number;
}

export interface SolveResult {
    solutions: Solution[];
    exact: boolean;
    tolerance: number | null;
    truncated: boolean;
}

export interface RateResult {
    engine: 'model' | 'driver';
    driver?: string;
    driver_warning?: string;
    ok: boolean;
    rate: number;
    error?: string;
    /** See `Issue`. */
    suggest?: number;
    /** The clock that was set instead, because the node only passes it on. */
    via?: string;
    /** The clock really runs with this rate (its gate may be off). */
    runs?: boolean;
    /** Settings that change, and other running clocks that get another rate. */
    changes?: Change[];
    affected?: string[];
    /** Errors that the new settings cause. */
    errors?: Issue[];
    /** Only with `commit`. */
    state?: State;
}

export interface ProjectInfo {
    name: string;
    chip: string;
    /** Seconds since the epoch. */
    modified: number;
}

export interface Project {
    name: string;
    chip: string;
    state: State;
    warnings: Issue[];
    /** Autosave only: the project that was open. */
    project?: string;
}

export interface SaveResult {
    ok: boolean;
    warnings?: Issue[];
}

export interface Response<T = unknown> {
    status: number;
    body: T;
}
