// The addon, the host side and the example driver (needs `npm run build`).
import test from 'node:test';
import assert from 'node:assert/strict';
import { ROOT } from '../lib/paths';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { loadChip } from '../lib/chip-loader';
import { evaluate, defaultState } from '../lib/clock-model';
import { DriverSession, DriverStore, evaluateWithDriver, driverRate, EXT } from '../lib/driver';
import { BadRequest } from '../lib/solver';

const chip = loadChip(path.join(ROOT, 'chips'), 'stm32f407');
const driverDir = path.join(ROOT, 'build', 'drivers');
const store = new DriverStore(driverDir);

function open(): DriverSession {
    const { session, why } = store.open('stm32f407');
    assert.ok(session, why);
    return session;
}

function rate(session: DriverSession, id: string): number {
    const [status, hz] = session.getRate(id);
    assert.equal(status, 0);
    return hz;
}

const [OK, EINVAL, ENOENT, ENOTSUP, ERANGE] = [0, -1, -2, -3, -4];

test('loading problems are reported, not fatal', () => {
    assert.match(store.open('nope').why!, /not found/);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clockcfg-drv-'));
    fs.writeFileSync(path.join(dir, 'clkdrv_garbage' + EXT), 'this is not a library');
    assert.match(new DriverStore(dir).open('garbage').why!, /cannot load/);
    fs.rmSync(dir, { recursive: true, force: true });

    const badAbi = new DriverStore(path.join(ROOT, 'build', 'test-drivers'));
    assert.match(badAbi.open('badabi').why!, /ABI/);

    const noAddon = new DriverStore(driverDir, '/nonexistent.node');
    assert.match(noAddon.open('stm32f407').why!, /addon not built/);
});

test('the eleven operations', () => {
    const s = open();
    assert.equal(rate(s, 'SYSCLK'), 168000000);
    assert.equal(s.getRate('NOPE')[0], ENOENT);
    assert.deepEqual(s.getMux('SYSCLK'), [OK, 'PLLP']);
    assert.equal(s.setMux('SYSCLK', 'HSE')[0], OK);
    assert.equal(rate(s, 'SYSCLK'), 8000000);
    assert.equal(s.setMux('SYSCLK', 'PLLQ')[0], EINVAL);
    assert.equal(s.setMux('HCLK', 'HSE')[0], ENOTSUP);
    s.setMux('SYSCLK', 'PLLP');

    assert.deepEqual(s.getDiv('PCLK1'), [OK, 4]);
    assert.equal(s.setDiv('PCLK1', 8)[0], OK);
    assert.equal(rate(s, 'PCLK1'), 21000000);
    assert.equal(s.setDiv('PCLK1', 3)[0], EINVAL);
    assert.equal(s.setDiv('PLLP', 4)[0], ENOTSUP);
    assert.match(s.describe(ENOTSUP), /set_pll/);
    s.setDiv('PCLK1', 4);

    const [, pll] = s.getPll('PLL');
    assert.deepEqual([pll.m, pll.n, pll.outDiv], [8, 336, [2, 7]]);
    assert.equal(s.setPll('PLL', { ...pll, n: 200 })[0], OK);
    assert.equal(rate(s, 'SYSCLK'), 100000000);
    assert.equal(s.setPll('PLL', { ...pll, n: 20 })[0], EINVAL);
    assert.equal(s.setPll('PLL', { ...pll, n: 200, frac: 1, fracDiv: 8 })[0], EINVAL);
    assert.equal(s.getPll('NOPE')[0], ENOENT);

    assert.equal(rate(s, 'TIM1_EN'), 0);
    assert.equal(s.gateEnable('TIM1_EN')[0], OK);
    assert.equal(rate(s, 'TIM1_EN'), 100000000);
    assert.equal(s.gateDisable('TIM1_EN')[0], OK);
    assert.equal(rate(s, 'TIM1_EN'), 0);
    assert.equal(s.gateEnable('HCLK')[0], ENOTSUP);

    const det = (id: string, hz: number, min = 0) => s.determineRate(id, { rate: hz, min, max: 0 });
    assert.deepEqual(det('SYSCLK', 120e6), [OK, 120e6]);
    assert.equal(rate(s, 'SYSCLK'), 100000000); // determine-rate changed nothing
    assert.equal(det('SYSCLK', 120e6, 130e6)[0], ERANGE);
    assert.equal(det('SYSCLK', 500e6)[0], ERANGE);
    assert.equal(det('VCO', 1000)[0], ENOTSUP);

    assert.equal(s.setRate('SYSCLK', 72e6)[0], OK);
    assert.equal(rate(s, 'SYSCLK'), 72e6);
    assert.equal(s.setRate('PCLK1', 18e6)[0], OK);
    assert.equal(rate(s, 'PCLK1'), 18e6);
    assert.equal(s.setRate('HSE', 25e6)[0], OK);
    assert.equal(s.setRate('HSE', 40e6)[0], ERANGE);
    assert.equal(s.setRate('TIM_APB1', 1e6)[0], ENOTSUP);
});

test('driver and JSON model agree on random settings', () => {
    let seed = 12345;
    const rnd = (n: number): number => {
        seed = (seed * 48271) % 2147483647;
        return seed % n;
    };
    for (let i = 0; i < 400; i++) {
        const st = defaultState(chip);
        for (const n of chip.nodes) {
            if (n.type === 'mux') {
                st[n.id] = n.inputs![rnd(n.inputs!.length)];
            } else if (n.type === 'gate') {
                st[n.id] = !!rnd(2);
            } else if (n.type === 'source' && n.range) {
                st[n.id] = 4000000 + rnd(22001) * 1000;
            } else if (n.values) {
                st[n.id] = n.values[rnd(n.values.length)];
            } else if (n.range && n.type !== 'source') {
                st[n.id] = n.range[0] + rnd(n.range[1] - n.range[0] + 1);
            }
        }
        const a = evaluate(chip, st),
            b = evaluateWithDriver(chip, open(), st);
        assert.equal(b.engine, 'driver');
        assert.deepEqual(b.notes, []);
        for (const n of chip.nodes) {
            assert.ok(
                Math.abs(a.freq[n.id] - b.freq[n.id]) <= 1,
                `state ${i}: ${n.id} ${a.freq[n.id]} ${b.freq[n.id]}`,
            );
        }
        assert.deepEqual(b.registers, a.registers);
    }
});

test('whole path: errors once, gates, determine/set rate', () => {
    const st = defaultState(chip);
    assert.equal(
        evaluateWithDriver(chip, open(), { ...st, PLLP: 3 }).errors.filter((e) => e.id === 'PLLP')
            .length,
        1,
    );
    const g = evaluateWithDriver(chip, open(), { ...st, TIM1_EN: true });
    assert.deepEqual([g.freq.TIM1_EN, g.freq.TIM2_EN], [g.freq.TIM_APB2, 0]);

    let r = driverRate(chip, open(), st, 'SYSCLK', 100e6, false);
    assert.deepEqual(r, { ok: true, rate: 100e6 });
    r = driverRate(chip, open(), st, 'SYSCLK', 100e6, true);
    assert.deepEqual(
        [r.ok, r.rate, r.state!.VCO, r.state!.PLLM, r.state!.SYSCLK],
        [true, 100e6, 200, 8, 'PLLP'],
    );
    assert.deepEqual(evaluate(chip, r.state!).errors, []);
    r = driverRate(chip, open(), st, 'SYSCLK', 500e6, true);
    assert.ok(!r.ok && /ERANGE/.test(r.error!));
    assert.throws(() => driverRate(chip, open(), st, 'NOPE', 1e6, false), BadRequest);
});
