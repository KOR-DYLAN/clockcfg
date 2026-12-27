// The addon, the host side and whatever clk_sim libraries are installed (needs `npm run build`).
import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
    CLK_SIM_CAP_RATE,
    CLK_SIM_NODE,
    CLK_SIM_OK,
    CLK_SIM_PARAM_F_RATIO,
    ClkSimStore,
    DEFAULT_PREBUILT_LIB_DIR,
    listClkSimTargets,
} from '../lib/clk-sim';
import { ROOT } from '../lib/paths';
import { loadChip } from '../lib/chip-loader';
import { defaultState } from '../lib/clock-model';
import { driverPll, driverRate, evaluateWithDriver, pllRatesOf, rateNode } from '../lib/driver';
import { DriverSession, DriverStore } from '../lib/driver-session';
import { exportMemory, importMemory } from '../lib/memory-image';
import type { Word } from '../shared/types';
import { BadRequest, solve } from '../lib/solver';
import { registerSequence } from '../lib/register-sequence';
import { pllSettings } from '../shared/pll-params';
import type { Chip, PllInfo, PllParams, State } from '../shared/types';

const libDir = DEFAULT_PREBUILT_LIB_DIR;
const store = new DriverStore(libDir);
const chipsDir = path.join(ROOT, 'chips');

function open(name: string): DriverSession {
    const { session, why } = store.open(name);
    assert.ok(session, why);
    return session;
}

test('loading problems are reported, not fatal', () => {
    assert.match(store.open('nope').why!, /not found/);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clockcfg-sim-'));
    const garbage = new DriverStore(dir);
    fs.writeFileSync(garbage.fileFor('garbage'), 'no library');
    assert.match(garbage.open('garbage').why!, /cannot load/);

    const noAddon = new DriverStore(dir, '/nonexistent.node');
    assert.match(noAddon.open('garbage').why!, /addon not built/);
    fs.rmSync(dir, { recursive: true, force: true });
});

for (const name of listClkSimTargets()) {
    test(`${name}: the library describes the parameters of its nodes`, () => {
        const sim = new ClkSimStore(libDir).open(name).session!;
        sim.exclusive(() => {
            sim.reset();
            let described = 0;
            for (const clock of sim.nodeNames()) {
                const id = sim.idOf(clock)!;
                const [status, params] = sim.getParams(id);
                assert.equal(status, CLK_SIM_OK, clock);
                if (!params.length) {
                    assert.equal(sim.setParams(id, { nope: 1 }), CLK_SIM_NODE, clock);
                    continue;
                }
                described++;
                assert.ok(sim.getNodeInfo(id)[1].caps & CLK_SIM_CAP_RATE, clock);
                assert.equal(new Set(params.map((p) => p.name)).size, params.length, clock);
                assert.ok(
                    params.some((p) => p.flags & CLK_SIM_PARAM_F_RATIO),
                    clock,
                );
                assert.equal(sim.setParams(id, { nope: 1 }), CLK_SIM_NODE, clock);
                const [settled, us] = sim.getSettleTime(id);
                assert.ok(settled === CLK_SIM_OK && us > 0, clock);

                // some PLLs cannot be set; the others keep what is written
                const [, { max }] = sim.getRateRange(id);
                if (sim.setEnable(id, true)[0] || sim.setRate(id, max || 1e9)[0]) {
                    continue;
                }
                const [before, rate] = [sim.getParams(id)[1], sim.getRate(id)[1]];
                assert.equal(sim.setParams(id, {}), CLK_SIM_OK, clock);
                assert.deepEqual(sim.getParams(id)[1], before, clock);
                assert.equal(sim.getRate(id)[1], rate, clock);
            }
            assert.ok(described > 0);
        });
    });
}

for (const name of listClkSimTargets()) {
    test(`${name}: the generated chip matches its library`, () => {
        const chip = loadChip(chipsDir, name);
        assert.equal(chip.driver, name);
        const session = open(name);
        const st = defaultState(chip);

        const first = evaluateWithDriver(chip, session, st);
        assert.equal(first.engine, 'driver');
        assert.deepEqual(first.errors, []);
        assert.deepEqual(first.notes, []);
        // the library keeps its configuration: a second run must not depend on the first
        assert.deepEqual(evaluateWithDriver(chip, session, st).freq, first.freq);
    });
}

