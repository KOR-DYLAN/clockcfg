/*
 * Clock tree evaluation core. Pure functions: no I/O.
 */
import { parseParamKey } from '../shared/pll-params';
import type {
    Chip,
    ClockNode,
    DecodeResult,
    EvalResult,
    FieldView,
    Issue,
    RegisterField,
    RegisterView,
    State,
    Value,
} from '../shared/types';

const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

const nodeMap = (chip: Chip): Map<string, ClockNode> => new Map(chip.nodes.map((n) => [n.id, n]));

/** Number for a message: at most 6 significant digits. */
const short = (x: number): string => String(Number(x.toPrecision(6)));

function formatHz(hz: number): string {
    if (hz >= 1e6) {
        return `${short(hz / 1e6)} MHz`;
    }
    if (hz >= 1e3) {
        return `${short(hz / 1e3)} kHz`;
    }
    return `${short(hz)} Hz`;
}

/** A node's output must stay inside its "limit". An off clock (0 Hz) is not checked. */
function checkLimit(node: ClockNode, out: number, errors: Issue[]): void {
    const limit = node.limit;
    if (!limit || !(out > 0)) {
        return;
    }
    if (limit.max !== undefined && out > limit.max + 1e-6) {
        errors.push({ id: node.id, msg: `${formatHz(out)} exceeds max ${formatHz(limit.max)}` });
    }
    if (limit.min !== undefined && out < limit.min - 1e-6) {
        errors.push({ id: node.id, msg: `${formatHz(out)} below min ${formatHz(limit.min)}` });
    }
}

export function defaultState(chip: Chip): State {
    const state: State = {};
    for (const n of chip.nodes) {
        if (n.type === 'source' && n.freq !== undefined) {
            state[n.id] = n.freq;
        } else if (n.default !== undefined) {
            state[n.id] = n.default;
        }
    }
    return state;
}

/**
 * Make an externally supplied state (e.g. a saved project) safe to use with this chip.
 * Only the type is checked; out-of-range values are kept so that evaluate() reports them.
 */
export function normalizeState(chip: Chip, state: unknown): { state: State; warnings: Issue[] } {
    const out = defaultState(chip);
    const warnings: Issue[] = [];
    const warn = (id: string, msg: string): void => {
        warnings.push({ id, msg });
    };

    if (!state || typeof state !== 'object' || Array.isArray(state)) {
        warn('', 'state is not an object; defaults used');
        return { state: out, warnings };
    }

    const nodes = nodeMap(chip);
    for (const [id, v] of Object.entries(state)) {
        const node = nodes.get(id);
        const param = node ? undefined : parseParamKey(id);
        if (param && nodes.get(param.pll)?.type === 'pll') {
            // only the library knows the names and limits
            if (Number.isSafeInteger(v)) {
                out[id] = v as number;
            } else {
                warn(id, 'not a whole number, ignored');
            }
        } else if (!node) {
            warn(id, 'unknown node, ignored');
        } else if (!Object.hasOwn(out, id)) {
            warn(id, 'node has no setting, ignored');
        } else if (node.type === 'mux') {
            if (node.inputs!.includes(v as string)) {
                out[id] = v as string;
            } else {
                warn(id, 'invalid selection, default used');
            }
        } else if (node.type === 'gate') {
            if (typeof v === 'boolean') {
                out[id] = v;
            } else {
                warn(id, 'not true/false, default used');
            }
        } else if (isNumber(v)) {
            out[id] = v;
        } else {
            warn(id, 'not a number, default used');
        }
    }
    return { state: out, warnings };
}

/* ---- registers ------------------------------------------------------------------------------ */
/*
 * A field maps one node value to a bit range of a register. Two encodings:
 *   direct: raw == node value
 *   map   : [{ match: "0xxx", value: v }]; pattern is MSB first, x = don't care
 * Arithmetic is used instead of bit operators so that bit 31 stays unsigned.
 */

interface FieldBits {
    hi: number;
    lo: number;
    width: number;
    mask: number;
}

function fieldBits(field: RegisterField): FieldBits {
    const [hi, lo] = field.bits;
    const width = hi - lo + 1;
    if (width < 1 || hi > 31) {
        throw new Error('bad bit range in field ' + (field.name || '?'));
    }
    return { hi, lo, width, mask: 2 ** width - 1 };
}

function checkPattern(field: RegisterField, bits: FieldBits, pattern: string): void {
    if (pattern.length !== bits.width) {
        throw new Error('pattern width mismatch in field ' + (field.name || '?'));
    }
}

