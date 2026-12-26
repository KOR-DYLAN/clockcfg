import test from 'node:test';
import assert from 'node:assert/strict';
import { orderChanges } from '../lib/change-order';
import { evaluate } from '../lib/clock-model';
import type { Chip, State } from '../shared/types';

const chip = {
    name: 'small',
    nodes: [
        { id: 'osc', type: 'source', label: 'osc', freq: 24 },
        { id: 'pll', type: 'pll', label: 'pll', in: 'osc' },
        { id: 'pll2', type: 'pll', label: 'pll2', in: 'osc' },
        { id: 'sel', type: 'mux', label: 'sel', inputs: ['osc', 'pll', 'pll2'] },
        { id: 'div', type: 'divider', label: 'div', in: 'sel', range: [1, 64] },
        { id: 'clk', type: 'gate', label: 'clk', in: 'div' },
    ],
} as unknown as Chip;
const base: State = { osc: 24, pll: 800, pll2: 600, sel: 'pll', div: 2, clk: true };

function order(from: State, to: State) {
    const [a, b] = [from, to].map((state) => ({ state, freq: evaluate(chip, state).freq }));
    const units = chip.nodes
        .filter((n) => from[n.id] !== to[n.id])
        .map((n) => ({ clock: n.id, nodes: [n] }));
    return orderChanges(chip, a, b, units);
}
const names = (from: State, to: State): string[] => {
    const result = order(from, to);
    assert.ok(result.every((r) => !r.disturbed.length));
    return result.map((r) => r.clock);
};

test('a faster PLL: the divider first; a slower one: the divider last', () => {
    const fast = { ...base, pll: 1600, div: 4 };
    assert.deepEqual(names(base, fast), ['div', 'pll']);
    assert.deepEqual(names(fast, base), ['pll', 'div']);
});

test('a clock leaves a PLL before that changes, and comes when it is ready', () => {
    assert.deepEqual(names(base, { ...base, pll: 400, sel: 'pll2' }), ['sel', 'pll']);
    assert.deepEqual(names({ ...base, sel: 'osc', pll: 0 }, base), ['pll', 'sel']);
    assert.deepEqual(names(base, { ...base, sel: 'osc', pll: 0 }), ['sel', 'pll']);
});

test('off first, on last', () => {
    const off = { ...base, pll: 1000, clk: false };
    assert.deepEqual(names(base, off), ['clk', 'pll']);
    assert.deepEqual(names(off, base), ['pll', 'clk']);
});

test('a source runs before a clock moves to it, a divider is set before a fast source', () => {
    const result = order({ ...base, sel: 'osc', div: 1 }, { ...base, sel: 'pll', div: 64 });
    assert.deepEqual(
        result.map((r) => r.clock),
        ['div', 'sel'],
    );
    const swap = order({ ...base, pll2: 0 }, { ...base, pll: 0, sel: 'pll2' });
    assert.deepEqual(
        swap.map((r) => r.clock),
        ['pll2', 'sel', 'pll'],
    );
});