for (const name of listClkSimTargets()) {
    test(`${name}: the result does not depend on earlier settings`, () => {
        const chip = loadChip(chipsDir, name);
        const session = open(name);
        const st = defaultState(chip);
        const first = evaluateWithDriver(chip, session, st);

        const muxes = chip.nodes.filter((n) => n.type === 'mux');
        // a sample, if the chip has many
        const step = Math.ceil(muxes.length / 100);
        for (const mux of muxes.filter((_, i) => i % step === 0)) {
            // every mux input in turn, together with another divider value
            const divider = chip.nodes.find((n) => n.type === 'divider' && n.hw === mux.hw);
            for (const input of mux.inputs!.filter((i) => first.freq[i] > 0).slice(0, 4)) {
                const changed: State = { ...st, [mux.id]: input };
                if (divider?.range && mux.hw) {
                    changed[divider.id] = divider.range[1];
                }
                const r = evaluateWithDriver(chip, session, changed);
                assert.deepEqual(r.errors, [], `${mux.id} = ${input}`);
                // the library may take another input than the one asked for, but says so
                for (const note of r.notes!) {
                    assert.match(note.msg, / instead of /, mux.id);
                }
            }
        }
        assert.deepEqual(evaluateWithDriver(chip, session, st), first);
    });
}

/** `hz`, or the highest rate of a PLL that cannot run as fast. */
const within = (chip: Chip, pll: string, hz: number): number =>
    Math.min(hz, chip.nodes.find((n) => n.id === pll)!.range?.[1] ?? hz);

const ratioOf = (info: PllInfo): PllParams =>
    Object.fromEntries(
        info.fields.filter((f) => f.group === 'ratio').map((f) => [f.name, f.value]),
    );

