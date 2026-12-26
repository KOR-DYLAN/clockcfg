import test from 'node:test';
import assert from 'node:assert/strict';
import { type Box, type Direction, nearestBox } from '../shared/nearest';

const at = (id: string, x: number, y: number): Box => ({ id, x, y, width: 180, height: 76 });
//  a   b   c
//  d       e
const boxes = [
    at('a', 0, 0),
    at('b', 300, 0),
    at('c', 600, 0),
    at('d', 20, 120),
    at('e', 600, 120),
];
const go = (from: string, direction: Direction): string | undefined =>
    nearestBox(
        boxes,
        boxes.find((b) => b.id === from)!,
        direction,
    )?.id;

test('arrows go along rows and columns', () => {
    assert.equal(go('a', 'right'), 'b');
    assert.equal(go('c', 'left'), 'b');
    assert.equal(go('a', 'down'), 'd');
    assert.equal(go('e', 'up'), 'c');
    // over the gap in the row rather than up to b
    assert.equal(go('d', 'right'), 'e');
});

test('no box in that direction', () => {
    assert.equal(go('a', 'left'), undefined);
    assert.equal(go('a', 'up'), undefined);
    assert.equal(go('e', 'down'), undefined);
});
