/*
 * How the clock of a node is calculated: the steps from the source to the node, in words and
 * numbers. The formula inside a PLL comes from the simulator library, because it differs per PLL.
 */
import type { ClockNode, EvalResult, State } from './types';

type Show = (name: string) => string;

/** Rate of the input in a formula. */
export const FIN = 'fin';

const TOKEN = /\s*(\d+(?:\.\d+)?|[A-Za-z_]\w*|[-+*/^()])/y;

function tokenize(formula: string): string[] {
    const tokens: string[] = [];
    TOKEN.lastIndex = 0;
    while (TOKEN.lastIndex < formula.trimEnd().length) {
        const match = TOKEN.exec(formula);
        if (!match) {
            throw new Error('bad formula: ' + formula);
        }
        tokens.push(match[1]);
    }
    return tokens;
}

/** The value of a formula with + - * / ^ and parentheses. */
export function evaluateFormula(formula: string, values: Record<string, number>): number {
    const tokens = tokenize(formula);
    let at = 0;
    const next = (...accepted: string[]): string | undefined =>
        accepted.includes(tokens[at]) ? tokens[at++] : undefined;

    const operand = (): number => {
        if (next('(')) {
            const value = sum();
            if (!next(')')) {
                throw new Error('missing ) in ' + formula);
            }
            return value;
        }
        const token = tokens[at++];
        const value = /^\d/.test(token) ? Number(token) : values[token];
        if (value === undefined) {
            throw new Error(`unknown '${token}' in ${formula}`);
        }
        return value;
    };
    const power = (): number => {
        const base = operand();
        return next('^') ? base ** power() : base;
    };
    const product = (): number => {
        let value = power();
        for (let op = next('*', '/'); op; op = next('*', '/')) {
            value = op === '*' ? value * power() : value / power();
        }
        return value;
    };
    const sum = (): number => {
        let value = product();
        for (let op = next('+', '-'); op; op = next('+', '-')) {
            value = op === '+' ? value + product() : value - product();
        }
        return value;
    };

    const value = sum();
    if (at !== tokens.length) {
        throw new Error('bad formula: ' + formula);
    }
    return value;
}

/** A formula as text, with every name replaced by `show(name)`. */
export function formatFormula(formula: string, show: Show): string {
    let out = '';
    for (const token of tokenize(formula)) {
        if (token === '*') {
            out += ' \u00d7 ';
        } else if (/^[-+/]$/.test(token)) {
            out += ` ${token} `;
        } else {
            const text = /^[A-Za-z_]/.test(token) ? show(token) : token;
            // "+ -5" reads better as "- 5"
            if (text.startsWith('-') && out.endsWith(' + ')) {
                out = out.slice(0, -2) + '- ' + text.slice(1);
            } else {
                out += text;
            }
        }
    }
    return out;
}

/** Whether a node is a PLL that is off and passes its input on, as some chipsets do. */
export function isBypassed(node: ClockNode, state: State, freq: Record<string, number>): boolean {
    const hz = freq[node.id];
    return (
        node.type === 'pll' &&
        !(Number(state[node.id] ?? node.default) > 0) &&
        hz > 0 &&
        hz === freq[node.in ?? '']
    );
}

export interface RateStep {
    id: string;
    /** Output from the input `fin` and `values`; missing if the node does not calculate. */
    formula?: string;
    values: Record<string, number>;
    /** `stop`: no clock from here on; `bypass`: a PLL that is off and passes its input. */
    kind: 'source' | 'fixed' | 'calculate' | 'pass' | 'bypass' | 'stop';
    /** Output according to the evaluation. */
    hz: number;
}

/** The nodes from the source of a clock to the node itself. */
export function rateSteps(
    nodeOf: (id: string) => ClockNode | undefined,
    id: string,
    state: State,
    result: EvalResult,
): RateStep[] {
    const steps: RateStep[] = [];
    const seen = new Set<string>();
    let node = nodeOf(id);
    while (node && !seen.has(node.id)) {
        seen.add(node.id);
        const input: string | undefined =
            node.type === 'mux' ? String(state[node.id] ?? node.default) : node.in;
        steps.unshift(stepOf(node, input, nodeOf, state, result));
        node = input === undefined ? undefined : nodeOf(input);
    }
    return steps;
}

function stepOf(
    node: ClockNode,
    input: string | undefined,
    nodeOf: (id: string) => ClockNode | undefined,
    state: State,
    result: EvalResult,
): RateStep {
    const { id } = node;
    const hz = result.freq[id] ?? 0;
    const fin = input === undefined ? 0 : (result.freq[input] ?? 0);
    const setting = (n: ClockNode): number => Number(state[n.id] ?? n.default);
    const step = (kind: RateStep['kind'], formula?: string, values = {}): RateStep => ({
        id,
        kind,
        formula,
        values,
        hz,
    });
    switch (node.type) {
        case 'source':
            return step('source');
        case 'divider': {
            // Faster than its input: it takes the clock inside the PLL, in front of the divider
            // the PLL has at its own output.
            const isInside = nodeOf(input ?? '')?.type === 'pll' && hz * setting(node) > fin + 1e3;
            return isInside ? step('fixed') : step('calculate', 'fin / n', { n: setting(node) });
        }
        case 'multiplier':
            return step('calculate', 'fin * n', { n: setting(node) });
        case 'mulcond': {
            const applies = setting(nodeOf(node.factor_from!)!) !== 1;
            return step('calculate', 'fin * n', { n: applies ? (node.factor ?? 2) : 1 });
        }
        case 'pll': {
            if (!(setting(node) > 0)) {
                return step(isBypassed(node, state, result.freq) ? 'bypass' : 'stop', FIN);
            }
            const info = result.pll?.[id];
            if (!(hz > 0)) {
                return step('stop', FIN);
            }
            if (!info?.formula) {
                return step('fixed');
            }
            const values = Object.fromEntries(info.fields.map((f) => [f.name, f.value]));
            return step('calculate', info.formula, values);
        }
        case 'mux':
            return step('pass', FIN);
        case 'gate':
        default: {
            if (node.type === 'gate' && !(state[id] ?? node.default)) {
                return step('stop', FIN);
            }
            // a divider that cannot be set is not in the chip description, only in the rates
            const n = hz > 0 ? Math.round(fin / hz) : 1;
            return n > 1 && Math.abs(fin / n - hz) <= 1
                ? step('calculate', 'fin / n', { n })
                : step('pass', FIN);
        }
    }
}

export interface Calculation {
    /** With the numbers of all nodes on the way; undefined if there is no clock. */
    text?: string;
    /** What `text` gives, in Hz. */
    hz: number;
    /** The node that stops the clock. */
    stoppedBy?: string;
}

/** The whole way as one formula, from the source or from the last PLL whose formula is unknown. */
export function calculate(steps: RateStep[], formatRate: (hz: number) => string): Calculation {
    let text = '';
    let hz = 0;
    for (const { id, kind, formula, values, hz: rate } of steps) {
        if (kind === 'stop') {
            return { hz: 0, stoppedBy: id };
        }
        if (kind === 'source' || kind === 'fixed') {
            text = formatRate(rate);
            hz = rate;
        } else if (kind === 'calculate') {
            const before = text;
            text = formatFormula(formula!, (name) =>
                name === FIN ? before : String(values[name]),
            );
            hz = evaluateFormula(formula!, { ...values, [FIN]: hz });
        }
    }
    return { text, hz };
}
