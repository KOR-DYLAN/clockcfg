import assert from 'node:assert/strict';
import test from 'node:test';
import {
    addressInName,
    binaryOf,
    type BlockImage,
    isBinary,
    MEMORY_FORMATS,
    parseMemoryText,
    registerRanges,
    wordsOfBinary,
} from '../shared/memory-text';
import type { Word } from '../shared/types';

const words = (text: string): Word[] => {
    const { words, problems } = parseMemoryText(text);
    assert.deepEqual(problems, [], text);
    return words;
};
const one: Word[] = [[0x40001000, 0x12]];
const row: Word[] = [
    [0x40001000, 1],
    [0x40001004, 0x200],
];

test('logs with one address and value per line', () => {
    for (const line of [
        '0x40001000 0x12',
        '0x40001000: 0x00000012',
        '[0x40001000] = 0x12',
        'addr=0x40001000, val=0x12',
        '[   12.345678] clk: addr: 0x40001000 value: 0x12 (18)',
        'read addr 0x40001000 mask 0xff val 0x12',
        'addr: 0x40001000 val: 00000012',
        'devmem 0x40001000 32 0x12',
        'mw.l 0x40001000 0x12 1',
        'Data.Set A:0x40001000 %Long 0x12',
        '0x40001000 0x12 // comment 0x99',
        '0x40001000 <clk+0x10>: 0x12',
    ]) {
        assert.deepEqual(words(line), one, line);
    }
});

test('rows of dumps', () => {
    for (const line of [
        '40001000: 00000001 00000200    ........',
        '0x40001000:\t0x00000001\t0x00000200',
        '0x40001000: 00000001 00000200',
        'SD:40001000|>00000001 00000200',
        '0000000040001000: 00000001 00000200',
        '40001000  01 00 00 00 00 02 00 00  |........|',
    ]) {
        assert.deepEqual(words(line), row, line);
    }
});

test('other lines are skipped, unclear ones are reported', () => {
    assert.deepEqual(words('U-Boot 2024.01\n\nboot ok\n123456 done\n# 0x40001000 0x1'), []);
    const lines = (text: string): number[] => parseMemoryText(text).problems.map((p) => p.line);
    // ten or sixteen?
    assert.deepEqual(lines('ok\naddr: 0x40001000 val: 10'), [2]);
    assert.deepEqual(lines('0x40001000 from 0x1 to 0x2'), [1]);
    assert.deepEqual(lines('0x40001002 0x1'), [1]);
    assert.deepEqual(lines('0x40001000 0x100000000'), [1]);
    assert.deepEqual(parseMemoryText('addr: 0x40001000 val: 10').words, []);
});

test('Intel HEX: checksums, and words that are not complete', () => {
    const good = ':020000044000BA\n:04100000120000 00DA\n:00000001FF'.replace(' ', '');
    assert.deepEqual(words(good), one);
    assert.equal(parseMemoryText(good.replace('DA', 'DB')).problems.length, 1);
    assert.equal(parseMemoryText(':020000044000BA\n:021000001200DC').problems.length, 1);
});

const images: BlockImage[] = [
    {
        name: 'A',
        base: 0x4000fff0,
        size: 0x40,
        registers: [
            [0, 0x12345678],
            [4, 0xffffffff],
            [0x10, 1],
            [0x24, 0x80000000],
        ],
    },
    { name: 'B', base: 0x90000000, size: 8, registers: [[4, 7]] },
];
const expected = images.flatMap((b) => b.registers.map(([o, v]): Word => [b.base + o, v]));

test('every text format can be read again', () => {
    for (const format of MEMORY_FORMATS.filter((f) => f.id !== 'bin')) {
        const got = new Map(words(format.text(images)));
        for (const [address, value] of expected) {
            assert.equal(got.get(address), value, format.id);
        }
        // what was added is empty
        const sum = (list: Iterable<number>): number => [...list].reduce((a, b) => a + b, 0);
        assert.equal(sum(got.values()), sum(expected.map(([, v]) => v)), format.id);
    }
});

test('binary files', () => {
    const bytes = binaryOf(images[0]);
    assert.deepEqual([bytes.length, bytes[0], bytes[3]], [0x40, 0x78, 0x12]);
    assert.ok(isBinary(bytes));
    const read = wordsOfBinary(bytes, images[0].base).filter(([, v]) => v);
    assert.deepEqual(read, expected.slice(0, 4));
    assert.equal(addressInName('dump_0x40001000.bin'), 0x40001000);
    assert.equal(addressInName('dump.bin'), undefined);

    const map = {
        paths: ['a', 'b'],
        blocks: [{ name: 'A', title: '', size: 0x100, bases: [0x1000, 0x8000] }],
    };
    assert.deepEqual(registerRanges(map, 0x0, 0x2000), [{ from: 0x1000, to: 0x1100 }]);
    assert.deepEqual(registerRanges(map, 0x1080, 0x7000), [
        { from: 0, to: 0x80 },
        { from: 0x6f80, to: 0x7000 },
    ]);
    assert.deepEqual(registerRanges(map, 0x2000, 0x100), []);
});
