import test from 'node:test';
import assert from 'node:assert/strict';
import { findNodes } from '../shared/find-nodes';
import type { ClockNode } from '../shared/types';

const nodes = [
    { id: 'my_uart2_div', label: 'my_uart2_div' },
    { id: 'xuart2', label: 'xuart2' },
    { id: 'my_uart2', label: 'my_uart2' },
    { id: 'uart20', label: 'uart20' },
    { id: 'uart2', label: 'uart2' },
    { id: 'n7', label: 'Serial port' },
] as ClockNode[];

const ids = (query: string): string[] => findNodes(nodes, query).map((n) => n.id);

test('the best fit comes first', () => {
    assert.deepEqual(ids('uart2'), ['uart2', 'uart20', 'my_uart2', 'my_uart2_div', 'xuart2']);
    assert.deepEqual(ids('UART20'), ['uart20']);
});

test('every word has to be there, in any order, also in the label', () => {
    assert.deepEqual(ids('div my'), ['my_uart2_div']);
    assert.deepEqual(ids('port serial'), ['n7']);
    assert.deepEqual(ids('uart2 nothing'), []);
    assert.deepEqual(ids('  '), []);
});
