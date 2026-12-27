// The application with every library that is installed; nothing here knows a chip.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { DEFAULT_PREBUILT_LIB_DIR, listClkSimTargets } from '../lib/clk-sim';
import { ROOT } from '../lib/paths';
import { type App, HOME, withApp } from './app';

const chips = path.join(HOME, 'chips');
const drivers = path.join(HOME, path.relative(ROOT, DEFAULT_PREBUILT_LIB_DIR));
const installed = listClkSimTargets(drivers).filter((name) =>
    fs.existsSync(path.join(chips, name)),
);

const settings = `document.querySelector('.cmpbar button')?.innerText`;

/** A project for every test: the chip is chosen by hand, as a user does. */
function libraryTest(name: string, chip: string, body: (app: App) => Promise<void>): void {
    void test(`${chip}: ${name}`, () =>
        withApp({ chips, drivers }, async (app) => {
            if ((await app.evaluate(`t.app.chipName`)) !== chip) {
                // the result of the chip before stays until the new one is loaded
                await app.evaluate(`void (window.before = t.app.result)`);
                await app.choose('#chipSel', chip);
                await app.until(`t.app.result && t.app.result !== window.before`);
            }
            assert.equal(await app.evaluate(`t.app.chipName`), chip);
            await app.settled();
            assert.equal(await app.evaluate(`t.app.result.engine`), 'driver');
            await body(app);
        }));
}

/** Runs now and has a gate, so that switching it off is a change. Not an oscillator. */
const RUNNING_GATE = `t.app.chip.nodes.find((n) => n.type === 'gate' && t.app.state[n.id] &&
    t.app.result.freq[n.id] > 0 && t.node(n.in).type !== 'source').id`;

async function selectGate(app: App): Promise<string> {
    const gate = await app.evaluate<string>(RUNNING_GATE);
    await app.evaluate(`t.showSheet(t.sheetOf(t.node('${gate}')), '${gate}')`);
    await app.clickOn(`t.element('${gate}').querySelector('.lbl')`, gate);
    assert.equal(await app.evaluate(`t.app.selected`), gate);
    return gate;
}

