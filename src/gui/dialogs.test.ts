// Dialogs, projects and what is kept from one start to the next, with the example chip.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { type App, guiTest, temporaryData, withApp } from './app';

const isOpen = `!document.getElementById('modal').hidden`;
const title = (app: App): Promise<string> => app.text('#mTitle');

async function change(app: App, node: string, value: number): Promise<void> {
    await app.evaluate(`t.showSheet(t.sheetOf(t.node('${node}')), '${node}')`);
    await app.evaluate(`t.element('${node}').querySelector('input').focus()`);
    await app.evaluate(`document.activeElement.select()`);
    await app.type(String(value));
    await app.until(`t.app.state.${node} === ${value}`);
    await app.settled();
}

async function saveAs(app: App, name: string): Promise<void> {
    await app.click('#saveAsBtn');
    await app.fill('.mbox input', name);
    await app.press('Save');
    await app.until(`!(${isOpen})`);
}

/** Files go to `window.saved` instead of the dialog of the system. */
async function catchFiles(app: App): Promise<void> {
    await app.evaluate(`void (HTMLAnchorElement.prototype.click = async function () {
        window.saved = { name: this.download, text: await (await fetchBlob(this.href)).text() };
    })`);
    await app.evaluate(`void (window.blobs = new Map(), window.fetchBlob = (u) => blobs.get(u),
        URL.createObjectURL = (b) => (blobs.set('blob:1', b), 'blob:1'))`);
}

