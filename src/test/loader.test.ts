import test from 'node:test';
import assert from 'node:assert/strict';
import { ROOT } from '../lib/paths';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { loadChip, listChips, ChipStore, ChipNotFound } from '../lib/chip-loader';

const real = path.join(ROOT, 'chips');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clockcfg-loader-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

interface TestNode {
    id: string;
    [key: string]: unknown;
}

/** One sheet file plus the layout entries of its nodes. */
interface TestSheet {
    content: unknown;
    positions: string[];
}

function put(relative: string, data: unknown): void {
    const file = path.join(tmp, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data));
}

const sheet = (...nodes: TestNode[]): TestSheet => ({
    content: { nodes },
    positions: nodes.map((n) => n.id),
});

const layoutXml = (ids: string[]): string =>
    `<layout>${ids.map((id) => `<node id="${id}" x="0" y="0"/>`).join('')}</layout>`;

const SRC = { id: 'SRC', type: 'source', freq: 1000, label: 's' };
const DIV = { id: 'DIV', type: 'divider', in: 'SRC', default: 2, label: 'd' };

const meta = (extra: object = {}) => ({
    chip: 'T',
    sheets: [
        { id: 'a', title: 'A', file: 'a.yaml' },
        { id: 'b', title: 'B', file: 'b.yaml' },
    ],
    ...extra,
});

const oneSheet = { chip: 'T', sheets: [{ id: 'a', title: 'A', file: 'a.yaml' }] };

interface Make {
    a?: TestSheet | string;
    b?: TestSheet | null;
    chip?: object;
    layout?: string;
}

/** Write a chip with two sheet files; by default the layout covers all of their nodes. */
function make(name: string, { a = sheet(SRC), b = sheet(DIV), chip, layout }: Make = {}): void {
    put(name + '/chip.yaml', chip ?? meta());
    put(name + '/a.yaml', typeof a === 'string' ? a : a.content);
    if (b) {
        put(name + '/b.yaml', b.content);
    }
    const ids = [...(typeof a === 'string' ? [] : a.positions), ...(b?.positions ?? [])];
    put(name + '/layout.xml', layout ?? layoutXml([...new Set(ids)]));
}

test('the shipped chip merges its files', () => {
    const chip = loadChip(real, 'stm32f407');
    assert.deepEqual(
        [
            chip.sheets.length,
            chip.nodes.length,
            chip.registers.length,
            Object.keys(chip.layout).length,
            chip.plls.length,
        ],
        [2, 15, 4, 15, 1],
    );
    assert.equal(chip.driver, 'stm32f407');
    assert.deepEqual(listChips(real), ['stm32f407']);
});

test('cross-sheet references, unknown and unsafe names', () => {
    make('ok');
    assert.equal(loadChip(tmp, 'ok').nodes[1].sheet, 'b');
    assert.throws(() => loadChip(tmp, 'nope'), ChipNotFound);
    assert.throws(() => loadChip(tmp, '../ok'), ChipNotFound);
});