for (const name of listClkSimTargets()) {
    test(`${name}: a PLL that is off can be turned on by its ratio`, () => {
        const chip = loadChip(chipsDir, name);
        const session = open(name);
        const plls = chip.nodes.filter((n) => n.type === 'pll').map((n) => n.id);
        const allOff = { ...defaultState(chip), ...Object.fromEntries(plls.map((id) => [id, 0])) };
        const off = evaluateWithDriver(chip, session, allOff);
        const settable = plls.filter((id) => off.pll![id]);
        assert.ok(settable.length > 0);
        for (const id of settable) {
            // a ratio this PLL can have
            const on = evaluateWithDriver(chip, session, {
                ...allOff,
                [id]: within(chip, id, 1e9),
            });
            const params = ratioOf(on.pll![id]);
            assert.ok(
                Object.values(params).some((v) => v !== 0),
                id,
            );
            assert.deepEqual(Object.keys(ratioOf(off.pll![id])), Object.keys(params), id);

            const set = driverPll(chip, session, allOff, id, { params });
            assert.ok(set.ok, `${id}: ${set.error}`);
            const state = { ...allOff, ...pllSettings(id, set.rate, set.params) };
            assert.deepEqual(
                ratioOf(evaluateWithDriver(chip, session, state).pll![id]),
                params,
                id,
            );
        }
    });

    test(`${name}: settings survive an export to memory and the import`, () => {
        const chip = loadChip(chipsDir, name);
        const session = open(name);
        const st = defaultState(chip);
        // other settings: every PLL at another rate or off, gates toggled, dividers changed
        const wanted = { ...st };
        chip.nodes.forEach((n, i) => {
            if (n.type === 'gate' && i % 3 === 0) {
                wanted[n.id] = !st[n.id];
            } else if (n.type === 'divider' && n.range && i % 2) {
                wanted[n.id] = n.range[0] + (i % (n.range[1] - n.range[0] + 1));
            } else if (n.type === 'pll' && Number(st[n.id]) > 0 && !n.summary_rate) {
                wanted[n.id] = i % 4 ? within(chip, n.id, 1.2e9) : 0;
            }
        });
        const image = exportMemory(chip, session, wanted);
        if (session.exclusive(() => session.indexedRegisters()).size) {
            // no dump of such a chip holds all settings: that has to be said, both ways
            assert.ok(image.notes.some((n) => n.startsWith('Not complete')));
            const words = image.registers[0].map(([offset, value]): Word => [
                image.map.blocks[0].bases[0] + offset,
                value,
            ]);
            const { notes } = importMemory(chip, session, st, words, 0);
            assert.ok(notes.some((n) => n.startsWith('Not complete')));
            return;
        }
        for (const [path] of image.map.paths.entries()) {
            const words = image.registers.flatMap((registers, block) =>
                registers.map(([offset, value]): Word => [
                    image.map.blocks[block].bases[path] + offset,
                    value,
                ]),
            );
            const loaded = importMemory(chip, session, st, [...words, [0, 1]], path);
            assert.deepEqual([loaded.ok, loaded.ignored, loaded.notes], [true, 1, []]);
            const again = exportMemory(chip, session, loaded.state);
            assert.deepEqual(again.registers, image.registers);
            assert.deepEqual(
                evaluateWithDriver(chip, session, loaded.state).freq,
                evaluateWithDriver(chip, session, wanted).freq,
            );
        }
        // nothing changes with the present registers, or without any
        const same = exportMemory(chip, session, st);
        const [offset, value] = same.registers[0][0];
        const word: Word = [same.map.blocks[0].bases[0] + offset, value];
        assert.deepEqual(importMemory(chip, session, st, [word]).changes, []);
        assert.equal(importMemory(chip, session, st, [[0, 1]]).ok, false);
    });

    test(`${name}: known clock limits are the rates the library takes`, () => {
        const chip = loadChip(chipsDir, name);
        const session = open(name);
        const limits = Object.entries(session.limits(chip));
        assert.ok(limits.length);
        for (const [id, { min, max }] of limits) {
            const takes = (hz: number): boolean => session.determineRate(id, hz)[0] === CLK_SIM_OK;
            assert.deepEqual(
                // the limit is in whole Hz, rounded down
                [min! - 1, takes(min!) ? min! : min! + 1, max!, max! + 1].map(takes),
                [false, true, true, false],
                id,
            );
        }
    });

    test(`${name}: a rate entered in the wrong unit is one error with a correction`, () => {
        const chip = loadChip(chipsDir, name);
        const session = open(name);
        const st = defaultState(chip);
        const usual = evaluateWithDriver(chip, session, st);
        const plls = Object.keys(usual.pll!).filter((id) => Number(st[id]) > 0);
        assert.ok(plls.length);
        for (const id of plls) {
            const hz = st[id] as number;
            const wrong = evaluateWithDriver(chip, session, { ...st, [id]: hz * 1e6 });
            assert.deepEqual(
                wrong.errors.map((e) => [e.id, e.suggest]),
                [[id, hz]],
            );
            assert.ok(wrong.pll![id], 'the ratio can still be set');
            const rate = driverRate(chip, session, st, id, hz * 1e6, true);
            assert.deepEqual([rate.ok, rate.suggest], [false, hz]);
        }
    });

    test(`${name}: the ratio of a PLL can be read and changed`, () => {
        const chip = loadChip(chipsDir, name);
        const session = open(name);
        const st = defaultState(chip);
        const before = evaluateWithDriver(chip, session, st);
        // the library names the fields; the first one is as good as any
        const [id, info] = Object.entries(before.pll!).find(([pll]) => Number(st[pll]) > 0)!;
        const { name: field, value, min, max } = info.fields[0];
        assert.ok(min! <= value && value <= max!);
        const changed = driverPll(chip, session, st, id, { params: { [field]: value - 2 } });
        assert.ok(changed.ok, changed.error);
        assert.equal(changed.params[field], value - 2);

        const state = { ...st, ...pllSettings(id, changed.rate, changed.params) };
        const after = evaluateWithDriver(chip, session, state);
        assert.deepEqual([after.errors, after.notes, after.freq[id]], [[], [], changed.rate]);
        assert.equal(after.pll![id].fields[0].value, value - 2);

        // another rate wins over the ratio that was stored
        const moved = evaluateWithDriver(chip, session, { ...state, [id]: st[id] });
        assert.deepEqual([moved.errors, moved.freq[id]], [[], before.freq[id]]);
        assert.deepEqual(ratioOf(moved.pll![id]), ratioOf(info));

        const bad = (params: PllParams) => driverPll(chip, session, st, id, { params });
        assert.match(bad({ nope: 1 }).error!, /no field/);
        assert.match(
            bad({ [field]: max! + 1 }).error!,
            /is not possible, only \d+ to|not possible: /,
        );
        assert.throws(() => driverPll(chip, session, st, 'nope', {}), BadRequest);
    });

    test(`${name}: spread spectrum is stored and written to the registers`, () => {
        const chip = loadChip(chipsDir, name);
        const session = open(name);
        const st = defaultState(chip);
        const plls = Object.entries(evaluateWithDriver(chip, session, st).pll!);
        const others = plls.filter(([, info]) => !info.spread);
        assert.ok(others.every(([, info]) => info.fields.every((f) => f.group === 'ratio')));

        const able = plls.filter(([pll, i]) => i.spread && Number(st[pll]) > 0);
        let done = 0;
        for (const [id, info] of able) {
            const enable = info.fields.find((f) => f.group === 'spread' && f.max === 1)!.name;
            const wanted = { freq: 50000, depth: 5000 };
            const set = driverPll(chip, session, st, id, { spread: wanted });
            if (!set.ok) {
                // some ratios leave no room for it
                assert.match(set.error!, /^not possible: /);
                continue;
            }
            const off = { ...st, ...pllSettings(id, set.rate, set.params) };
            assert.equal(evaluateWithDriver(chip, session, off).pll![id].spread!.on, false);

            const on = driverPll(chip, session, off, id, { params: { [enable]: 1 } });
            if (!on.ok) {
                assert.match(on.error!, /^not possible: /);
                continue;
            }
            const state = { ...off, ...pllSettings(id, on.rate, on.params) };
            const result = evaluateWithDriver(chip, session, state);
            const spread = result.pll![id].spread!;
            assert.deepEqual([result.errors, result.freq[id], spread.on], [[], set.rate, true]);
            assert.ok(Math.abs(spread.freq - wanted.freq) < wanted.freq / 5, `${spread.freq} Hz`);
            assert.ok(Math.abs(spread.depth - wanted.depth) < wanted.depth / 5, `${spread.depth}`);
            assert.deepEqual(ratioOf(result.pll![id]), ratioOf(info));

            const writes = (s: State) =>
                registerSequence(chip, session, s, id).steps.map((w) => [w.offset, w.value]);
            assert.notDeepEqual(writes(state), writes(off));

            // it stays when only the rate changes
            const moved = evaluateWithDriver(chip, session, { ...state, [id]: Number(st[id]) / 2 });
            assert.deepEqual([moved.errors, moved.pll![id].spread!.on], [[], true]);
            done++;
        }
        assert.ok(done > 0 || !able.length, 'no PLL took it');
    });
}