describe('dialogs', { concurrency: 3 }, () => {
    guiTest('solve and apply', async (app) => {
        await app.click('#solveBtn');
        await app.fill('.trow input[type=text]', 'SYSCLK');
        await app.fill('.trow input[type=number]', '100');
        await app.press('Solve');
        await app.until(`document.querySelector('.res')`);
        assert.match(await app.text('.res'), /Exact/);
        await app.press('Apply');
        await app.until(`t.app.result.freq.SYSCLK === 100e6`);
        assert.equal(await app.evaluate(isOpen), false);
    });

    guiTest('a rate that is not possible: the closest one', async (app) => {
        await app.click('#solveBtn');
        await app.fill('.trow input[type=text]', 'SYSCLK');
        await app.fill('.trow input[type=number]', '123.456789');
        await app.press('Solve');
        await app.until(`document.querySelector('.res')`);
        assert.match(await app.text('.mbox .msg'), /No exact solution/);
        assert.match(await app.text('.res'), /Error/);
    });

    guiTest('Tab stays in a dialog, closing it goes back', async (app) => {
        await app.evaluate(`document.getElementById('compareBtn').focus()`);
        await app.key('Enter');
        await app.until(isOpen);
        for (let i = 0; i < 12; i++) {
            await app.key('Tab');
            assert.ok(await app.evaluate(`!!document.activeElement.closest('.mbox')`), `Tab ${i}`);
        }
        await app.key('Escape');
        assert.equal(await app.evaluate(isOpen), false);
        assert.equal(await app.evaluate(`document.activeElement.id`), 'compareBtn');
    });

    guiTest('save, change, compare and take one setting back', async (app) => {
        await saveAs(app, 'board');
        assert.equal(await app.text('#projName'), 'board');
        await change(app, 'VCO', 200);
        await change(app, 'PLLQ', 5);
        assert.ok(await app.evaluate(`document.getElementById('projName').matches('.dirty')`));

        await app.click('#compareBtn');
        const settings = `document.querySelector('.cmpbar button')?.innerText`;
        await app.until(`${settings} === 'Settings (2)'`);
        assert.match(await app.text('.cmp'), /VCO\s+336\s+200/);
        await app.press('Clocks');
        assert.match(await app.text('.cmp'), /HCLK\s+168 MHz\s+100 MHz\s+-40/);
        // the clipboard of a headless system is its own, not the one of the user
        if (process.platform === 'linux') {
            await app.press('Copy');
            await app.until(`document.querySelector('.mbox .acts').innerText.includes('Copied')`);
        }
        await catchFiles(app);
        await app.press('Save CSV');
        await app.until('window.saved');
        const { name, text } = await app.evaluate<{ name: string; text: string }>('window.saved');
        assert.equal(name, 'model-chip_board_as_saved_to_Current_settings.csv');
        const lines = text.replace('\ufeff', '').split('\r\n');
        assert.equal(lines[0], 'Kind,Name,board (as saved),Current settings,Change');
        assert.ok(lines.includes('Setting,VCO,336,200,'));
        assert.ok(lines.includes('Clock (Hz),HCLK,168000000,100000000,-40.5 %'));

        await app.press('Settings');
        await app.press('Use');
        await app.until(`${settings} === 'Settings (1)'`);
        assert.equal(await app.setting('VCO'), 336);
        assert.equal(await app.setting('PLLQ'), 5);
        await app.press('Use all');
        await app.until(`${settings} === 'Settings (0)'`);
        await app.press('Close');
        assert.ok(await app.evaluate(`!document.getElementById('projName').matches('.dirty')`));
    });

    guiTest('changes that are not saved are not thrown away silently', async (app) => {
        await saveAs(app, 'first');
        await change(app, 'VCO', 200);
        await app.click('#openBtn');
        await app.until(isOpen);
        assert.equal(await title(app), 'Unsaved changes');
        await app.press('Cancel');
        assert.equal(await app.setting('VCO'), 200);
        await app.click('#openBtn');
        await app.press('Discard changes');
        await app.press('Open');
        await app.until(`t.app.state.VCO === 336`);
    });

    guiTest('settings go to a file and come back from it', async (app) => {
        await saveAs(app, 'board');
        await change(app, 'VCO', 200);
        await catchFiles(app);
        await app.click('#saveAsBtn');
        await app.press('Export file');
        await app.until(`window.saved && !(${isOpen})`);
        const { name, text } = await app.evaluate<{ name: string; text: string }>('window.saved');
        assert.equal(name, 'board.json');
        // an export is not a save
        assert.ok(await app.evaluate(`document.getElementById('projName').matches('.dirty')`));

        const folder = temporaryData();
        try {
            const write = (file: string, content: string): string => {
                fs.writeFileSync(path.join(folder, file), content);
                return path.join(folder, file);
            };
            const open = async (file: string): Promise<void> => {
                await app.click('#openBtn');
                await app.until(isOpen);
                if ((await title(app)) === 'Unsaved changes') {
                    await app.press('Discard changes');
                }
                await app.until(`document.querySelector('.mbox input[type=file]')`);
                await app.pick('.mbox input[type=file]', file);
            };
            await app.click('#saveProjBtn');
            await change(app, 'VCO', 300);

            await open(write('notes.json', '{"a": 1}'));
            await app.until(
                `document.querySelector('.mbox .bad').innerText.includes('notes.json')`,
            );
            assert.equal(await app.setting('VCO'), 300);
            await app.press('Close');

            await open(write('from a friend (1).json', text));
            await app.until(`t.app.state.VCO === 200 && !(${isOpen})`);
            // no project of that name is touched until it is saved
            assert.equal(await app.text('#projName'), 'Untitled');
            await app.click('#saveProjBtn');
            const field = `document.querySelector('.mbox input[type=text]').value`;
            await app.until(isOpen);
            assert.equal(await app.evaluate(field), 'from_a_friend_1');
            await app.press('Save');
            await app.until(`document.getElementById('projName').innerText === 'from_a_friend_1'`);

            const other = JSON.parse(text);
            other.state = { ...other.state, VCO: 250, GONE: 1 };
            await open(write('old.json', JSON.stringify(other)));
            await app.until(`t.app.state.VCO === 250 && document.querySelector('.difflist')`);
            assert.match(await app.text('.difflist'), /^GONE: unknown node/);
        } finally {
            fs.rmSync(folder, { recursive: true, force: true });
        }
    });

    guiTest('without a library, memory images say why they do not work', async (app) => {
        await app.click('#loadMemBtn');
        await app.until(`document.getElementById('status').textContent.includes('simulator')`);
        assert.equal(await app.evaluate(isOpen), false);
    });

    test('the last session and the window come back', async () => {
        const data = temporaryData();
        try {
            await withApp({ data }, async (app) => {
                assert.equal(await app.evaluate('innerWidth'), 1400);
                await change(app, 'VCO', 200);
            });
            const file = path.join(data, 'user', 'window.json');
            const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
            Object.assign(saved.bounds, { x: 50, y: 60, width: 1000, height: 700 });
            fs.writeFileSync(file, JSON.stringify(saved));
            await withApp({ data }, async (app) => {
                assert.equal(await app.setting('VCO'), 200);
                assert.equal(await app.rate('SYSCLK'), 100e6);
                assert.equal(await app.evaluate('innerWidth'), 1000);
            });
            const { bounds } = JSON.parse(fs.readFileSync(file, 'utf8'));
            assert.deepEqual(bounds, { x: 50, y: 60, width: 1000, height: 700 });
        } finally {
            fs.rmSync(data, { recursive: true, force: true });
        }
    });
});
