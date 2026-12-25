/*
 * Target frequency solver: searches the clock graph for settings that reach the targets.
 */
import type {
    Chip,
    EvalResult,
    NodeType,
    SolveResult,
    Solution,
    State,
    Value,
} from '../shared/types';
import { defaultState, evaluate, normalizeState } from './clock-model';

export class BadRequest extends Error {}

function bad(message: string): never {
    throw new BadRequest(message);
}

/** Ranges with more values than this are not enumerated. */
const MAX_DOMAIN = 100000;

/** Search steps before giving up. */
const BUDGET = 30000000;

/** A node with indices instead of ids, so the search runs on plain arrays. */
interface CompiledNode {
    id: string;
    type: NodeType;
    /** Index of the single input, -1 if none. */
    in: number;
    /** mux: indices of the inputs. */
    ins: number[];
    factorFrom: number;
    factor: number;
    /** source, pll: frequency. */
    src: number;
    min?: number;
    max?: number;
    /** divider / multiplier: values that may be tried, ascending. */
    domain: number[];
}

interface Model {
    nodes: CompiledNode[];
    index: Map<string, number>;
    /** Every node after all of its inputs. */
    order: number[];
}

interface Target {
    node: number;
    freq: number;
}

interface Candidate {
    selection: number[];
    values: number[];
    error: number;
    /** Number of settings that differ from the current ones. */
    changed: number;
    sequence: number;
}

/* ---- compile -------------------------------------------------------------------------------- */

function domainOf(values?: number[], range?: [number, number]): number[] {
    let domain: number[] = [];
    if (values) {
        domain = [...values];
    } else if (range) {
        const lo = Math.trunc(range[0]);
        const hi = Math.trunc(range[1]);
        if (hi >= lo && hi - lo + 1 <= MAX_DOMAIN) {
            for (let v = lo; v <= hi; v++) {
                domain.push(v);
            }
        }
    }
    return [...new Set(domain)].filter((v) => v > 0).sort((a, b) => a - b);
}

/** Order the nodes so that inputs come first; also rejects cycles. */
function topologicalOrder(nodes: CompiledNode[]): number[] {
    const order: number[] = [];
    const mark = new Array<'new' | 'open' | 'done'>(nodes.length).fill('new');

    const visit = (i: number): void => {
        if (mark[i] === 'done') {
            return;
        }
        if (mark[i] === 'open') {
            throw new Error('cycle at node: ' + nodes[i].id);
        }
        mark[i] = 'open';
        const node = nodes[i];
        node.ins.forEach(visit);
        if (node.in >= 0) {
            visit(node.in);
        }
        if (node.factorFrom >= 0) {
            visit(node.factorFrom);
        }
        mark[i] = 'done';
        order.push(i);
    };

    nodes.forEach((_, i) => visit(i));
    return order;
}

function compile(chip: Chip, effective: State): Model {
    const index = new Map(chip.nodes.map((n, i) => [n.id, i]));
    const indexOf = (id: string): number => {
        const i = index.get(id);
        if (i === undefined) {
            throw new Error('unknown node: ' + id);
        }
        return i;
    };

    const nodes = chip.nodes.map((source) => {
        const node: CompiledNode = {
            id: source.id,
            type: source.type,
            in: -1,
            ins: [],
            factorFrom: -1,
            factor: 2,
            src: 0,
            min: source.limit?.min,
            max: source.limit?.max,
            domain: [],
        };

        if (node.type === 'source') {
            const v = effective[node.id];
            node.src = typeof v === 'number' ? v : (source.freq ?? 0);
        } else if (node.type === 'mux') {
            node.ins = source.inputs!.map(indexOf);
        } else {
            node.in = indexOf(source.in!);
            if (node.type === 'mulcond') {
                node.factorFrom = indexOf(source.factor_from!);
                node.factor = source.factor ?? 2;
            }
            if (node.type === 'pll') {
                const v = effective[node.id];
                node.src = typeof v === 'number' ? v : Number(source.default ?? 0);
            }
        }
        if (node.type === 'divider' || node.type === 'multiplier') {
            node.domain = domainOf(source.values, source.range);
        }
        return node;
    });

    return { nodes, index, order: topologicalOrder(nodes) };
}

/* ---- search --------------------------------------------------------------------------------- */

const isNumeric = (node: CompiledNode): boolean =>
    node.type === 'divider' || node.type === 'multiplier';

/** Ordering of candidates: smallest error, then fewest changes, then found first. */
function isBetter(a: Candidate, b: Candidate): boolean {
    if (Math.abs(a.error - b.error) > 1e-15) {
        return a.error < b.error;
    }
    if (a.changed !== b.changed) {
        return a.changed < b.changed;
    }
    return a.sequence < b.sequence;
}

class Search {
    best: Candidate[] = [];
    truncated = false;

