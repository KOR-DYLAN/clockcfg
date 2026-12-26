import test from 'node:test';
import assert from 'node:assert/strict';
import { clockList } from '../shared/clock-list';
import type { ClockNode, EvalResult } from '../shared/types';

const node = (n: Partial<ClockNode> & { id: string; type: ClockNode['type'] }): ClockNode => ({
    label: n.id,
    sheet: 'a',
    ...n,
});

const nodes = [
    node({ id: 'osc', type: 'source', freq: 24e6 }),
    node({ id: 'pll', type: 'pll', in: 'osc', default: 1200e6 }),
    // one clock drawn as three nodes
    node({ id: 'clk_sel', type: 'mux', inputs: ['osc', 'pll'], default: 'pll', hw: 'clk' }),
    node({ id: 'clk_div', type: 'divider', in: 'clk_sel', default: 4, hw: 'clk' }),
    node({ id: 'clk', type: 'gate', in: 'clk_div', default: true }),
    node({ id: 'x2', type: 'multiplier', in: 'clk', default: 2 }),
];
const rates = { osc: 24e6, pll: 1200e6, clk_sel: 1200e6, clk_div: 300e6, clk: 0, x2: 0 };

function result(spreadOn: boolean): EvalResult {
    return {
        freq: rates,
        freq_hw: { ...rates, clk: 300e6, x2: 600e6 },
        errors: [{ id: 'clk_div', msg: 'too fast' }],
        registers: [],
        pll: {
            pll: {
                fields: [
                    { name: 'n', group: 'ratio', value: 50 },
                    { name: 'mod', group: 'spread', value: 7 },
                ],
                spread: { on: spreadOn, freq: 31250, depth: 1 },
            },
        },
    } as unknown as EvalResult;
}

test('one row per clock with its settings, rates, limits and errors', () => {
    const limitOf = (n: ClockNode) => (n.id === 'clk' ? { max: 200e6 } : {});
    const [head, ...rows] = clockList(nodes, { clk: false }, result(false), limitOf);
    assert.ok(rows.every((row) => row.length === head.length));
    assert.deepEqual(
        rows.map((row) => row.join('|')),
        [
            'osc|0||on|24000000|24000000||||||',
            'pll|1|osc|on|1200000000|1200000000|||n=50|||',
            'clk|2|pll|off|0|300000000|4||||200000000|too fast',
            'x2|3|clk|no input|0|600000000||2||||',
        ],
    );
});

test('the settings inside a PLL: modulation only if it is on, none if the PLL is off', () => {
    const text = (state: object, spread: boolean): string =>
        clockList(nodes, { ...state }, result(spread), () => ({}))[2][8];
    assert.equal(text({}, true), 'n=50 mod=7');
    assert.equal(text({ pll: 0 }, true), '');
});
