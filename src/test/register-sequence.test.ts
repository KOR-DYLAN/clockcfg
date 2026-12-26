// Register sequences: replayed on a cleared simulator they have to give the same clock.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'node:path';
import { loadChip } from '../lib/chip-loader';
import { ClkSimStore, listClkSimTargets } from '../lib/clk-sim';
import { defaultState } from '../lib/clock-model';
import { DriverStore, hwOf } from '../lib/driver';
import { DEFAULT_PREBUILT_LIB_DIR } from '../lib/clk-sim';
import { ROOT } from '../lib/paths';
import { registerSequence } from '../lib/register-sequence';
import { formatSequence, SEQUENCE_FORMATS, tokenize } from '../shared/register-format';
import type { RegisterStep } from '../shared/types';

const drivers = new DriverStore(DEFAULT_PREBUILT_LIB_DIR);
const libraries = new ClkSimStore();
const chipsDir = path.join(ROOT, 'chips');

for (const name of listClkSimTargets()) {
    test(`${name}: a replayed sequence gives the clock`, () => {
        const chip = loadChip(chipsDir, name);
        const session = drivers.open(name).session!;
        const sim = libraries.open(name).session!;
        const state = defaultState(chip);
        const blocks = new Map<string, number>();
        for (let id = 0; ; id++) {
            const [status, info] = sim.getSfrBlockInfo(id);
            if (status !== 0) {
                break;
            }
            blocks.set(info.regMapName, id);
        }

        const clocks = [...new Set(chip.nodes.filter((n) => n.type !== 'source').map(hwOf))];
        const every = Math.ceil(clocks.length / 200);
        let running = 0;
        for (const clock of clocks.filter((_, i) => i % every === 0)) {
            const sequence = registerSequence(chip, session, state, clock);
            assert.ok(sequence.ok, `${clock}: ${sequence.error}`);

            sim.reset();
            for (const n of chip.nodes.filter((n) => n.type === 'source' && n.range)) {
                sim.setRate(sim.idOf(hwOf(n))!, state[n.id] as number);
            }
            const memory = new Map<number, number>();
            for (const s of sequence.steps) {
                const mask = s.mask ?? 0xffffffff;
                const old = memory.get(s.address) ?? 0;
                const value = ((old & ~mask) | (s.value & mask)) >>> 0;
                memory.set(s.address, value);
                sim.writeSfr(blocks.get(s.block)!, s.offset, value);
            }
            assert.equal(sim.getRate(sim.idOf(clock)!)[1], sequence.rate, clock);
            running += sequence.rate > 0 ? 1 : 0;
        }
        assert.ok(running > 20, `${running} clocks run`);
    });

    test(`${name}: clocks that share a register change only their own bits`, () => {
        const chip = loadChip(chipsDir, name);
        const session = drivers.open(name).session!;
        const state = defaultState(chip);
        const shared = session.exclusive(() => session.sharedRegisters());
        for (const clocks of shared.values()) {
            let used = 0;
            for (const clock of clocks) {
                const { steps } = registerSequence(chip, session, state, clock);
                const mask = steps.at(-1)!.mask;
                assert.ok(mask, clock);
                assert.equal(used & mask, 0, `${clock} overlaps its neighbours`);
                used |= mask;
            }
        }
    });
}

test('formats', () => {
    const step = { block: 'CMU', detail: 'enable=1', offset: 0x10, address: 0x40000010 };
    const steps: RegisterStep[] = [
        { ...step, clock: 'pll', register: 'RATIO', value: 0x80000403, wait: 250 },
        { ...step, clock: 'pll', register: 'RATIO', value: 0x1, wait: 1 },
        { ...step, clock: 'gate', register: 'MASK', value: 0xf, mask: 0x4, wait: 1 },
    ];
    const text = Object.fromEntries(
        SEQUENCE_FORMATS.map((f) => [f.id, formatSequence(f, steps, ['title']).split('\n')]),
    );
    const has = (id: string, ...lines: string[]): void =>
        lines.forEach((l) =>
            assert.ok(text[id].includes(l), `${id}: ${l}\n${text[id].join('\n')}`),
        );
    has('text', '[0x40000010] = 0x80000403', 'wait 250 us');
    has('text', '[0x40000010] = ([0x40000010] & 0xFFFFFFFB) | 0x00000004');
    has('c', 'REG32(0x40000010) = 0x80000403U;', 'udelay(250);', 'udelay(1);');
    has('uboot', 'mw.l 0x40000010 0x80000403 1', 'sleep 0.001');
    has('uboot', 'setexpr.l regval *0x40000010 \\& 0xFFFFFFFB', 'mw.l 0x40000010 ${regval} 1');
    has('t32', 'Data.Set A:0x40000010 %Long 0x80000403', 'WAIT 1.ms');
    has('devmem', 'devmem 0x40000010 32 0x80000403');
    has(
        'devmem',
        'devmem 0x40000010 32 $(( ($(devmem 0x40000010 32) & 0xFFFFFFFB) | 0x00000004 ))',
    );
    has('openocd', 'mww 0x40000010 0x80000403', 'sleep 1');
    for (const f of SEQUENCE_FORMATS) {
        const plain = formatSequence(f, steps, ['title']);
        const tokens = tokenize(f, plain, steps);
        assert.equal(tokens.map((t) => t.text).join(''), plain, f.id);
        const kinds = (kind: string): string[] =>
            tokens.filter((t) => t.kind === kind).map((t) => t.text);
        assert.ok(kinds('address').length >= 3, f.id);
        assert.ok(
            kinds('address').every((a) => a === '0x40000010'),
            f.id,
        );
        assert.ok(
            kinds('number').some((n) => n.startsWith('0x80000403')),
            f.id,
        );
        assert.ok(kinds('command').length > 0 && kinds('section').length === 2, f.id);
    }
    assert.equal(text.devmem[0], '#!/bin/sh');
    // no wait after the last write, and none of 1 us in the ms tools
    assert.equal(text.t32.filter((l) => l.startsWith('WAIT')).length, 1);
    assert.equal(text.c.filter((l) => l.startsWith('udelay')).length, 2);
});