    private readonly out: Float64Array;
    private selection: number[];
    private readonly values: number[];
    /** Node index -> target index, -1 if the node is not a target. */
    private readonly targetAt: number[];
    private decided: boolean[] = [];
    private steps = 0;
    private tolerance = 0;
    private sequence = 0;
    /** Nodes the targets depend on, and all others, both in dependency order. */
    private cone: number[] = [];
    private rest: number[] = [];

    constructor(
        private readonly model: Model,
        private readonly free: boolean[],
        private readonly currentSelection: number[],
        private readonly currentValues: number[],
        private readonly targets: Target[],
        private readonly keep: number,
    ) {
        this.out = new Float64Array(model.nodes.length);
        this.selection = currentSelection.slice();
        this.values = currentValues.slice();
        this.targetAt = new Array<number>(model.nodes.length).fill(-1);
        targets.forEach((target, i) => {
            this.targetAt[target.node] = i;
        });
    }

    /** One full search at a relative tolerance; results end up in `best`. */
    run(tolerance: number): void {
        this.tolerance = tolerance;
        this.best = [];
        this.sequence = 0;
        this.decided = this.model.nodes.map((n, i) => !(n.type === 'mux' && this.free[i]));
        this.selection = this.currentSelection.slice();
        this.decideMuxes();
    }

    private calc(i: number): number {
        const node = this.model.nodes[i];
        const out = this.out;
        const values = this.values;

        switch (node.type) {
            case 'source':
                return node.src;
            case 'mux':
                return out[node.ins[this.selection[i]]];
            case 'divider':
                return out[node.in] / values[i];
            case 'multiplier':
                return out[node.in] * values[i];
            case 'mulcond':
                return values[node.factorFrom] !== 1 ? out[node.in] * node.factor : out[node.in];
            case 'gate':
                return values[i] !== 0 ? out[node.in] : 0;
            case 'pll':
                return out[node.in] > 0 && node.src > 0 ? node.src : 0;
            default:
                return out[node.in];
        }
    }

    private withinLimit(i: number): boolean {
        const { min, max } = this.model.nodes[i];
        const hz = this.out[i];
        // "off" is not checked
        if (hz <= 0) {
            return true;
        }
        return !(max !== undefined && hz > max + 1e-6) && !(min !== undefined && hz < min - 1e-6);
    }

    private relativeError(target: number): number {
        const { node, freq } = this.targets[target];
        return Math.abs(this.out[node] - freq) / freq;
    }

    /**
     * Nodes the targets depend on, following only the selected input of a mux. A free mux that
     * is not decided yet is reported in `pending` instead of being followed.
     */
    private findCone(): { inCone: boolean[]; pending: number } {
        const inCone = new Array<boolean>(this.model.nodes.length).fill(false);
        let pending = -1;
        const stack = this.targets.map((t) => t.node);

        while (stack.length) {
            const i = stack.pop()!;
            if (inCone[i]) {
                continue;
            }
            inCone[i] = true;
            const node = this.model.nodes[i];
            if (node.type === 'mux') {
                if (this.decided[i]) {
                    stack.push(node.ins[this.selection[i]]);
                } else if (pending < 0) {
                    pending = i;
                }
                continue;
            }
            if (node.in >= 0) {
                stack.push(node.in);
            }
            if (node.factorFrom >= 0) {
                stack.push(node.factorFrom);
            }
        }
        return { inCone, pending };
    }

    /** Step 1: decide the free muxes top-down so inactive branches are never enumerated. */
    private decideMuxes(): void {
        if (this.truncated) {
            return;
        }
        const { inCone, pending } = this.findCone();
        if (pending >= 0) {
            this.decided[pending] = true;
            const inputs = this.model.nodes[pending].ins.length;
            for (let s = 0; s < inputs && !this.truncated; s++) {
                this.selection[pending] = s;
                this.decideMuxes();
            }
            this.decided[pending] = false;
            this.selection[pending] = this.currentSelection[pending];
            return;
        }
        this.cone = this.model.order.filter((i) => inCone[i]);
        this.rest = this.model.order.filter((i) => !inCone[i]);
        this.enumerate(0);
    }

    /** Step 2: enumerate the adjustable numbers of the cone in dependency order. */
    private enumerate(k: number): void {
        if (++this.steps > BUDGET) {
            this.truncated = true;
            return;
        }
        if (k === this.cone.length) {
            this.complete();
            return;
        }

        const i = this.cone[k];
        const target = this.targetAt[i];
        // go deeper only if this node is inside its limit and close enough to its target
        const descend = (): void => {
            if (!this.withinLimit(i)) {
                return;
            }
            if (target >= 0 && this.relativeError(target) > this.tolerance) {
                return;
            }
            this.enumerate(k + 1);
        };

        const node = this.model.nodes[i];
        if (!isNumeric(node) || !this.free[i]) {
            this.out[i] = this.calc(i);
            descend();
            return;
        }
        for (const v of node.domain) {
            this.values[i] = v;
            this.out[i] = this.calc(i);
            descend();
            if (this.truncated) {
                break;
            }
        }
        this.values[i] = this.currentValues[i];
    }