function patternMatches(pattern: string, raw: number): boolean {
    for (let bit = 0; bit < pattern.length; bit++) {
        const expected = pattern[pattern.length - 1 - bit];
        if (expected === 'x' || expected === 'X') {
            continue;
        }
        if (Number(expected) !== Math.floor(raw / 2 ** bit) % 2) {
            return false;
        }
    }
    return true;
}

/** Don't-care bits are written as 0. */
const encodePattern = (pattern: string): number => parseInt(pattern.replace(/[xX]/g, '0'), 2);

function valueLabel(node: ClockNode, value: Value): string {
    if (typeof value === 'string') {
        return value;
    }
    if (node.type === 'divider') {
        return '/' + String(value);
    }
    if (node.type === 'multiplier') {
        return 'x' + String(value);
    }
    return String(value);
}

/** Encode one field from the node value `value`. */
function viewField(field: RegisterField, node: ClockNode, value: Value | undefined): FieldView {
    const bits = fieldBits(field);
    const view: FieldView = {
        name: field.name,
        hi: bits.hi,
        lo: bits.lo,
        node: field.node,
        kind: field.map ? 'map' : 'direct',
        ok: false,
        raw: 0,
    };

    if (field.map) {
        let selected = -1;
        view.options = field.map.map((mapping, i) => {
            checkPattern(field, bits, mapping.match);
            const encoded = encodePattern(mapping.match);
            if (selected < 0 && mapping.value === value) {
                selected = i;
                view.raw = encoded;
                view.ok = true;
            }
            return { raw: encoded, pattern: mapping.match, label: valueLabel(node, mapping.value) };
        });
        view.sel = selected;
    } else {
        if (isNumber(value) && Number.isInteger(value) && value >= 0 && value <= bits.mask) {
            view.raw = value;
            view.ok = true;
        }
        if (node.range) {
            view.range = node.range;
        }
    }
    return view;
}

function buildRegisters(chip: Chip, effective: State): RegisterView[] {
    const nodes = nodeMap(chip);
    return (chip.registers || []).map((register) => {
        const reset = Number(register.reset || 0);
        let value = reset;

        const fields = register.fields.map((field) => {
            const view = viewField(field, nodes.get(field.node)!, effective[field.node]);
            // invalid values leave the reset bits
            if (view.ok) {
                const unit = 2 ** view.lo;
                const size = 2 ** (view.hi - view.lo + 1);
                const old = Math.floor(value / unit) % size;
                value += (view.raw - old) * unit;
            }
            return view;
        });

        return {
            id: register.id,
            name: register.name || register.id,
            address: register.address || '',
            reset,
            value: value >>> 0,
            fields,
        };
    });
}

/** Turn a raw register value into node settings. */
export function decodeRegister(chip: Chip, registerId: string, value: number): DecodeResult {
    const register = (chip.registers || []).find((r) => r.id === registerId);
    if (!register) {
        throw new Error('unknown register: ' + registerId);
    }

    const result: DecodeResult = { changes: {}, errors: [] };
    for (const field of register.fields) {
        const bits = fieldBits(field);
        const raw = Math.floor(value / 2 ** bits.lo) % (bits.mask + 1);
        if (!field.map) {
            result.changes[field.node] = raw;
            continue;
        }

        const mapping = field.map.find((m) => {
            checkPattern(field, bits, m.match);
            return patternMatches(m.match, raw);
        });
        if (mapping) {
            result.changes[field.node] = mapping.value;
        } else {
            result.errors.push({ field: field.name, msg: 'reserved encoding ' + raw });
        }
    }
    return result;
}

/* ---- evaluation ----------------------------------------------------------------------------- */

/** Range and allowed-value checks on the settings themselves. */
function checkSettings(chip: Chip, state: State, errors: Issue[]): void {
    for (const n of chip.nodes) {
        const v = state[n.id];
        if (!isNumber(v)) {
            continue;
        }
        if (n.range && (v < n.range[0] || v > n.range[1])) {
            const [min, max] = n.range;
            errors.push({ id: n.id, msg: `value ${short(v)} out of range [${min}, ${max}]` });
        }
        if (n.values && !n.values.includes(v)) {
            errors.push({ id: n.id, msg: 'value not allowed' });
        }
    }
}

/** Selectable values of muxes, dividers and multipliers. */
function choicesOf(chip: Chip): EvalResult['choices'] {
    const choices: EvalResult['choices'] = {};
    for (const n of chip.nodes) {
        let list: (string | number)[] | undefined;
        if (n.type === 'mux') {
            list = n.inputs;
        } else if (n.type === 'divider' || n.type === 'multiplier') {
            list = n.values;
        }
        if (list && list.length) {
            choices[n.id] = list;
        }
    }
    return choices;
}

