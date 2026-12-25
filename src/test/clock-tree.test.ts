import test from 'node:test';
import assert from 'node:assert/strict';
import { clockTree, treeText } from '../shared/clock-tree';
import type { ClockNode } from '../shared/types';

const node = (n: Partial<ClockNode> & { id: string; type: ClockNode['type'] }): ClockNode => ({
    label: n.id,
    sheet: 'a',
    ...n,
});

test('each clock sits below the clock it runs from now', () => {
    const nodes = [
        node({ id: 'osc', type: 'source', freq: 24e6 }),
        node({ id: 'pll', type: 'pll', in: 'osc', default: 1200e6 }),
        // one driver clock drawn as three nodes
        node({ id: 'clk_sel', type: 'mux', inputs: ['osc', 'pll'], default: 'pll', hw: 'clk' }),
        node({ id: 'clk_div', type: 'divider', in: 'clk_sel', default: 4, hw: 'clk' }),
        node({ id: 'clk', type: 'gate', in: 'clk_div', default: true }),
        node({ id: 'bus', type: 'gate', in: 'clk', default: false }),
    ];
    const freq = { osc: 24e6, pll: 1200e6, clk_sel: 1200e6, clk_div: 300e6, clk: 300e6, bus: 0 };

    const lines = clockTree(nodes, {}, freq);
    assert.deepEqual(
        lines.map((l) => [l.depth, l.name, l.node, l.hz, l.details.join(' ')]),
        [
            [0, 'osc', 'osc', 24e6, ''],
            [1, 'pll', 'pll', 1200e6, ''],
            [2, 'clk', 'clk', 300e6, 'sel: pll div: 4 enabled'],
            [3, 'bus', 'bus', 0, 'disabled'],
        ],
    );
    assert.match(
        treeText(lines).split('\n')[2],
        /^ {8}clk +rate: +300,000,000 \[Hz\], sel: pll, div: 4/,
    );

    // selecting the oscillator moves the clock and what runs from it
    const moved = clockTree(nodes, { clk_sel: 'osc' }, freq);
    assert.deepEqual(
        moved.map((l) => [l.depth, l.name]),
        [
            [0, 'osc'],
            [1, 'pll'],
            [1, 'clk'],
            [2, 'bus'],
        ],
    );
});
