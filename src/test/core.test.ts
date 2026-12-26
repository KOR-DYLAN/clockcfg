import test from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'node:path';
import { loadChip } from '../lib/chip-loader';
import { paramsOf, pllSettings } from '../shared/pll-params';
import { decodeRegister, defaultState, evaluate, normalizeState } from '../lib/clock-model';
import { ROOT } from '../lib/paths';
import type { EvalResult, State } from '../shared/types';

const chip = loadChip(path.join(ROOT, 'src/test/fixtures'), 'model-chip');
const withDefaults = (changes: State = {}): State => ({ ...defaultState(chip), ...changes });
const hasError = (r: EvalResult, id: string): boolean => r.errors.some((e) => e.id === id);
const register = (r: EvalResult, id: string) => r.registers.find((x) => x.id === id)!;

test('default tree: 168 MHz', () => {
    const r = evaluate(chip, withDefaults());
    const { SYSCLK, PCLK1, PCLK2, PLLQ, TIM_APB1, TIM1_EN } = r.freq;

    assert.deepEqual(r.errors, []);
    assert.deepEqual([SYSCLK, PCLK1, PCLK2, PLLQ, TIM_APB1], [168e6, 42e6, 84e6, 48e6, 84e6]);
    assert.equal(r.flash_ws, 5);
    assert.equal(TIM1_EN, 0);
});

test('limits and invalid values', () => {
    assert.ok(hasError(evaluate(chip, withDefaults({ VCO: 50 })), 'VCO'));

    const r = evaluate(chip, withDefaults({ PCLK1: 1 }));
    assert.ok(hasError(r, 'PCLK1'));
    assert.equal(r.freq.TIM_APB1, 168e6); // no x2 when the prescaler is 1

    assert.equal(evaluate(chip, withDefaults({ SYSCLK: 'HSI' })).freq.SYSCLK, 16e6);
    assert.ok(hasError(evaluate(chip, withDefaults({ PLLP: 3 })), 'PLLP'));
    assert.ok(hasError(evaluate(chip, withDefaults({ PLLM: 0 })), 'PLLM'));
});

test('registers: encode, decode, round trip', () => {
    const r = evaluate(chip, withDefaults());
    assert.equal(register(r, 'RCC_PLLCFGR').value, 0x27405408);
    assert.equal(register(r, 'RCC_CFGR').value, 0x9402);

    assert.deepEqual(decodeRegister(chip, 'RCC_CFGR', 0x9402), {
        changes: { SYSCLK: 'PLLP', HCLK: 1, PCLK1: 4, PCLK2: 2 },
        errors: [],
    });

    // SW=3 is reserved
    const reserved = decodeRegister(chip, 'RCC_CFGR', 0x3 | (0x7 << 10) | (0xb << 4));
    assert.equal(reserved.errors.length, 1);
    assert.equal(reserved.errors[0].field, 'SW');
    assert.ok(!('SYSCLK' in reserved.changes));
    assert.deepEqual([reserved.changes.HCLK, reserved.changes.PCLK1], [16, 16]);

    const changed = evaluate(chip, withDefaults({ VCO: 360, PLLP: 6 }));
    const value = register(changed, 'RCC_PLLCFGR').value;
    const back = decodeRegister(chip, 'RCC_PLLCFGR', value);
    assert.deepEqual([back.changes.VCO, back.changes.PLLP], [360, 6]);

    const invalid = register(evaluate(chip, withDefaults({ PLLP: 3 })), 'RCC_PLLCFGR');
    assert.equal(invalid.fields.find((f) => f.name === 'PLLP')!.ok, false);
    assert.throws(() => decodeRegister(chip, 'NOPE', 0));
});

test('normalizeState keeps what fits', () => {
    const { state, warnings } = normalizeState(chip, {
        PLLM: 4,
        PLLSRC: 'HSI',
        SYSCLK: 'NOPE',
        HCLK: 'x',
        BOGUS: 1,
        TIM_APB1: 2,
        VCO: 9999,
    });

    assert.deepEqual(
        [state.PLLM, state.PLLSRC, state.SYSCLK, state.HCLK, state.VCO, state.PCLK1],
        [4, 'HSI', 'PLLP', 1, 9999, 4],
    );
    assert.ok(!('BOGUS' in state) && !('TIM_APB1' in state));
    assert.equal(warnings.length, 4);
    assert.equal(normalizeState(chip, []).warnings.length, 1);
});

test('normalizeState keeps the settings inside a PLL', () => {
    const pll = { id: 'P', type: 'pll', in: 'HSI', default: 0, range: [0, 1e9] };
    const withPll = { ...chip, nodes: [...chip.nodes, pll as (typeof chip.nodes)[number]] };
    const given = { P: 5e8, 'P:a': 3, 'P:b': -1, 'P:c': 1.5, 'P:d': 'x', 'HCLK:a': 1, 'NOPE:a': 1 };
    const { state, warnings } = normalizeState(withPll, given);
    assert.deepEqual(paramsOf(state, 'P'), { a: 3, b: -1 });
    assert.deepEqual(warnings.map((w) => w.id).sort(), ['HCLK:a', 'NOPE:a', 'P:c', 'P:d']);
    assert.deepEqual(pllSettings('P', 1, { a: 2 }), { P: 1, 'P:a': 2 });
});