/** Everything in a result that does not depend on how the rates were obtained. */
function assemble(
    chip: Chip,
    state: State,
    freq: Map<string, number>,
    errors: Issue[],
    fatal: string,
): EvalResult {
    checkSettings(chip, state, errors);

    const result: EvalResult = {
        ...(fatal && { fatal }),
        freq: Object.fromEntries(freq),
        errors,
        registers: [],
        choices: choicesOf(chip),
    };
    try {
        result.registers = buildRegisters(chip, { ...defaultState(chip), ...state });
    } catch (e) {
        result.fatal = (e as Error).message;
    }

    // Flash wait states: one WS per `step` Hz of the node `node`.
    if (chip.flash && freq.has(chip.flash.node)) {
        const hclk = freq.get(chip.flash.node)!;
        result.flash_ws = hclk > 0 ? Math.floor((hclk - 1) / chip.flash.step) : 0;
    }
    return result;
}

export function evaluate(chip: Chip, state: State): EvalResult {
    const nodes = nodeMap(chip);
    const freq = new Map<string, number>();
    const visiting = new Set<string>();
    const errors: Issue[] = [];

    /** The numeric setting of a node, falling back to the chip description. */
    const setting = (n: ClockNode, fallback: 'freq' | 'default'): number => {
        const v = state[n.id];
        return typeof v === 'number' ? v : (n[fallback] as number);
    };

    const evalNode = (id: string): number => {
        const known = freq.get(id);
        if (known !== undefined) {
            return known;
        }
        const node = nodes.get(id);
        if (!node) {
            throw new Error('unknown node: ' + id);
        }
        if (visiting.has(id)) {
            throw new Error('cycle at node: ' + id);
        }
        visiting.add(id);

        const out = compute(node);
        checkLimit(node, out, errors);
        visiting.delete(id);
        freq.set(id, out);
        return out;
    };

    /** Output of one node; inputs are evaluated on demand. */
    const compute = (node: ClockNode): number => {
        const id = node.id;
        switch (node.type) {
            case 'source':
                return node.freq !== undefined ? setting(node, 'freq') : 0;

            case 'mux': {
                const v = state[id];
                const selected = (typeof v === 'string' ? v : node.default) as string;
                if (node.inputs!.includes(selected)) {
                    return evalNode(selected);
                }
                errors.push({ id, msg: 'invalid selection: ' + selected });
                return 0;
            }

            case 'divider': {
                const input = evalNode(node.in!);
                const divisor = setting(node, 'default');
                if (divisor > 0) {
                    return input / divisor;
                }
                errors.push({ id, msg: 'divider must be > 0' });
                return 0;
            }

            case 'multiplier':
                return evalNode(node.in!) * setting(node, 'default');

            // the set output rate while the reference runs; 0 Hz means the PLL is off
            case 'pll': {
                const input = evalNode(node.in!);
                const rate = setting(node, 'default');
                return input > 0 && rate > 0 ? rate : 0;
            }

            case 'out':
                return evalNode(node.in!);

            // passes the input when enabled, else 0 Hz
            case 'gate': {
                const input = evalNode(node.in!);
                const v = state[id];
                const on = typeof v === 'boolean' ? v : !!node.default;
                return on ? input : 0;
            }

            // x`factor` when that divider's value != 1
            case 'mulcond': {
                const input = evalNode(node.in!);
                const divisor = setting(nodes.get(node.factor_from!)!, 'default');
                return divisor !== 1 ? input * (node.factor ?? 2) : input;
            }

            default:
                throw new Error('unknown node type: ' + node.type);
        }
    };

    let fatal = '';
    try {
        for (const n of chip.nodes) {
            evalNode(n.id);
        }
    } catch (e) {
        fatal = (e as Error).message;
    }
    return assemble(chip, state, freq, errors, fatal);
}

/** Same result, with the frequencies coming from somewhere else (a chipset driver). */
export function evaluateFromRates(
    chip: Chip,
    state: State,
    freq: Map<string, number>,
    extraErrors: Issue[] = [],
): EvalResult {
    const errors = [...extraErrors];
    for (const n of chip.nodes) {
        const hz = freq.get(n.id);
        if (hz !== undefined) {
            checkLimit(n, hz, errors);
        }
    }
    return assemble(chip, state, freq, errors, '');
}
