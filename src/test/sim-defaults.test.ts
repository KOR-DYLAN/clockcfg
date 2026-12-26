// Default presets: metadata, merged settings and the clk_summary parser.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
    defaultPreset,
    listChipPresets,
    loadPresetMeta,
    loadPresetPerNode,
    parseClkSummary,
    parseClkSummaryParents,
    presetPath,
} from '../lib/sim-defaults';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clockcfg-presets-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

function put(preset: string, file: string, text: string): void {
    const dir = presetPath(root, 'demo', preset);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
}

test('a preset merges its json files; one preset is the default', () => {
    put('a', 'preset.yaml', 'name: a\n');
    assert.equal(defaultPreset(root, 'demo'), 'a');

    put('b', 'preset.yaml', 'name: b\ndefault: true\nsummary_log: board.log\n');
    put('b', '1.json', '{ "version": 1, "clocks": [{ "node": "pll", "rate": 1000 }] }');
    put('b', '2.json', '{ "version": 1, "clocks": [{ "node": "uart", "enable": true }] }');
    put('no-preset', '1.json', '{}');

    assert.deepEqual(listChipPresets(root, 'demo'), ['a', 'b']);
    assert.equal(defaultPreset(root, 'demo'), 'b');
    assert.equal(defaultPreset(root, 'no-such-chip'), undefined);
    const dir = presetPath(root, 'demo', 'b');
    assert.equal(loadPresetMeta(dir)?.summary_log, 'board.log');
    assert.deepEqual(
        loadPresetPerNode(dir).clocks?.map((c) => c.node),
        ['pll', 'uart'],
    );
});

test('clk_summary parser reads enable, rate and parent', () => {
    const sample = [
        ' pll                               5        5        0  1200000000          0     0  50000',
        '    bus                            1        1        0   200000000          0     0  50000',
        '    uart                           0        0        0    50000000          0     0  50000',
    ].join('\n');
    const map = parseClkSummary(sample);
    assert.deepEqual(map.get('pll'), { name: 'pll', on: true, rate: 1.2e9 });
    assert.deepEqual(map.get('bus'), { name: 'bus', on: true, rate: 200e6 });
    assert.equal(map.get('uart')?.on, false);
    assert.equal(parseClkSummaryParents(sample).get('bus'), 'pll');
});
