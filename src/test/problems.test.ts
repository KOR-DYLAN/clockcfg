import assert from 'node:assert/strict';
import test from 'node:test';
import { rateProblem, valueProblem } from '../lib/problems';
import type { ClockNode } from '../shared/types';

const span = { min: 25e6, max: 3200e6 };

test('a rate outside the range: what is wrong and what is possible', () => {
    assert.deepEqual(rateProblem(4e9, span, ''), {
        msg: '4000 MHz is too high, possible: 25 MHz to 3200 MHz',
    });
    assert.deepEqual(rateProblem(1e7, span, ''), {
        msg: '10 MHz is too low, possible: 25 MHz to 3200 MHz',
    });
    assert.equal(
        rateProblem(4e9, { min: 0, max: 3200e6 }, '').msg,
        '4000 MHz is too high, possible: up to 3200 MHz',
    );
});

test('Hz or kHz entered for MHz: the rate that was meant', () => {
    assert.equal(rateProblem(1600e6 * 1e6, span, '').suggest, 1600e6);
    assert.equal(rateProblem(1600e6 * 1e3, span, '').suggest, 1600e6);
    // the range is not known
    const unknown = rateProblem(1600e6 * 1e6, { min: 0, max: 0 }, 'refused');
    assert.deepEqual(unknown, {
        msg: '1600000000 MHz is not possible: refused',
        suggest: 1600e6,
    });
});

test('a rate inside the range is explained by the given reason', () => {
    assert.deepEqual(rateProblem(1e9, span, 'no ratio'), {
        msg: '1000 MHz is not possible: no ratio',
    });
});

test('values of other nodes', () => {
    const node = (extra: Partial<ClockNode>): ClockNode =>
        ({ id: 'd', type: 'divider', label: 'd', ...extra }) as ClockNode;
    const ranged = node({ range: [2, 16] });
    assert.equal(valueProblem(ranged, 16), undefined);
    assert.equal(valueProblem(ranged, 17)!.msg, '17 is not possible, only 2 to 16');
    assert.equal(
        valueProblem(node({ values: [1, 2, 4] }), 3)!.msg,
        '3 is not possible, only 1, 2, 4',
    );
});

test('a PLL without a known lower end: no suggestion of a few kHz', () => {
    const pll = { type: 'pll', range: [0, 3200e6] } as unknown as ClockNode;
    assert.equal(valueProblem(pll, 5e9)!.suggest, undefined);
    assert.equal(valueProblem(pll, 1200e12)!.suggest, 1200e6);
});
