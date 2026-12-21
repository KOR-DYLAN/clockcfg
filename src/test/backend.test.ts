import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createBackend } from '../lib/backend';
import { ROOT } from '../lib/paths';

const chipsDir = path.join(ROOT, 'chips');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clockcfg-data-'));
test.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

const backend = createBackend({
    chipsDir,
    dataDir,
    driverDir: path.join(ROOT, 'build', 'drivers'),
});

/** A request whose body the test inspects freely. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const request = (method: string, route: string, body?: unknown): { status: number; body: any } =>
    backend(method, route, body);

test('projects and autosave', () => {
    assert.deepEqual(request('GET', 'projects').body, []);

    const saved = request('PUT', 'project/board', { chip: 'stm32f407', state: { VCO: 200 } });
    assert.equal(saved.status, 200);
    assert.equal(request('GET', 'project/board').body.state.VCO, 200);

    const names = request('GET', 'projects').body.map((p: { name: string }) => p.name);
    assert.deepEqual(names, ['board']);

    // the autosave is not listed as a project
    request('PUT', 'autosave/stm32f407', { state: { VCO: 100 }, project: 'board' });
    assert.equal(request('GET', 'autosave/stm32f407').body.project, 'board');
    assert.equal(request('GET', 'projects').body.length, 1);

    request('DELETE', 'project/board');
    assert.equal(request('GET', 'project/board').status, 404);
});

test('layouts are stored as XML; the old JSON file is still read', () => {
    const file = (name: string): string => path.join(dataDir, 'layouts', name);
    fs.mkdirSync(path.join(dataDir, 'layouts'), { recursive: true });

    fs.writeFileSync(file('stm32f407.layout.json'), '{ "HSE": { "x": 5, "y": 6 } }');
    assert.deepEqual(request('GET', 'layout/stm32f407').body, { HSE: { x: 5, y: 6 } });

    const layout = { HSE: { x: 7, y: 8 }, HCLK: { x: 1, y: 2, port: true } };
    assert.equal(request('PUT', 'layout/stm32f407', layout).status, 200);

    const xml = fs.readFileSync(file('stm32f407.layout.xml'), 'utf8');
    assert.match(xml, /<sheet id="pll">\n {8}<node id="HSE" x="7" y="8"\/>/);
    assert.match(xml, /<node id="HCLK" x="1" y="2" port="true"\/>/);
    assert.deepEqual(request('GET', 'layout/stm32f407').body, layout);

    // a broken file is an error, not silently the default
    fs.writeFileSync(file('stm32f407.layout.xml'), '<layout><node id="HSE"</layout>');
    assert.equal(request('GET', 'layout/stm32f407').status, 500);

    request('DELETE', 'layout/stm32f407');
    assert.equal(request('GET', 'layout/stm32f407').status, 404);
});

test('bad names and requests', () => {
    const cases: [method: string, route: string, body: unknown, status: number][] = [
        ['GET', 'chip/..', undefined, 404],
        ['GET', 'project/_autosave_x', undefined, 400],
        ['PUT', 'project/a.b', {}, 400],
        ['GET', 'project/a/b', undefined, 404],
        ['POST', 'evaluate', {}, 400],
        ['POST', 'decode', { chip: 'stm32f407', register: 'X', value: 0 }, 400],
        ['POST', 'rate', { chip: 'stm32f407', node: 'NOPE', rate: 9 }, 400],
        ['PUT', 'layout/stm32f407', { HSE: { x: 'a', y: 0 } }, 400],
        ['GET', 'constructor', undefined, 404],
    ];
    for (const [method, route, body, status] of cases) {
        assert.equal(request(method, route, body).status, status, `${method} ${route}`);
    }
});

test('the engine follows the driver', () => {
    assert.equal(request('GET', 'chip/stm32f407').body.engine.kind, 'driver');

    const withoutDriver = createBackend({ chipsDir, dataDir, driverDir: '/nonexistent' });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const post = (route: string, body: unknown): any => withoutDriver('POST', route, body).body;

    const result = post('evaluate', { chip: 'stm32f407', state: {} });
    assert.equal(result.engine, 'model');
    assert.match(result.driver_warning, /not found/);

    const rate = { chip: 'stm32f407', node: 'SYSCLK', rate: 100e6, commit: true };
    const set = post('rate', rate);
    assert.ok(set.ok && set.state.VCO);
});
