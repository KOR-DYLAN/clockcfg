import test from 'node:test';
import assert from 'node:assert/strict';
import { ROOT } from '../lib/paths';
import * as path from 'node:path';
import { loadChip } from '../lib/chip-loader';
import { evaluate } from '../lib/clock-model';
import { solve, BadRequest } from '../lib/solver';
import type { Chip, SolveResult, State } from '../shared/types';

const chip = loadChip(path.join(ROOT, 'src/test/fixtures'), 'model-chip');

const target = (node: string, freq: number) => ({ node, freq });

function run(targets: ReturnType<typeof target>[], state: State = {}, fixed: string[] = []) {
    return solve(chip, { targets, state, fixed });
}

/** No offered solution may be flagged by the evaluator. */
const clean = (r: SolveResult): boolean =>
    r.solutions.every((s) => evaluate(chip, s.state).errors.length === 0);

test('the current setting wins with no changes', () => {
    const r = run([target('SYSCLK', 168e6)]);
    assert.ok(r.exact);
    assert.deepEqual(r.solutions[0].changes, []);
});

test('alternatives and several targets', () => {
    let r = run([target('SYSCLK', 100e6)]);
    assert.ok(r.exact && r.solutions.length >= 2 && clean(r));
    assert.ok(r.solutions.every((s) => s.freq.SYSCLK === 100e6));
    assert.ok(r.solutions[0].changes.length <= r.solutions[1].changes.length);
    r = run([target('SYSCLK', 168e6), target('PLLQ', 48e6)], { PLLQ: 4 });
    assert.ok(r.exact && clean(r));
    assert.deepEqual([r.solutions[0].freq.PLLQ, r.solutions[0].freq.SYSCLK], [48e6, 168e6]);
});

test('limits, pinned nodes, source selection', () => {
    let r = run([target('SYSCLK', 168e6)], { PCLK1: 1, PCLK2: 1 });
    assert.ok(clean(r) && r.solutions[0].freq.PCLK1 <= 42e6 && r.solutions[0].freq.PCLK2 <= 84e6);
    r = run([target('SYSCLK', 168e6)], { PLLSRC: 'HSI', PLLM: 16 }, ['PLLSRC']);
    assert.ok(r.solutions.length && clean(r) && r.solutions.every((s) => s.state.PLLSRC === 'HSI'));
    r = run([target('SYSCLK', 8e6)]);
    assert.ok(r.exact && clean(r));
    assert.equal(new Set(r.solutions.map((s) => JSON.stringify(s.state))).size, r.solutions.length);
    r = run([target('SYSCLK', 168e6), target('PLLQ', 48e6)], { HSE: 25000000 });
    assert.ok(r.exact && clean(r));
});

test('closest and impossible answers', () => {
    let r = run([target('SYSCLK', 123456789)]);
    assert.ok(
        !r.exact &&
            r.solutions.length &&
            clean(r) &&
            r.solutions[0].error < 1e-3 &&
            r.tolerance! > 1e-9,
    );
    r = run([target('SYSCLK', 500e6)]);
    assert.ok(!r.exact && r.solutions.length === 0);
});

test('bad requests', () => {
    for (const q of [
        [target('NOPE', 1e6)],
        [target('SYSCLK', -5)],
        [],
        [target('SYSCLK', 1e6), target('SYSCLK', 2e6)],
    ]) {
        assert.throws(() => run(q), BadRequest);
    }
    assert.throws(() => run([target('SYSCLK', 1e6)], {}, ['NOPE']), BadRequest);
    assert.throws(() => solve(chip, []), BadRequest);
});

/** Two PLLs, each with a clock of its own; the target can run from both. */
const twoPlls = {
    name: 'two-plls',
    nodes: [
        { id: 'osc', type: 'source', label: 'osc', freq: 24e6 },
        { id: 'pllA', type: 'pll', label: 'A', in: 'osc', default: 800e6, range: [0, 2000e6] },
        { id: 'pllB', type: 'pll', label: 'B', in: 'osc', default: 600e6, range: [0, 2000e6] },
        { id: 'userA', type: 'divider', label: 'userA', in: 'pllA', values: [1, 2], default: 2 },
        { id: 'sel', type: 'mux', label: 'sel', inputs: ['pllA', 'pllB'], default: 'pllA' },
        { id: 'div', type: 'divider', label: 'div', in: 'sel', range: [1, 16], default: 4 },
        { id: 'clk', type: 'gate', label: 'clk', in: 'div', default: false },
    ],
} as unknown as Chip;

test('PLLs are changed only if nothing else gives the exact rate', () => {
    // 600 / 6
    let r = solve(twoPlls, { targets: [target('div', 100e6)] });
    assert.ok(r.exact);
    assert.ok(r.solutions.every((s) => !s.changes.some((c) => c.id.startsWith('pll'))));

    r = solve(twoPlls, { targets: [target('div', 77e6)] });
    assert.ok(r.exact);
    const [first, ...others] = r.solutions;
    assert.equal(first.freq.div, 77e6);
    // the PLL without other clocks comes first, and the other one tells what it takes along
    assert.equal(first.freq.pllA, 800e6);
    assert.deepEqual(first.affected, []);
    assert.ok(others.some((s) => s.freq.pllA !== 800e6 && s.affected.includes('userA')));
    // the closest answer without a PLL change is offered too
    const last = others[others.length - 1];
    assert.ok(last.error > 0 && last.freq.pllA === 800e6 && last.freq.pllB === 600e6);
});

test('pinned PLLs stay, the closest rate is given instead', () => {
    const r = solve(twoPlls, { targets: [target('div', 77e6)], fixed: ['pllA', 'pllB'] });
    assert.ok(!r.exact && r.solutions.length > 0);
    assert.ok(r.solutions.every((s) => s.freq.pllA === 800e6 && s.freq.pllB === 600e6));
    // 600 / 8 is closer than 800 / 10
    assert.equal(r.solutions[0].freq.div, 75e6);
});

test('a PLL as target, also one that is off, and a closed gate', () => {
    let r = solve(twoPlls, { targets: [target('pllA', 1234e6)] });
    assert.ok(r.exact && r.solutions[0].state.pllA === 1234e6);
    r = solve(twoPlls, { targets: [target('div', 100e6)], state: { pllA: 0, pllB: 0 } });
    assert.ok(r.exact && r.solutions[0].freq.div === 100e6);
    r = solve(twoPlls, { targets: [target('clk', 200e6)] });
    assert.ok(r.exact);
    assert.deepEqual(r.solutions[0].changes, [{ id: 'clk', from: false, to: true }]);
    r = solve(twoPlls, { targets: [target('pllA', 3000e6)] });
    assert.equal(r.solutions.length, 0);
});

test('a PLL that rounds its rate: the answer is what it really makes', () => {
    const step = 24e6;
    const round = (hz: number): number => Math.round(hz / step) * step;
    const r = solve(
        twoPlls,
        { targets: [target('pllB', 100e6)], max_error: 0.1 },
        (state) => evaluate(twoPlls, { ...state, pllB: round(Number(state.pllB ?? 600e6)) }),
        { range: () => ({ min: step, max: 2000e6 }), round: (_, hz) => round(hz) },
    );
    assert.ok(!r.exact);
    assert.equal(r.solutions[0].targets[0].actual, 96e6);
});

test('worst case stays interactive', () => {
    const t0 = performance.now();
    run([target('SYSCLK', 123456789), target('PLLQ', 48e6)]);
    const ms = performance.now() - t0;
    console.log(`worst-case search: ${ms.toFixed(0)} ms`);
    assert.ok(ms < 3000);
});
