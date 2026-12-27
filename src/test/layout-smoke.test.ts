// The sheets chipgen makes: for the model chip, every local chip, and for one that does not exist.
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { ChipStore, loadChip } from '../lib/chip-loader';
import { ROOT } from '../lib/paths';
import { NODE_WIDTH, nodeHeight } from '../shared/node-layout';
import { clockOf, inputsOf, pllCells } from '../shared/structure';
import type { Layout } from '../shared/types';
import { placeSheet } from '../tools/chipgen/layout';
import type { GenNode } from '../tools/chipgen/read-tree';
import { makeSheets, markPorts } from '../tools/chipgen/sheets';

const chipsDir = path.join(ROOT, 'chips');

const chips = [path.join(ROOT, 'src/test/fixtures'), chipsDir].flatMap((dir) =>
    new ChipStore(dir).list().map((name) => [dir, name]),
);

for (const [dir, name] of chips) {
    test(`${name}: nodes do not overlap, clocks and PLL cells stay together`, () => {
        const chip = loadChip(dir, name);
        for (const sheet of chip.sheets) {
            const here = chip.nodes.filter((n) => n.sheet === sheet.id);
            here.forEach((a, i) => {
                const p = chip.layout[a.id];
                for (const b of here.slice(i + 1)) {
                    const q = chip.layout[b.id];
                    const apart =
                        Math.abs(p.x - q.x) >= NODE_WIDTH ||
                        p.y >= q.y + nodeHeight(b) ||
                        q.y >= p.y + nodeHeight(a);
                    assert.ok(apart, `${sheet.id}: ${a.id} and ${b.id}`);
                }
            });
        }

        const sheetOfClock = new Map<string, string>();
        for (const n of chip.nodes) {
            const sheet = sheetOfClock.get(clockOf(n)) ?? n.sheet;
            assert.equal(n.sheet, sheet, n.id);
            sheetOfClock.set(clockOf(n), sheet);
        }
        const byId = new Map(chip.nodes.map((n) => [n.id, n]));
        for (const [id, dividers] of pllCells(chip.nodes)) {
            assert.ok(byId.get(id)!.port, `${id} is a port`);
            for (const d of dividers) {
                assert.equal(d.sheet, byId.get(id)!.sheet, d.id);
                // one with a gate of its own is wired to it: the gate is the output
                const users = chip.nodes.filter((n) => inputsOf(n).includes(d.id));
                const hasGate =
                    users.length === 1 &&
                    users[0].type === 'gate' &&
                    clockOf(users[0]) === clockOf(d);
                assert.equal(!!d.port, !hasGate, `${d.id} is a port`);
                if (hasGate) {
                    const [p, q] = [chip.layout[d.id], chip.layout[users[0].id]];
                    assert.ok(q.x >= p.x + NODE_WIDTH, `${users[0].id} is right of its divider`);
                }
                assert.ok(chip.layout[d.id].x > chip.layout[id].x, `${d.id} is indented`);
                assert.ok(chip.layout[d.id].y > chip.layout[id].y, `${d.id} is below its PLL`);
            }
        }
    });
}

test('a chipset nobody has seen gets sensible sheets', () => {
    const base = { label: '', block: 0 };
    const nodes: GenNode[] = [
        { ...base, id: 'xtal', type: 'source' },
        { ...base, id: 'vco_a', type: 'pll', in: 'xtal' },
        { ...base, id: 'halfspeed', type: 'divider', in: 'vco_a' },
    ];
    for (const [family, count] of [
        ['core', 20],
        ['radio', 30],
    ] as const) {
        for (let i = 0; i < count; i++) {
            const hw = `clk_${family}_u${i}`;
            const inputs = ['xtal', 'vco_a', 'halfspeed'];
            nodes.push(
                { ...base, id: hw + '_sel', type: 'mux', inputs, hw },
                { ...base, id: hw + '_div', type: 'divider', in: hw + '_sel', hw },
                { ...base, id: hw, type: 'gate', in: hw + '_div' },
            );
        }
    }
    markPorts(nodes);
    const sheets = makeSheets(nodes, () => ({ alias: 'main', title: 'Main' }));
    assert.deepEqual(
        sheets.map((s) => [s.id, s.title, s.bands.flatMap((b) => b.clusters.flat()).length]),
        [
            ['main', 'Main \u2014 sources and PLLs', 3],
            ['main_core', 'Main \u2014 core clocks', 60],
            ['main_radio', 'Main \u2014 radio clocks', 90],
        ],
    );
    assert.deepEqual(
        sheets[0].bands.map((b) => b.clusters.map((c) => c.map((n) => n.id))),
        [[['xtal']], [['vco_a', 'halfspeed']]],
    );
    const layout: Layout = {};
    sheets.forEach((s) => placeSheet(s, layout));
    assert.equal(Object.keys(layout).length, nodes.length);
});

test('no chipset is named in the code', () => {
    const chips = new ChipStore(chipsDir).list();
    const files = (dir: string): string[] =>
        fs
            .readdirSync(dir, { withFileTypes: true })
            .flatMap((e) =>
                e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)],
            );
    // comments may give examples
    const code = (file: string): string =>
        fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    for (const file of files(path.join(ROOT, 'src'))) {
        if (!file.includes(`${path.sep}test${path.sep}`)) {
            for (const chip of chips) {
                assert.ok(!code(file).toLowerCase().includes(chip), `${chip} in ${file}`);
            }
        }
    }
});
