import test from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'node:path';
import { loadChip } from '../lib/chip-loader';
import { defaultState, evaluate } from '../lib/clock-model';
import { ROOT } from '../lib/paths';
import { clockTree, treeText, treeView } from '../shared/clock-tree';
import { sameLayout } from '../shared/state-diff';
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

test('a clock behind a gate that is off does not run', () => {
    const nodes = [
        node({ id: 'in10', type: 'source', freq: 0 }),
        node({ id: 'in2', type: 'source', freq: 0 }),
        node({ id: 'osc', type: 'source', freq: 24e6 }),
        node({ id: 'pll', type: 'pll', in: 'osc', default: 0 }),
        node({ id: 'bus', type: 'gate', in: 'osc', default: false }),
        node({ id: 'uart', type: 'gate', in: 'bus', default: true }),
    ];
    const freq = { in10: 0, in2: 0, osc: 24e6, pll: 24e6, bus: 0, uart: 0 };
    const lines = clockTree(nodes, {}, freq, { ...freq, bus: 24e6, uart: 24e6 });
    assert.deepEqual(
        lines.map((l) => [l.name, l.hz, l.setHz, l.status]),
        [
            ['osc', 24e6, 24e6, 'on'],
            ['pll', 24e6, 24e6, 'pll-off'],
            ['bus', 0, 24e6, 'off'],
            ['uart', 0, 24e6, 'no-input'],
            // unused sources last, in the order of their numbers
            ['in2', 0, 0, 'off'],
            ['in10', 0, 0, 'off'],
        ],
    );
    assert.match(
        treeText(lines).split('\n')[3],
        /rate: +0 \[Hz\], enabled, no input clock, set to 24,000,000 \[Hz\]$/,
    );
});

test('filter and collapsed clocks', () => {
    const nodes = [
        node({ id: 'osc', type: 'source', freq: 1 }),
        node({ id: 'bus', type: 'gate', in: 'osc', default: true }),
        node({ id: 'uart0', type: 'gate', in: 'bus', default: true }),
        node({ id: 'i2c', type: 'gate', in: 'bus', default: true }),
        node({ id: 'uart1', type: 'gate', in: 'osc', default: true }),
    ];
    const lines = clockTree(nodes, {}, {});
    const names = (filter: string, ...collapsed: string[]): string[] =>
        treeView(lines, filter, new Set(collapsed)).rows.map((i) => lines[i].name);

    assert.deepEqual(names(''), ['osc', 'bus', 'uart0', 'i2c', 'uart1']);
    assert.deepEqual(names('', 'bus'), ['osc', 'bus', 'uart1']);
    assert.deepEqual(names('', 'osc', 'bus'), ['osc']);
    // the clocks above a match are shown, but do not count
    assert.deepEqual(names(' UART '), ['osc', 'bus', 'uart0', 'uart1']);
    assert.deepEqual([...treeView(lines, 'uart', new Set()).matches], ['uart0', 'uart1']);
    assert.deepEqual(names('nothing'), []);
});

test('layouts are the same whatever the order of their nodes', () => {
    const a = { n: { x: 1, y: 2 }, m: { x: 3, y: 4, port: true } };
    assert.ok(sameLayout(a, { m: { port: true, x: 3, y: 4 }, n: { y: 2, x: 1 } }));
    assert.ok(!sameLayout(a, { ...a, n: { x: 1, y: 3 } }));
    assert.ok(!sameLayout(a, { ...a, m: { x: 3, y: 4 } }));
    assert.ok(!sameLayout(a, { n: a.n }));
});

test('the tree of a whole chip has every clock once', () => {
    const chip = loadChip(path.join(ROOT, 'src/test/fixtures'), 'model-chip');
    const state = defaultState(chip);
    const lines = clockTree(chip.nodes, state, evaluate(chip, state).freq);
    const clocks = new Set(chip.nodes.map((n) => n.hw ?? n.id));
    assert.equal(lines.length, clocks.size);
    assert.equal(new Set(lines.map((l) => l.name)).size, clocks.size);
});