    /**
     * Step 3: nodes outside the cone still have to satisfy their limits: keep the current
     * value if it works, otherwise the first value that does.
     */
    private fillRest(k: number): boolean {
        if (++this.steps > BUDGET) {
            this.truncated = true;
            return false;
        }
        if (k === this.rest.length) {
            return true;
        }

        const i = this.rest[k];
        const node = this.model.nodes[i];
        const attempt = (): boolean => {
            this.out[i] = this.calc(i);
            return this.withinLimit(i) && this.fillRest(k + 1);
        };

        if (!this.free[i] || (node.type !== 'mux' && !isNumeric(node))) {
            return attempt();
        }

        if (node.type === 'mux') {
            const current = this.currentSelection[i];
            const others = node.ins.map((_, s) => s).filter((s) => s !== current);
            for (const s of [current, ...others]) {
                this.selection[i] = s;
                if (attempt()) {
                    return true;
                }
                if (this.truncated) {
                    return false;
                }
            }
            this.selection[i] = current;
            return false;
        }

        const current = this.currentValues[i];
        for (const v of [current, ...node.domain.filter((x) => x !== current)]) {
            if (v <= 0) {
                continue;
            }
            this.values[i] = v;
            if (attempt()) {
                return true;
            }
            if (this.truncated) {
                return false;
            }
        }
        this.values[i] = current;
        return false;
    }

    /** All targets are met: complete the assignment and keep it if it is among the best. */
    private complete(): void {
        let error = 0;
        for (let t = 0; t < this.targets.length; t++) {
            error += this.relativeError(t);
        }
        const best = this.best;
        if (best.length >= this.keep && error > best[best.length - 1].error + 1e-15) {
            return;
        }

        const savedSelection = this.selection.slice();
        const savedValues = this.values.slice();
        if (this.fillRest(0)) {
            this.insert({
                selection: this.selection.slice(),
                values: this.values.slice(),
                error,
                changed: this.countChanges(),
                sequence: this.sequence++,
            });
        }
        // undo what fillRest() assigned so the enumeration continues from a clean state
        for (const i of this.rest) {
            this.selection[i] = savedSelection[i];
            this.values[i] = savedValues[i];
        }
    }

    private countChanges(): number {
        return this.model.nodes.filter((node, i) => {
            if (!this.free[i]) {
                return false;
            }
            return node.type === 'mux'
                ? this.selection[i] !== this.currentSelection[i]
                : this.values[i] !== this.currentValues[i];
        }).length;
    }

    /** Sorted insert (binary search), keeping at most `keep` candidates. */
    private insert(candidate: Candidate): void {
        let lo = 0;
        let hi = this.best.length;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (isBetter(candidate, this.best[mid])) {
                hi = mid;
            } else {
                lo = mid + 1;
            }
        }
        this.best.splice(lo, 0, candidate);
        if (this.best.length > this.keep) {
            this.best.pop();
        }
    }
}

/* ---- request handling ----------------------------------------------------------------------- */

interface Options {
    base: State;
    targets: Target[];
    fixed: Set<string>;
    maxSolutions: number;
    maxError: number;
    model: Model;
}

