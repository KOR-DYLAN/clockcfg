import test from 'node:test';
import assert from 'node:assert/strict';
import { Connection, routeAll } from '../renderer/routing';

const wire = (net: string, x1: number, y1: number, x2: number, y2: number): Connection => ({
    net,
    from: { x: x1, y: y1 },
    to: { x: x2, y: y2 },
    bottom: 500,
});

const arcs = (path: string): number => (path.match(/A/g) ?? []).length;

test('a wire jumps over another clock it crosses', () => {
    // A goes straight right and crosses the vertical run of B
    const { paths } = routeAll([wire('A', 0, 50, 300, 50), wire('B', 100, 0, 200, 100)]);
    assert.equal(paths[0], 'M0,50 H144 A6,6 0 0 1 156,50 H300');
    assert.equal(arcs(paths[1]), 0);
});

test('going left, the arc still bulges upwards', () => {
    const back = wire('A', 300, 0, 100, 20);
    back.bottom = 50;
    const { paths } = routeAll([back, wire('B', 150, 30, 250, 100)]);
    assert.match(paths[0], / A6,6 0 0 0 /);
});

test('wires of one clock are connected, not crossing', () => {
    const { paths, junctions } = routeAll([wire('A', 0, 50, 200, 0), wire('A', 0, 50, 200, 100)]);
    assert.equal(arcs(paths.join()), 0);
    assert.deepEqual(junctions, [{ net: 'A', x: 100, y: 50 }]);
});

test('different clocks in one column get their own lanes', () => {
    const { paths, junctions } = routeAll([wire('A', 0, 0, 200, 100), wire('B', 0, 40, 200, 140)]);
    const column = (path: string): string => /H(\d+) V/.exec(path)![1];
    assert.notEqual(column(paths[0]), column(paths[1]));
    assert.deepEqual(junctions, []);
});

test('a single wire bends in the middle', () => {
    assert.equal(routeAll([wire('A', 0, 0, 100, 40)]).paths[0], 'M0,0 H50 V40 H100');
});

test('the dividers of a PLL branch off one trunk below it', () => {
    const branch = (y: number): Connection => ({
        net: 'pll>',
        from: { x: 20, y: 76 },
        to: { x: 44, y },
        bottom: 500,
        branch: true,
    });
    const { paths, junctions } = routeAll([branch(130), branch(220)]);
    assert.deepEqual(paths, ['M20,76 V130 H44', 'M20,76 V220 H44']);
    assert.deepEqual(junctions, [{ net: 'pll>', x: 20, y: 130 }]);
});
