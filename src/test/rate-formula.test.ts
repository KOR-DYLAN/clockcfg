import test from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'node:path';
import { loadChip } from '../lib/chip-loader';
import { DEFAULT_PREBUILT_LIB_DIR, listClkSimTargets } from '../lib/clk-sim';
import { defaultState, evaluate } from '../lib/clock-model';
import { evaluateWithDriver } from '../lib/driver';
import { DriverStore } from '../lib/driver-session';
import { ROOT } from '../lib/paths';
import { calculate, evaluateFormula, formatFormula, rateSteps } from '../shared/rate-formula';
import type { Chip, EvalResult, State } from '../shared/types';

const fixtures = path.join(ROOT, 'src', 'test', 'fixtures');
const mhz = (hz: number): string => `${hz / 1e6} MHz`;

function calculation(chip: Chip, id: string, state: State, result: EvalResult) {
    const byId = new Map(chip.nodes.map((n) => [n.id, n]));
    return calculate(
        rateSteps((x) => byId.get(x), id, state, result),
        mhz,
    );
}

/** Nodes whose formula does not give the rate of the evaluation. */
function mismatches(chip: Chip, state: State, result: EvalResult): string[] {
    return chip.nodes.flatMap(({ id }) => {
        const { hz } = calculation(chip, id, state, result);
        const rate = result.freq[id] ?? 0;
        return Math.abs(hz - rate) > Math.max(2, rate * 1e-6) ? [`${id}: ${hz}, not ${rate}`] : [];
    });
}

test('formulas are calculated and written out', () => {
    const formula = 'fin * (m + k / 4) / (p * 2^s)';
    const values = { fin: 24, m: 10, k: -2, p: 3, s: 2 };
    assert.equal(evaluateFormula(formula, values), (24 * 9.5) / 12);
    assert.equal(evaluateFormula('8 - 2 - 1 + 2 ^ 3 ^ 0', {}), 7);
    assert.equal(
        formatFormula(formula, (name) => String(values[name as keyof typeof values])),
        '24 \u00d7 (10 - 2 / 4) / (3 \u00d7 2^2)',
    );
    assert.equal(
        formatFormula(formula, (n) => n),
        'fin \u00d7 (m + k / 4) / (p \u00d7 2^s)',
    );
    for (const bad of ['', 'a $ b', '(1', '1 2', 'nope', '1 +']) {
        assert.throws(() => evaluateFormula(bad, {}), bad);
    }
});

test('the way from the source to a node', () => {
    const chip = loadChip(fixtures, 'model-chip');
    const state = defaultState(chip);
    const result = evaluate(chip, state);
    assert.deepEqual(mismatches(chip, state, result), []);
    const hclk = calculation(chip, 'HCLK', state, result);
    assert.equal(hclk.hz, 168e6);
    assert.match(hclk.text!, /^\d+ MHz \/ \d+ \u00d7 336 \/ 2 \/ 1$/);

    // a fixed divider is found from the rates
    const gate = chip.nodes.find((n) => n.type === 'gate')!;
    const on = { ...state, [gate.id]: true };
    const quarter = evaluate(chip, on);
    quarter.freq[gate.id] = quarter.freq[gate.in!] / 4;
    assert.match(calculation(chip, gate.id, on, quarter).text!, / \/ 4$/);

    const off = { ...state, [gate.id]: false };
    const stopped = calculation(chip, gate.id, off, evaluate(chip, off));
    assert.deepEqual(stopped, { hz: 0, stoppedBy: gate.id });
});

for (const name of listClkSimTargets()) {
    test(`${name}: the formulas give the rates of the simulator`, () => {
        const chip = loadChip(path.join(ROOT, 'chips'), name);
        const { session } = new DriverStore(DEFAULT_PREBUILT_LIB_DIR).open(name);
        const state = defaultState(chip);
        const plls = chip.nodes.filter((n) => n.type === 'pll').map((n) => n.id);
        const highest = new Map(chip.nodes.map((n) => [n.id, n.range?.[1] ?? Infinity]));
        const set = (hz: number): State =>
            Object.fromEntries(plls.map((id) => [id, Math.min(hz, highest.get(id)!)]));
        // the defaults, every PLL on with a fraction where possible, and every PLL off
        for (const change of [{}, set(1.0001e9), set(0)]) {
            const changed = { ...state, ...change };
            const result = evaluateWithDriver(chip, session!, changed);
            const running = Object.entries(result.pll!).filter(([id]) => Number(changed[id]) > 0);
            assert.ok(running.every(([, info]) => info.formula));
            // a divider that was refused keeps another value, for the clocks behind it too
            const refused = new Set(result.errors.map((e) => e.id));
            for (let size = -1; size !== refused.size;) {
                size = refused.size;
                chip.nodes
                    .filter((n) => refused.has(n.type === 'mux' ? String(changed[n.id]) : n.in!))
                    .forEach((n) => refused.add(n.id));
            }
            const wrong = mismatches(chip, changed, result);
            assert.deepEqual(wrong.filter((m) => !refused.has(m.split(':')[0])).slice(0, 10), []);
        }
    });
}
