// The diagram, the tree and the panel of a node, with the example chip and the built-in model.
import assert from 'node:assert/strict';
import { describe } from 'node:test';
import { type App, guiTest } from './app';

const selected = (app: App): Promise<string | null> => app.evaluate('t.app.selected');
const focus = (app: App): Promise<string> =>
    app.evaluate(`document.activeElement.id || document.activeElement.tagName`);
const show = (app: App, node: string): Promise<void> =>
    app.evaluate(`t.showSheet(t.sheetOf(t.node('${node}')), '${node}')`);
const clickNode = (app: App, node: string): Promise<void> =>
    app.clickOn(`t.element('${node}').querySelector('.lbl')`, node);

describe('diagram', { concurrency: 3 }, () => {
    guiTest('every sheet opens, the summary shows the rates', async (app) => {
        assert.match(await app.text('#summary'), /168 MHz/);
        assert.match(await app.text('#errors'), /No errors/);
        for (const sheet of await app.evaluate<string[]>('t.sheets().map((s) => s.id)')) {
            await app.click(`#tabs [data-sheet="${sheet}"]`);
            await app.until(
                `t.app.sheet === '${sheet}' && document.querySelector('#canvas .node')`,
            );
        }
    });

    guiTest('a value typed into a node changes the rates, undo takes it back', async (app) => {
        await show(app, 'VCO');
        await app.evaluate(`t.element('VCO').querySelector('input').focus()`);
        await app.evaluate(`document.activeElement.select()`);
        await app.type('200');
        await app.until(`t.app.result.freq.SYSCLK === 100e6`);
        assert.equal(await app.setting('VCO'), 200);
        await app.click('#undoSetBtn');
        await app.until(`t.app.result.freq.SYSCLK === 168e6`);
        await app.click('#redoSetBtn');
        await app.until(`t.app.result.freq.SYSCLK === 100e6`);
    });

    guiTest('a limit that is exceeded is an error that leads to its node', async (app) => {
        await show(app, 'VCO');
        await app.evaluate(`t.element('VCO').querySelector('input').focus()`);
        await app.evaluate(`document.activeElement.select()`);
        await app.type('432');
        await app.until(`document.querySelector('#errors li')`);
        await app.until(`!document.querySelector('#errorBadge').hidden`);
        assert.ok(await app.evaluate(`t.app.result.errors.length > 0`));
        await app.click('#errorBadge');
        assert.ok(await app.evaluate(`t.app.result.errors.some((e) => e.id === t.app.selected)`));
    });

    guiTest('zoomed out, a node shows only its name and rate', async (app) => {
        await show(app, 'HCLK');
        const visible = (selector: string): Promise<boolean> =>
            app.evaluate(
                `!!t.element('HCLK').querySelector('${selector}').getClientRects().length`,
            );
        const look = async (): Promise<boolean[]> => [
            await visible('foreignObject'),
            await visible('.lbl'),
            await visible('.brief-part'),
        ];
        const rate = `t.element('HCLK').querySelector('.brief-part .hz').textContent`;
        while ((await app.evaluate<number>('t.app.zoom')) >= 0.5) {
            assert.deepEqual(await look(), [true, true, false]);
            await app.click('#zoomOutBtn');
        }
        assert.deepEqual(await look(), [false, false, true]);
        assert.equal(await app.evaluate(rate), '168 MHz');
        // every text fits into its box
        const wide =
            await app.evaluate(`[...document.querySelectorAll('#canvas .node')].filter((n) =>
            [...n.querySelectorAll('.brief-part text')].some((x) =>
                x.getBBox().width > n.querySelector('.box').getBBox().width - 4)).length`);
        assert.equal(wide, 0);

        // the field of the node is hidden: Enter goes to the one in the panel
        await app.clickOn(`t.element('HCLK').querySelector('.brief-part')`);
        assert.equal(await selected(app), 'HCLK');
        await app.key('Enter');
        assert.ok(await app.evaluate(`!!document.activeElement.closest('#detail .kv')`));
        await app.evaluate(`void t.commit('HCLK', 2)`);
        await app.until(`${rate} === '84 MHz'`);

        await app.click('#zoomLabel');
        assert.deepEqual(await look(), [true, true, false]);
    });

    guiTest('keyboard: arrows, Enter and Escape', async (app) => {
        await show(app, 'TIM2_EN');
        await clickNode(app, 'TIM2_EN');
        assert.equal(await selected(app), 'TIM2_EN');
        assert.equal(await focus(app), 'canvasWrap');

        assert.equal(await app.setting('TIM2_EN'), false);
        await app.key('Enter');
        await app.until(`t.app.state.TIM2_EN === true`);

        // every arrow goes to a node that is on that side
        const place = (): Promise<{ x: number; y: number }> =>
            app.evaluate(`t.boxes().find((b) => b.id === t.app.selected)`);
        for (const [there, back, axis] of [
            ['ArrowLeft', 'ArrowRight', 'x'],
            ['ArrowUp', 'ArrowDown', 'y'],
        ] as const) {
            await clickNode(app, 'PCLK2');
            const start = await place();
            await app.key(there);
            const next = await place();
            assert.ok(next[axis] < start[axis], there);
            await app.key(back);
            assert.ok((await place())[axis] > next[axis], back);
        }

        await clickNode(app, 'HCLK');
        await app.key('Enter');
        assert.match(await focus(app), /INPUT|SELECT/);
        await app.key('Escape');
        assert.equal(await focus(app), 'canvasWrap');
        assert.equal(await selected(app), 'HCLK');
        await app.key('Escape');
        assert.equal(await selected(app), null);
    });

    guiTest('find goes to a node of another sheet', async (app) => {
        assert.equal(await app.evaluate(`t.app.sheet`), 'pll');
        await app.key('f', 'ctrl');
        assert.equal(await focus(app), 'findInput');
        await app.type('tim2');
        await app.until(`document.querySelectorAll('.findentry').length === 1`);
        await app.key('Enter');
        assert.equal(await selected(app), 'TIM2_EN');
        assert.equal(await app.evaluate(`t.app.sheet`), 'bus');
        assert.equal(await focus(app), 'canvasWrap');
        assert.equal(await app.evaluate(`document.getElementById('findList').hidden`), true);
    });

    guiTest('set a rate in the panel, also at a gate that is off', async (app) => {
        await show(app, 'TIM2_EN');
        await clickNode(app, 'TIM2_EN');
        await app.fill('.raterow input', '42');
        await app.press('Determine', '.raterow');
        await app.until(`document.querySelector('.ratemsg').innerText.includes('Closest: 42 MHz')`);
        assert.equal(await app.rate('SYSCLK'), 168e6);
        await app.press('Set', '.raterow');
        await app.until(`document.querySelector('.ratemsg').innerText.includes('Set: 42 MHz')`);
        assert.equal(await app.setting('TIM2_EN'), false);
        await app.press('Turn on', '.raterow');
        await app.until(`t.app.result.freq.TIM2_EN === 42e6`);
        // the message was about the settings before
        assert.equal(await app.text('.ratemsg'), '');
    });

    guiTest('the tree has its own filter', async (app) => {
        await app.click('#treeBtn');
        await app.until(`document.querySelector('#treeRows tr')`);
        await app.key('f', 'ctrl');
        assert.equal(await focus(app), 'treeFilter');
        await app.type('tim2');
        await app.until(`document.querySelector('#treeCount').textContent.startsWith('1')`);
        await app.click('#diagramBtn');
        assert.equal(await app.evaluate(`t.app.view`), 'diagram');
    });
});
