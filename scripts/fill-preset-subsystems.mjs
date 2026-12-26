#!/usr/bin/env node
/**
 * Fill the PLL and gate entries of a preset (chips/defaults/<chipset>/<preset>/<sheet>.json) from
 * the generated chip YAML; PLL rates come from the `summary_log` of the preset.
 *
 *   node scripts/fill-preset-subsystems.mjs <chipset> <preset> <sheet>...
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

const root = path.dirname(fileURLToPath(import.meta.url)) + '/..';
const [chipset, preset, ...sheets] = process.argv.slice(2);
if (!sheets.length) {
    console.error('usage: fill-preset-subsystems.mjs <chipset> <preset> <sheet>...');
    process.exit(1);
}
const presetDir = path.join(root, 'chips/defaults', chipset, preset);
const chipDir = path.join(root, 'chips', chipset);

const pllRates = new Map();
const meta = parseYaml(fs.readFileSync(path.join(presetDir, 'preset.yaml'), 'utf8'));
const log = meta.summary_log && path.join(root, meta.summary_log);
if (log && fs.existsSync(log)) {
    for (const line of fs.readFileSync(log, 'utf8').split('\n')) {
        const m = line.match(/^\s*([\w-]+)\s+\d+\s+\d+\s+\d+\s+(\d+)\s/);
        if (m) {
            pllRates.set(m[1], Number(m[2]));
        }
    }
}

function sheetNodes(sheet) {
    const file = path.join(chipDir, `${sheet}.yaml`);
    return parseYaml(fs.readFileSync(file, 'utf8')).nodes ?? [];
}

function clocksForSheet(sheet) {
    const clocks = [];
    for (const n of sheetNodes(sheet)) {
        if (n.type === 'pll') {
            const rate = pllRates.get(n.id);
            if (rate) {
                clocks.push({ node: n.id, enable: true, rate });
            }
        } else if (n.type === 'gate' && !n.hw) {
            clocks.push({ node: n.id, enable: true });
        }
    }
    return clocks;
}

for (const sheet of sheets) {
    const clocks = clocksForSheet(sheet);
    const out = { version: 1, subsystem: sheet, clocks };
    fs.writeFileSync(path.join(presetDir, `${sheet}.json`), JSON.stringify(out, null, 4) + '\n');
    console.log(`${sheet}: ${clocks.length} clocks`);
}