describe('libraries', { concurrency: 3, skip: !installed.length && 'none installed' }, () => {
    for (const chip of installed) {
        libraryTest('every sheet opens without an error', chip, async (app) => {
            assert.match(await app.text('#errors'), /No errors/);
            for (const sheet of await app.evaluate<string[]>('t.sheets().map((s) => s.id)')) {
                await app.evaluate(`t.showSheet('${sheet}')`);
                assert.ok(await app.evaluate(`!!document.querySelector('#canvas .node')`), sheet);
            }
        });

        libraryTest('compare leads to a register sequence and back', chip, async (app) => {
            const gate = await selectGate(app);
            await app.key('Enter');
            await app.until(`t.app.result.freq['${gate}'] === 0`);
            await app.click('#compareBtn');
            await app.until(`${settings} === 'Settings (1)'`);
            await app.press('Register sequence');
            await app.until(`document.querySelector('.seqtext')?.innerText.includes('on -> off')`);
            assert.ok(!(await app.text('.seqnotes')).includes('Not complete'));
            await app.press('Back');
            await app.until(`${settings} === 'Settings (1)'`);
        });

        libraryTest('exported memory can be loaded again', chip, async (app) => {
            await app.click('#exportMemBtn');
            await app.press('Address, value');
            const text = await app.evaluate<string>(
                `document.querySelector('.mbox .seqtext').textContent`,
            );
            const partial = (await app.text('.mbox')).includes('Not complete');
            await app.press('Close');
            if (partial) {
                // registers that show one clock at a time: loading says so too
                await app.click('#loadMemBtn');
                await app.fill('.memtext', text);
                await app.until(
                    `document.querySelector('.mbox').innerText.includes('Not complete')`,
                );
                return;
            }

            const gate = await selectGate(app);
            await app.key('Enter');
            await app.until(`t.app.state['${gate}'] === false`);
            await app.settled();
            await app.click('#loadMemBtn');
            await app.fill('.memtext', text);
            await app.until(`document.querySelector('.memchanges')`);
            // the rates before and after, without loading it
            const rate = await app.evaluate<number>(`t.app.result.freq['${gate}']`);
            assert.equal(rate, 0);
            assert.match(await app.text('.memchanges'), /^Clock\s+Now\s+Dump\s+Change/);
            const row = await app.evaluate<string>(
                `[...document.querySelectorAll('.memchanges tr')]
                    .find((r) => r.cells[0].innerText === '${gate}').innerText`,
            );
            assert.match(row, /\soff\s+[\d.]+ .?Hz\s+starts$/);
            await app.press('Settings');
            assert.ok((await app.text('.memchanges')).includes(`${gate}: off → on`));
            assert.equal(await app.setting(gate), false);
            // neither Escape nor a click beside it throws the dump away
            await app.key('Escape');
            assert.ok(await app.evaluate(`!!document.querySelector('.memtext')`));
            await app.press('Apply');
            await app.until(`t.app.state['${gate}'] === true`);
            await app.settled();
            assert.match(await app.text('#errors'), /No errors/);
        });

        libraryTest('a PLL that is off says so, and a rate turns it on', chip, async (app) => {
            const pll = await app.evaluate<string>(
                `(() => {
                    const plls = Object.keys(t.app.result.pll);
                    return plls.find((id) => !(t.app.state[id] > 0)) ?? plls[0];
                })()`,
            );
            await app.evaluate(`t.showSheet(t.sheetOf(t.node('${pll}')), '${pll}')`);
            await app.clickOn(`t.element('${pll}').querySelector('.lbl')`, pll);
            if (Number(await app.setting(pll)) > 0) {
                const before = await app.rate(pll);
                await app.click('#detail .power');
                await app.until(`t.app.result.freq['${pll}'] !== ${before}`);
            }
            // a chipset stops the clock, or passes the input of the PLL on
            const off = (await app.rate(pll)) > 0 ? '(bypass)' : 'off';
            const shown = `t.element('${pll}').querySelector('.hz').textContent`;
            const inDiagram = await app.evaluate<string>(shown);
            assert.ok(inDiagram.endsWith(off), inDiagram);
            const line = (await app.text('#detail .kv')).split('\n').join(' ');
            assert.ok(line.includes(`Frequency ${inDiagram} `), line);
            assert.doesNotMatch(line, /of max/);

            // one field for the rate; it follows the setting
            const field = `document.querySelector('.raterow input').value`;
            assert.equal(await app.evaluate(field), '');
            // 1 GHz, or as much as this PLL can do
            const most = await app.evaluate<number>(`t.node('${pll}').range?.[1] ?? 1e9`);
            const wanted = Math.min(most, 1e9);
            await app.fill('.raterow input', String(wanted / 1e6));
            await app.key('Enter');
            await app.until(`t.app.result.freq['${pll}'] > ${wanted * 0.9}`);
            const rate = await app.rate(pll);
            assert.equal(await app.setting(pll), rate);
            assert.equal(await app.evaluate(field), String(rate / 1e6));
            await app.until(`!${shown}.endsWith('${off}')`);
            assert.match(await app.text('#detail .kv'), /of max/);
            await app.click('#undoSetBtn');
            await app.until(`${shown}.endsWith('${off}')`);
        });

        libraryTest('the rate of a gate can be set and taken back', chip, async (app) => {
            const gate = await selectGate(app);
            const before = await app.rate(gate);
            await app.fill('.raterow input', String(before / 2e6));
            await app.press('Set', '.raterow');
            await app.until(`document.querySelector('.ratemsg').innerText.startsWith('Set:')`);
            await app.until(`t.app.result.freq['${gate}'] !== ${before}`);
            await app.click('#undoSetBtn');
            await app.until(`t.app.result.freq['${gate}'] === ${before}`);
        });
    }
});
