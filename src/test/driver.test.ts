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
import { driverPllRatio, DriverSession, DriverStore, evaluateWithDriver } from '../lib/driver';
import { BadRequest } from '../lib/solver';
import type { State } from '../shared/types';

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

for (const name of listClkSimTargets()) {
    test(`${name}: the ratio of a PLL can be read and changed`, () => {
        const chip = loadChip(chipsDir, name);
        const session = open(name);
        const st = defaultState(chip);
        const before = evaluateWithDriver(chip, session, st);
        // the library names the fields; the first one is as good as any
        const [id, ratio] = Object.entries(before.pll!)[0];
        const [field, value] = Object.entries(ratio)[0];
        const changed = driverPllRatio(chip, session, st, id, { [field]: value - 2 });
        assert.ok(changed.ok, changed.error);
        // setting that rate finds the same ratio again
        const after = evaluateWithDriver(chip, session, { ...st, [id]: changed.rate });
        assert.deepEqual([after.errors, after.freq[id]], [[], changed.rate]);
        assert.equal(after.pll![id][field], value - 2);

        assert.match(driverPllRatio(chip, session, st, id, { nope: 1 }).error!, /no field/);
        assert.throws(() => driverPllRatio(chip, session, st, 'nope', { [field]: 1 }), BadRequest);
    });
}
