// The buttons at the top in windows of every width, and the line at the bottom.
import { describe } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { type App, guiTest, HOME } from './app';

const HEIGHT = 700;

/** What is wrong with the lines at the top; empty if each is one line and nothing sticks out. */
const PROBLEMS = `['header', '.viewbar'].flatMap((name) => {
    const bar = document.querySelector(name);
    const parts = [...bar.children].map((e) => e.getBoundingClientRect()).filter((b) => b.width);
    const middle = (b) => (b.top + b.bottom) / 2;
    const end = bar.getBoundingClientRect().right;
    return [
        parts.some((b) => Math.abs(middle(b) - middle(parts[0])) > 3) && name + ' has two lines',
        parts.some((b) => b.right > end + 1) && name + ' is too long',
        parts.some((b, i) => i && b.left < parts[i - 1].right - 1) && name + ' overlaps',
    ].filter(Boolean);
})`;

const top = (app: App): Promise<number> =>
    app.evaluate(`document.getElementById('view').getBoundingClientRect().top`);

const menuItems = (app: App): Promise<string[]> =>
    app.evaluate(`[...document.querySelectorAll('#moreMenu button')].map((b) => b.innerText)`);

const isMenuOpen = `!document.getElementById('moreMenu').hidden`;

describe('toolbar', { concurrency: 3 }, () => {
    guiTest('the title of the window tells the version', async (app) => {
        const file = path.join(HOME, 'package.json');
        const { version } = JSON.parse(fs.readFileSync(file, 'utf8')) as { version: string };
        assert.match(version, /^\d+\.\d+\.\d+/);
        assert.equal(await app.evaluate('document.title'), `Clock Configuration ${version}`);
    });

    guiTest('one line in every width, with a long name and an error too', async (app) => {
        const start = await top(app);
        const check = async (what: string): Promise<void> => {
            for (let width = 1500; width >= 800; width -= 50) {
                await app.resize(width, HEIGHT);
                assert.deepEqual(await app.evaluate(PROBLEMS), [], `${what}, ${width}`);
                assert.equal(await top(app), start, `${what}, ${width}`);
            }
            await app.resize(1500, HEIGHT);
            assert.equal(await app.evaluate(`document.querySelectorAll('.folded').length`), 0);
        };
        await check('at the start');

        await app.click('#saveAsBtn');
        await app.fill('.mbox input', 'a_project_with_a_name_that_is_far_too_long');
        await app.press('Save');
        await app.until(`document.getElementById('projName').innerText.startsWith('a_project')`);
        await app.evaluate(`void t.commit('VCO', 500)`);
        await app.until(`!document.getElementById('errorBadge').hidden`);
        await check('long name, error');
    });

    guiTest('what does not fit is in the menu', async (app) => {
        assert.equal(await app.evaluate(`document.getElementById('moreBtn').hidden`), true);
        await app.resize(800, HEIGHT);
        await app.click('#moreBtn');
        const names = await menuItems(app);
        assert.ok(names.includes('Load memory') && names.includes('Compare'), names.join());

        // Escape closes only the menu
        await app.evaluate(`void t.select('HCLK')`);
        await app.key('Escape');
        assert.equal(await app.evaluate(isMenuOpen), false);
        assert.equal(await app.evaluate(`document.activeElement.id`), 'moreBtn');
        assert.equal(await app.evaluate(`t.app.selected`), 'HCLK');

        await app.key('Enter');
        await app.until(isMenuOpen);
        while ((await app.evaluate(`document.activeElement.innerText`)) !== 'Compare') {
            await app.key('ArrowDown');
        }
        await app.key('Enter');
        await app.until(`document.querySelector('.cmpbar')`);
        assert.equal(await app.evaluate(isMenuOpen), false);
        await app.press('Close');
        assert.equal(await app.evaluate(`document.activeElement.id`), 'moreBtn');

        await app.click('#moreBtn');
        await app.resize(1500, HEIGHT);
        assert.equal(await app.evaluate(isMenuOpen), false);
    });

    guiTest('a message does not move the page', async (app) => {
        await app.resize(1000, HEIGHT);
        const start = await top(app);
        const bottom = `document.getElementById('sheetBar').getBoundingClientRect().bottom`;
        const end = await app.evaluate(bottom);
        await app.evaluate(`void t.setStatus('${'something went wrong '.repeat(20)}', true)`);
        const line = `document.getElementById('status')`;
        assert.ok(await app.evaluate(`${line}.matches('.bad') && ${line}.title.length > 400`));
        assert.deepEqual([await top(app), await app.evaluate(bottom)], [start, end]);
        await app.evaluate(`void t.setStatus('')`);
        assert.deepEqual([await top(app), await app.evaluate(bottom)], [start, end]);
        assert.ok(await app.evaluate(`document.documentElement.scrollHeight <= innerHeight`));
    });
});
