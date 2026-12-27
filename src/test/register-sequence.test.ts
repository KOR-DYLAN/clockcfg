// Register sequences: replayed on a cleared simulator they have to give the same clock.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'node:path';
import { loadChip } from '../lib/chip-loader';
import { ClkSimSession, ClkSimStore, listClkSimTargets } from '../lib/clk-sim';
import { defaultState } from '../lib/clock-model';
import { evaluateWithDriver } from '../lib/driver';
import { DriverStore, hwOf } from '../lib/driver-session';
import { DEFAULT_PREBUILT_LIB_DIR } from '../lib/clk-sim';
import { ROOT } from '../lib/paths';
import { changeSequence, registerSequence } from '../lib/register-sequence';
import { isSourceGate } from '../shared/structure';
import { formatSequence, SEQUENCE_FORMATS, tokenize } from '../shared/register-format';
import type { Chip, ClockNode, RegisterStep, State } from '../shared/types';

/** What a script does with the steps. */
function write(sim: ClkSimSession, blocks: Map<string, number>, steps: RegisterStep[]): void {
    for (const { block, offset, value, mask = 0xffffffff } of steps) {
        const id = blocks.get(block)!;
        const old = mask === 0xffffffff ? 0 : sim.readSfr(id, offset)[1];
        sim.writeSfr(id, offset, ((old & ~mask) | (value & mask)) >>> 0);
    }
}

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

        // the library lists no registers for an oscillator on its own
        const byId = new Map(chip.nodes.map((n) => [n.id, n]));
        const isBare = (n: ClockNode): boolean => {
            const from = n.in === undefined ? undefined : byId.get(n.in);
            return (
                n.type === 'source' ||
                (!!from && isBare(from) && (n.type === 'out' || isSourceGate(from, n)))
            );
        };
        const listed = chip.nodes.filter((n) => !isBare(n));
        const clocks = [...new Set(listed.map(hwOf))];
        const every = Math.ceil(clocks.length / 200);
        let running = 0;
        for (const clock of clocks.filter((_, i) => i % every === 0)) {
            const sequence = registerSequence(chip, session, state, clock);
            assert.ok(sequence.ok, `${clock}: ${sequence.error}`);

            sim.reset();
            for (const n of chip.nodes.filter((n) => n.type === 'source' && n.range)) {
                sim.setRate(sim.idOf(hwOf(n))!, state[n.id] as number);
            }
            write(sim, blocks, sequence.steps);
            assert.equal(sim.getRate(sim.idOf(clock)!)[1], sequence.rate, clock);
            running += sequence.rate > 0 ? 1 : 0;
        }
        assert.ok(running > 20, `${running} clocks run`);
    });

    test(`${name}: clocks that share a register change only their own bits`, () => {
        const chip = loadChip(chipsDir, name);
        const session = drivers.open(name).session!;
        const state = defaultState(chip);
        const sim = libraries.open(name).session!;
        const blocks = new Map(
            sim.sfrBlocks().map(([id]) => [sim.getSfrBlockInfo(id)[1].regMapName, id]),
        );
        const shared = session.exclusive(() => session.sharedRegisters());
        const indexed = session.exclusive(() => session.indexedRegisters());
        for (const [key, clocks] of shared) {
            let used = 0;
            for (const clock of clocks) {
                const { steps, notes } = registerSequence(chip, session, state, clock);
                const own = steps.filter((s) => s.clock === clock);
                const step = own.findLast((s) => `${s.block}+${s.offset}` === key);
                if (indexed.has(key)) {
                    // the value selects the clock, so it is written as a whole
                    assert.equal(step?.mask, undefined, clock);
                    continue;
                }
                assert.ok(step, `${clock}: ${key}`);
                const id = blocks.get(step.block)!;
                evaluateWithDriver(chip, session, { ...state, [clock]: true });
                const held = sim.readSfr(id, step.offset)[1];
                if (!step.mask && step.value & held) {
                    // its rate depends on a setting of another clock: nothing new, and a note
                    assert.equal(step.value & ~held, 0, clock);
                    assert.ok(notes.some((n) => n.startsWith(`${step.register} is shared`)));
                    continue;
                }
                // without a key that every write needs
                const unread = step.mask ? step.value & ~held : 0;
                const mask = (step.mask ?? step.value) & ~unread;
                assert.equal(used & mask, 0, `${clock} overlaps its neighbours`);
                used |= mask;
            }
        }
    });
}

/** Other settings, the same ones for the same seed. */
function varied(chip: Chip, state: State, freq: Record<string, number>, seed: number): State {
    let x = seed;
    const random = (n: number): number => {
        x = (x * 48271) % 0x7fffffff;
        return x % n;
    };
    const out = { ...state };
    for (const n of chip.nodes) {
        const value = state[n.id];
        if (random(5) > 0) {
            continue;
        }
        if (n.type === 'gate') {
            out[n.id] = !value;
        } else if (n.type === 'divider' && n.range) {
            out[n.id] = 1 + random(Math.min(16, n.range[1]));
        } else if (n.type === 'mux') {
            const running = n.inputs!.filter((i) => freq[i] > 0);
            out[n.id] = running[random(running.length)] ?? value;
        } else if (n.type === 'pll' && Number(value) > 0) {
            out[n.id] = [Number(value) / 2, 1e9, 0][random(3)];
        }
    }
    return out;
}

for (const name of listClkSimTargets()) {
    test(`${name}: a change sequence leads from one configuration to another`, () => {
        const chip = loadChip(chipsDir, name);
        const session = drivers.open(name).session!;
        const sim = libraries.open(name).session!;
        const blocks = new Map(
            sim.sfrBlocks().map(([id]) => [sim.getSfrBlockInfo(id)[1].regMapName, id]),
        );
        const indexed = session.exclusive(() => session.indexedRegisters()).size > 0;
        const base = defaultState(chip);
        const { freq } = evaluateWithDriver(chip, session, base);
        assert.deepEqual(changeSequence(chip, session, base, base).steps, []);

        for (let seed = 1; seed <= 6; seed++) {
            const other = varied(chip, base, freq, seed);
            const [from, to] = seed % 2 ? [base, other] : [other, base];
            const { steps, notes } = changeSequence(chip, session, from, to);
            assert.ok(steps.length > 0);
            const incomplete = notes.find((n) => n.startsWith('Not complete'));
            if (indexed && incomplete) {
                // switches with a register for on and another one for off cannot be told apart
                const more = Number(/ and (\d+) more\.$/.exec(incomplete)?.[1] ?? 0);
                assert.ok(more < 10, `seed ${seed}: ${incomplete}`);
            } else if (incomplete) {
                // a setting that the chip lets be written only once
                assert.match(incomplete, /^Not complete: 1 register /, `seed ${seed}`);
            }

            // on a simulator that has the first settings
            const load = (state: State): void => {
                evaluateWithDriver(chip, session, state);
            };
            const clocks = [...new Set(chip.nodes.map(hwOf))].map((c) => sim.idOf(c)!);
            const rates = (): string =>
                clocks.map((id) => `${sim.getRate(id)[1]}/${sim.getEnable(id)[1]}`).join();
            load(to);
            const wanted = rates();
            load(from);
            write(sim, blocks, steps);
            // the note is there if, and only if, it does not lead to the second settings
            assert.equal(rates() === wanted, !incomplete, `seed ${seed}: ${incomplete}`);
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
