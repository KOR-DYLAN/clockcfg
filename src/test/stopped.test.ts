import assert from 'node:assert/strict';
import test from 'node:test';
import { stoppedBy } from '../shared/stopped';
import type { ClockNode, State } from '../shared/types';

const nodes = [
    { id: 'osc', type: 'source' },
    { id: 'pll_a', type: 'pll', in: 'osc', default: 8e8 },
    { id: 'pll_b', type: 'pll', in: 'osc', default: 0 },
    { id: 'div', type: 'divider', in: 'pll_a', default: 2 },
    { id: 'sel', type: 'mux', inputs: ['osc', 'div'], default: 'div' },
    { id: 'gate_on', type: 'gate', in: 'sel', default: true },
    { id: 'gate_off', type: 'gate', in: 'sel', default: false },
    { id: 'behind', type: 'out', in: 'gate_off' },
    { id: 'other', type: 'divider', in: 'pll_b', default: 1 },
].map((n) => ({ label: n.id, ...n }) as ClockNode);

const freq = (running: string[]): Record<string, number> =>
    Object.fromEntries(nodes.map((n) => [n.id, running.includes(n.id) ? 1e6 : 0]));

const stopped = (errors: string[], running: string[], state: State = {}) =>
    Object.fromEntries(
        stoppedBy(nodes, state, {
            freq: freq(running),
            errors: errors.map((id) => ({ id, msg: '' })),
        }),
    );

test('the clocks behind an error, without the ones that are switched off', () => {
    assert.deepEqual(stopped(['pll_a'], ['osc']), { pll_a: ['div', 'sel', 'gate_on'] });
    // the first error is the cause of all
    assert.deepEqual(stopped(['pll_a', 'div'], ['osc']), { pll_a: ['div', 'sel', 'gate_on'] });
});

test('a selector the simulator has switched to another input', () => {
    assert.deepEqual(stopped(['pll_a'], ['osc', 'sel']), { pll_a: ['div', 'gate_on'] });
});

test('clocks that run from somewhere else, or run in spite of the error', () => {
    const state = { sel: 'osc' };
    assert.deepEqual(stopped(['pll_a'], ['osc', 'sel', 'gate_on'], state), { pll_a: ['div'] });
    assert.deepEqual(stopped(['div'], ['osc', 'pll_a', 'div', 'sel', 'gate_on']), {});
    assert.deepEqual(stopped([], ['osc']), {});
});
