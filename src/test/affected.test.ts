import test from 'node:test';
import assert from 'node:assert/strict';
import { affectedClocks } from '../lib/affected';
import type { Chip } from '../shared/types';

const chip = {
    name: 'small',
    nodes: [
        { id: 'pll', type: 'pll', label: 'pll', in: 'osc' },
        { id: 'osc', type: 'source', label: 'osc' },
        { id: 'sel', type: 'mux', label: 'sel', inputs: ['osc', 'pll'] },
        { id: 'clk', type: 'gate', label: 'clk', in: 'sel' },
        { id: 'other', type: 'gate', label: 'other', in: 'pll' },
        { id: 'stopped', type: 'gate', label: 'stopped', in: 'pll' },
    ],
} as unknown as Chip;

test('other running clocks that change, without the way to the target', () => {
    const before = { osc: 24, pll: 800, sel: 24, clk: 24, other: 800, stopped: 0 };
    const after = { osc: 24, pll: 600, sel: 600, clk: 600, other: 600, stopped: 600 };
    assert.deepEqual(affectedClocks(chip, { sel: 'pll' }, before, after, ['clk']), ['other']);
    // the PLL is not on the way if the clock runs from the oscillator
    assert.deepEqual(affectedClocks(chip, { sel: 'osc' }, before, after, ['clk']), [
        'pll',
        'other',
    ]);
});

test('whole Hz are no difference, a clock that stops is one', () => {
    const before = { osc: 24, pll: 800, sel: 24, clk: 24, other: 800, stopped: 0 };
    const after = { ...before, pll: 801, other: 0 };
    assert.deepEqual(affectedClocks(chip, {}, before, after, ['clk']), ['other']);
});
