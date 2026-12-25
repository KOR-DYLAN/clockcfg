import test from 'node:test';
import assert from 'node:assert/strict';
import { ROOT } from '../lib/paths';
import * as path from 'node:path';
import { loadChip } from '../lib/chip-loader';
import { evaluate } from '../lib/clock-model';
import { solve, BadRequest } from '../lib/solver';
import type { SolveResult, State } from '../shared/types';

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

test('worst case stays interactive', () => {
    const t0 = performance.now();
    run([target('SYSCLK', 123456789), target('PLLQ', 48e6)]);
    const ms = performance.now() - t0;
    console.log(`worst-case search: ${ms.toFixed(0)} ms`);
    assert.ok(ms < 3000);
});