test('broken files are reported with the file name', () => {
    const badRegister = {
        content: {
            nodes: [SRC],
            registers: [
                {
                    id: 'R',
                    fields: [
                        { name: 'F', bits: [3, 0], node: 'SRC', map: [{ match: '01', value: 1 }] },
                    ],
                },
            ],
        },
        positions: ['SRC'],
    };

    const unquoted = (field: string) => ({
        a: {
            content: `nodes: [{ id: SRC, type: source, freq: 1, label: s }]\nregisters:\n  - ${field}\n`,
            positions: ['SRC'],
        },
    });
    const address = '{ id: R, address: 0x40023808, fields: [] }';
    const match =
        '{ id: R, fields: [{ name: F, bits: [3, 0], node: SRC, map: [{ match: 0111, value: 1 }] }] }';

    const cases: [name: string, files: Make, message: RegExp][] = [
        ['badsyntax', { a: 'nodes: [1' }, /badsyntax\/a\.yaml/],
        ['dupnode', { b: sheet(SRC) }, /b\.yaml: duplicate node id 'SRC' \(also in a\.yaml\)/],
        ['badref', { b: sheet({ ...DIV, in: 'GONE' }) }, /node 'DIV'.*input/],
        ['nolayout', { layout: layoutXml(['SRC']) }, /no position for node 'DIV'/],
        ['stray', { layout: layoutXml(['SRC', 'DIV', 'X']) }, /'X' is not a node/],
        ['badxml', { layout: '<layout>' }, /badxml\/layout\.xml/],
        ['typo', { a: { content: { node: [], nodes: [] }, positions: [] } }, /unknown key 'node'/],
        ['oldkey', { a: { content: { nodes: [], layout: {} }, positions: [] } }, /key 'layout'/],
        ['sheetkey', { a: sheet({ ...SRC, sheet: 'b' }) }, /remove 'sheet'/],
        ['badtype', { a: sheet({ id: 'SRC', type: 'srce', label: 's' }) }, /missing type/],
        ['badport', { a: sheet({ ...SRC, port: 'yes' }) }, /'port' must be/],
        ['badreg', { a: badRegister }, /a\.yaml.*field width/],
        ['dupkey', { a: 'nodes: []\nnodes: []\n' }, /a\.yaml.*unique/],
        ['rawaddress', unquoted(address), /'address' must be a quoted string/],
        ['rawmatch', unquoted(match), /'match' must be a quoted string/],
        ['gate', { a: sheet(SRC, { id: 'G', type: 'gate', label: 'g' }) }, /input 'in'/],
    ];
    for (const [name, files, message] of cases) {
        make(name, files);
        assert.throws(() => loadChip(tmp, name), message, name);
    }

    make('nofile', { b: null });
    assert.throws(() => loadChip(tmp, 'nofile'), /file 'b\.yaml' not found/);

    const evil = { chip: 'T', sheets: [{ id: 'a', title: 'A', file: '../x.yaml' }] };
    make('evil', { b: null, chip: evil });
    assert.throws(() => loadChip(tmp, 'evil'), /bad sheet file name/);

    make('drv', { chip: meta({ driver: '../x' }) });
    assert.throws(() => loadChip(tmp, 'drv'), /'driver'/);
});

test('PLL groups name real nodes of the right type', () => {
    const nodes = [
        SRC,
        { id: 'M', type: 'divider', in: 'SRC', default: 2 },
        { id: 'N', type: 'multiplier', in: 'M', default: 3 },
        { id: 'P', type: 'divider', in: 'N', default: 2 },
    ];
    const check = (name: string, pll: object) => {
        const content = { nodes, plls: [pll] };
        const positions = nodes.map((n) => n.id);
        make(name, { a: { content, positions }, b: null, chip: oneSheet });
        return () => loadChip(tmp, name);
    };
    const good = { id: 'PLL', m: 'M', n: 'N', outputs: ['P'] };
    check('pllok', good)();
    assert.throws(check('pll1', { ...good, m: 'GONE' }), /unknown node/);
    assert.throws(check('pll2', { ...good, m: 'N' }), /must be a divider/);
    assert.throws(check('pll3', { ...good, id: 'M' }), /also a node id/);
    assert.throws(check('pll4', { ...good, outputs: [] }), /'outputs'/);
    assert.throws(check('pll5', { id: 'PLL', m: 'M', n: 'N' }), /missing 'outputs'/);
});

test('node groups name nodes of their own sheet', () => {
    const check = (name: string, ...groups: object[]) => {
        make(name, { a: { content: { nodes: [SRC], groups }, positions: ['SRC'] } });
        return () => loadChip(tmp, name);
    };
    const good = { id: 'G', label: 'Sources', nodes: ['SRC'] };
    assert.deepEqual(check('groupok', good)().groups, [good]);
    assert.throws(check('group1', { ...good, nodes: ['GONE'] }), /unknown node/);
    assert.throws(check('group2', { ...good, nodes: ['DIV'] }), /another sheet/);
    assert.throws(check('group3', good, good), /duplicate group id/);
    assert.throws(check('group4', { ...good, nodes: [] }), /non-empty/);
    assert.throws(check('group5', { ...good, kind: 'x' }), /unknown key 'kind'/);
});

test('ChipStore re-reads changed files', () => {
    make('cache');
    const store = new ChipStore(tmp);
    const first = store.get('cache');
    assert.equal(store.get('cache'), first);
    put('cache/b.yaml', sheet({ ...DIV, default: 40 }).content);
    assert.equal(store.get('cache').nodes[1].default, 40);
    put('cache/b.yaml', 'garbage');
    // a broken edit is not hidden by the cache
    assert.throws(() => store.get('cache'));
});
