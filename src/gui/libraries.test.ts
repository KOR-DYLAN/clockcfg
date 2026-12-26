// The application with every library that is installed; nothing here knows a chip.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { DEFAULT_PREBUILT_LIB_DIR, listClkSimTargets } from '../lib/clk-sim';
import { ROOT } from '../lib/paths';
import { type App, withApp } from './app';

const chips = path.join(ROOT, 'chips');
const installed = listClkSimTargets().filter((name) => fs.existsSync(path.join(chips, name)));

const settings = `document.querySelector('.cmpbar button')?.innerText`;

/** A project for every test: the chip is chosen by hand, as a user does. */
function libraryTest(name: string, chip: string, body: (app: App) => Promise<void>): void {
    void test(`${chip}: ${name}`, () =>
        withApp({ chips, drivers: DEFAULT_PREBUILT_LIB_DIR }, async (app) => {
            if ((await app.evaluate(`t.app.chipName`)) !== chip) {
                await app.choose('#chipSel', chip);
            }
            await app.until(`t.app.chipName === '${chip}' && t.app.result`);
            await app.settled();
            assert.equal(await app.evaluate(`t.app.result.engine`), 'driver');
            await body(app);
        }));
}

/** Runs now and has a gate, so that switching it off is a change. */
const RUNNING_GATE = `t.app.chip.nodes.find((n) => n.type === 'gate' && t.app.state[n.id] &&
    t.app.result.freq[n.id] > 0).id`;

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
            await app.press('Close');

            const gate = await selectGate(app);
            await app.key('Enter');
            await app.until(`t.app.state['${gate}'] === false`);
            await app.settled();
            await app.click('#loadMemBtn');
            await app.fill('.memtext', text);
            await app.until(`document.querySelector('.memchanges')`);
            // neither Escape nor a click beside it throws the dump away
            await app.key('Escape');
            assert.ok(await app.evaluate(`!!document.querySelector('.memtext')`));
            await app.press('Apply');
            await app.until(`t.app.state['${gate}'] === true`);
            await app.settled();
            assert.match(await app.text('#errors'), /No errors/);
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
