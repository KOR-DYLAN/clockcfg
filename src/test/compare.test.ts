import test from 'node:test';
import assert from 'node:assert/strict';
import { compare, settingName, type Side, takeSettings } from '../shared/compare';
import type { ClockNode, EvalResult, State } from '../shared/types';

const nodes = [
    { id: 'osc', type: 'source' },
    { id: 'pll', type: 'pll', in: 'osc' },
    { id: 'sel', type: 'mux', inputs: ['osc', 'pll'] },
    { id: 'div', type: 'divider', in: 'sel' },
    { id: 'clk', type: 'gate', in: 'div' },
] as unknown as ClockNode[];

function side(state: State, freq: Record<string, number>, m?: number): Side {
    const fields = [{ name: 'm', value: m }];
    const pll = m === undefined ? {} : { pll: { pll: { fields } } };
    return { state, result: { freq, errors: [], ...pll } as unknown as EvalResult };
}

const base: State = { osc: 24, pll: 800, sel: 'pll', div: 2, clk: true };
const rates = { osc: 24, pll: 800, sel: 800, div: 400, clk: 400 };

test('equal settings have no difference', () => {
    const a = side(base, rates);
    assert.deepEqual(compare(nodes, a, side({ ...base }, { ...rates })), {
        settings: [],
        clocks: [],
    });
});

test('settings and clocks that differ', () => {
    const b = side({ ...base, div: 4, clk: false }, { ...rates, div: 200, clk: 0 });
    const found = compare(nodes, side(base, rates), b);
    assert.deepEqual(found.settings, [
        { node: 'div', a: 2, b: 4 },
        { node: 'clk', a: true, b: false },
    ]);
    assert.deepEqual(found.clocks, [
        { node: 'div', a: 400, b: 200 },
        { node: 'clk', a: 400, b: 0 },
    ]);
});

test('a divider that only leads to the same change is left out', () => {
    const b = side({ ...base, div: 4 }, { ...rates, div: 200, clk: 200 });
    const { clocks } = compare(nodes, side(base, rates), b);
    assert.deepEqual(
        clocks.map((c) => c.node),
        ['clk'],
    );
});

test('the ratio of a PLL counts as it works, not as it is stored', () => {
    const stored = { ...base, 'pll:m': 100 };
    assert.deepEqual(compare(nodes, side(base, rates, 100), side(stored, rates, 100)).settings, []);
    const other = compare(nodes, side(base, rates, 100), side(base, rates, 200)).settings;
    assert.deepEqual(other.map(settingName), ['pll:m']);
    // without a simulator only the stored one is known
    assert.deepEqual(compare(nodes, side(base, rates), side(stored, rates)).settings, [
        { node: 'pll', param: 'm', a: null, b: 100 },
    ]);
    // off: only the rate
    const off = compare(nodes, side(base, rates, 100), side({ ...base, pll: 0 }, rates, 0));
    assert.deepEqual(off.settings.map(settingName), ['pll']);
    // refused by the library: its ratio reads as zeros
    const bad = compare(nodes, side(base, rates, 100), side({ ...base, pll: 9e9 }, rates, 0));
    assert.deepEqual(bad.settings.map(settingName), ['pll']);
});

test('taking settings over: a PLL with its ratio, and nothing else', () => {
    const into: State = { ...base, 'pll:m': 100, 'pll:p': 3 };
    const from: State = { ...base, pll: 600, 'pll:m': 75, div: 8 };
    assert.deepEqual(takeSettings(into, from, ['pll']), { ...base, pll: 600, 'pll:m': 75 });
    assert.deepEqual(into.pll, 800);
});