test('Solve sets a PLL of an installed library to another rate', () => {
    for (const name of listClkSimTargets(libDir)) {
        if (!fs.existsSync(path.join(chipsDir, name))) {
            continue;
        }
        const chip = loadChip(chipsDir, name);
        const session = open(name);
        const plls = pllRatesOf(chip, session);
        const verify = (state: State) => evaluateWithDriver(chip, session, state);
        const now = verify(defaultState(chip)).freq;
        const pll = chip.nodes.find((n) => {
            const range = n.type === 'pll' && now[n.id] > 0 ? plls.range(n.id) : undefined;
            return range && range.min <= now[n.id] / 2;
        });
        if (!pll) {
            continue;
        }
        const freq = Math.round(now[pll.id] / 2);
        const r = solve(chip, { targets: [{ node: pll.id, freq }] }, verify, plls);
        assert.ok(r.solutions.length, `${name}: no answer`);
        assert.equal(verify(r.solutions[0].state).errors.length, 0);
        assert.ok(Math.abs(r.solutions[0].freq[pll.id] - freq) <= freq * 0.05);
    }
});

test('the rate of a gate is set at the clock that decides it', () => {
    for (const name of listClkSimTargets(libDir)) {
        if (!fs.existsSync(path.join(chipsDir, name))) {
            continue;
        }
        const chip = loadChip(chipsDir, name);
        const session = open(name);
        const st = defaultState(chip);
        const now = evaluateWithDriver(chip, session, st).freq;
        const gates = chip.nodes.filter((n) => n.type === 'gate' && now[n.id] > 0);
        const step = Math.ceil(gates.length / 60);
        let done = 0;
        for (const gate of gates.filter((_, i) => i % step === 0)) {
            const half = Math.round(now[gate.id] / 2);
            const target = rateNode(chip, session, gate.id, half);
            if (target === undefined) {
                continue;
            }
            const set = driverRate(chip, session, st, target, half, true);
            if (!set.ok) {
                continue;
            }
            const after = evaluateWithDriver(chip, session, set.state).freq;
            assert.ok(Math.abs(after[gate.id] - set.rate) <= 1, `${gate.id} by ${target}`);
            done++;
            if (target !== gate.id) {
                assert.ok(!session.canSetRate(gate.id, half), gate.id);
            }
        }
        assert.ok(done > 0, name);
    }
});

for (const name of listClkSimTargets()) {
    test(`${name}: a rate turns a PLL on`, (t) => {
        const chip = loadChip(chipsDir, name);
        const session = open(name);
        const st = defaultState(chip);
        const plls = Object.keys(evaluateWithDriver(chip, session, st).pll!);
        if (!plls.length) {
            t.skip('no PLL that can be set');
            return;
        }
        for (const id of plls) {
            const node = chip.nodes.find((n) => n.id === id)!;
            const rate = node.range ? Math.round(node.range[1] / 2) : 1000e6;
            const off = { ...st, [id]: 0 };
            const asked = driverRate(chip, session, off, id, rate, false);
            const set = driverRate(chip, session, off, id, rate, true);
            assert.ok(asked.ok && set.ok, id);
            assert.equal(asked.rate, set.rate, id);
            assert.ok(Math.abs(set.rate - rate) <= rate * 0.05, `${id}: ${set.rate}`);
            assert.equal(set.state![id], set.rate, id);
            assert.equal(evaluateWithDriver(chip, session, set.state!).freq[id], set.rate, id);
        }
    });
}