/* The request comes from outside and is checked field by field. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function parseRequest(chip: Chip, request: any): Options {
    if (!request || typeof request !== 'object' || Array.isArray(request)) {
        bad('request must be an object');
    }

    let base = defaultState(chip);
    const state = request.state;
    if (state !== undefined) {
        if (!state || typeof state !== 'object' || Array.isArray(state)) {
            bad('state must be an object');
        }
        base = normalizeState(chip, state).state;
    }
    const model = compile(chip, base);

    const list = request.targets;
    if (!Array.isArray(list) || !list.length || list.length > 8) {
        bad('targets must be a list of 1 to 8 entries');
    }
    const seen = new Set<number>();
    const targets: Target[] = list.map((t) => {
        if (!t || typeof t.node !== 'string' || typeof t.freq !== 'number') {
            bad("each target needs a 'node' and a numeric 'freq'");
        }
        if (!model.index.has(t.node)) {
            bad('unknown target node: ' + t.node);
        }
        if (!(t.freq > 0) || !Number.isFinite(t.freq)) {
            bad('target frequency must be positive');
        }
        const node = model.index.get(t.node)!;
        if (seen.has(node)) {
            bad('duplicate target node: ' + t.node);
        }
        seen.add(node);
        return { node, freq: t.freq };
    });

    const fixed = new Set<string>();
    if (request.fixed !== undefined) {
        if (!Array.isArray(request.fixed)) {
            bad('fixed must be a list of node ids');
        }
        for (const id of request.fixed) {
            if (!model.index.has(id)) {
                bad('unknown fixed node: ' + JSON.stringify(id));
            }
            fixed.add(id);
        }
    }

    let maxSolutions = 5;
    if (request.max_solutions !== undefined) {
        if (!Number.isInteger(request.max_solutions) || request.max_solutions < 1) {
            bad('max_solutions must be a positive integer');
        }
        maxSolutions = Math.min(request.max_solutions, 20);
    }

    let maxError = 0.05;
    if (request.max_error !== undefined) {
        const e = request.max_error;
        if (typeof e !== 'number' || !(e > 0) || e > 1) {
            bad('max_error must be in (0, 1]');
        }
        maxError = e;
    }

    return { base, targets, fixed, maxSolutions, maxError, model };
}

/** Which settings the search may change, and what they are now. */
function currentSettings(model: Model, base: State, fixed: Set<string>) {
    const free = model.nodes.map(() => false);
    const selection = model.nodes.map(() => 0);
    const values = model.nodes.map(() => 1);

    model.nodes.forEach((node, i) => {
        const v = base[node.id];
        if (node.type === 'mux') {
            node.ins.forEach((input, s) => {
                if (v === model.nodes[input].id) {
                    selection[i] = s;
                }
            });
            free[i] = node.ins.length > 1 && !fixed.has(node.id);
        } else if (node.type === 'gate') {
            // gates are never changed by the solver
            values[i] = v === true ? 1 : 0;
        } else if (isNumeric(node)) {
            values[i] = typeof v === 'number' ? v : 1;
            free[i] = node.domain.length > 0 && !fixed.has(node.id);
        }
    });
    return { free, selection, values };
}

/**
 * `verify(state)` evaluates a complete state; a candidate it reports an error for is dropped.
 */
export function solve(
    chip: Chip,
    request: unknown,
    verify?: (state: State) => EvalResult,
): SolveResult {
    const { base, targets, fixed, maxSolutions, maxError, model } = parseRequest(chip, request);
    const { free, selection, values } = currentSettings(model, base, fixed);

    // Widen the error bound step by step: an exact answer if there is one, else the closest.
    const tolerances = [1e-9, 1e-6, 1e-4, 1e-3, 1e-2, 5e-2, 1e-1, 2.5e-1, 5e-1, 1].filter(
        (t) => t < maxError,
    );
    tolerances.push(maxError);

    /**
     * Turn a candidate into a solution, or null if the evaluator rejects it or gets another rate
     * than the search did (the simulator may run a clock from another input than the one asked).
     */
    const toSolution = (candidate: Candidate, tolerance: number): Solution | null => {
        const state: State = { ...base };
        const changes: Solution['changes'] = [];

        model.nodes.forEach((node, i) => {
            if (!free[i]) {
                return;
            }
            const from: Value | null = base[node.id] ?? null;
            const to: Value =
                node.type === 'mux'
                    ? model.nodes[node.ins[candidate.selection[i]]].id
                    : candidate.values[i];
            state[node.id] = to;
            if (from !== to) {
                changes.push({ id: node.id, from, to });
            }
        });

        // Final check with the real evaluator: never offer a setting it would flag.
        const result = verify ? verify(state) : evaluate(chip, state);
        if (result.errors.length || result.fatal) {
            return null;
        }

        let error = 0;
        const reached = targets.map((target) => {
            const id = model.nodes[target.node].id;
            const actual = result.freq[id];
            const e = Math.abs(actual - target.freq) / target.freq;
            error += e;
            return { node: id, target: target.freq, actual, error: e };
        });
        // rates of the simulator are whole Hz
        if (
            reached.some((t) => Math.abs(t.actual - t.target) > Math.max(1, tolerance * t.target))
        ) {
            return null;
        }
        return { state, freq: result.freq, changes, targets: reached, error };
    };

    const search = new Search(model, free, selection, values, targets, maxSolutions + 5);
    const out: SolveResult = { solutions: [], exact: false, tolerance: null, truncated: false };

    for (const tolerance of tolerances) {
        search.run(tolerance);
        if (search.truncated) {
            out.truncated = true;
        }

        const solutions: Solution[] = [];
        for (const candidate of search.best) {
            const solution = toSolution(candidate, tolerance);
            if (!solution) {
                continue;
            }
            solutions.push(solution);
            if (solutions.length >= maxSolutions) {
                break;
            }
        }

        if (solutions.length) {
            out.solutions = solutions;
            out.tolerance = tolerance;
            out.exact = solutions[0].error < 1e-9;
            break;
        }
        if (search.truncated) {
            break;
        }
    }
    return out;
}
