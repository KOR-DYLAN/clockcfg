import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createBackend } from '../lib/backend';
import { ROOT } from '../lib/paths';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clockcfg-data-'));
const chipsDir = path.join(dataDir, 'chips');
test.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

// the model chip once more, with a settings version, a preset and a driver that is not installed
const demoDir = path.join(chipsDir, 'demo');
fs.cpSync(path.join(ROOT, 'src/test/fixtures/model-chip'), demoDir, { recursive: true });
fs.appendFileSync(path.join(demoDir, 'chip.yaml'), '\ndriver: demo\nstate_version: 2\n');
const presetDir = path.join(chipsDir, 'defaults', 'demo', 'base');
fs.mkdirSync(presetDir, { recursive: true });
fs.writeFileSync(path.join(presetDir, 'preset.yaml'), 'name: base\ntitle: Base settings\n');

const backend = createBackend({ chipsDir, dataDir, driverDir: '/nonexistent' });

/** A request whose body the test inspects freely. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const request = (method: string, route: string, body?: unknown): { status: number; body: any } =>
    backend(method, route, body);

test('projects and autosave', () => {
    assert.deepEqual(request('GET', 'projects').body, []);

    const saved = request('PUT', 'project/board', { chip: 'demo', state: { VCO: 200 } });
    assert.equal(saved.status, 200);
    assert.equal(request('GET', 'project/board').body.state.VCO, 200);

    const names = request('GET', 'projects').body.map((p: { name: string }) => p.name);
    assert.deepEqual(names, ['board']);

    // the autosave is not listed as a project
    request('PUT', 'autosave/demo', { state: { VCO: 100 }, project: 'board' });
    assert.equal(request('GET', 'autosave/demo').body.project, 'board');
    assert.equal(request('GET', 'projects').body.length, 1);

    request('DELETE', 'project/board');
    assert.equal(request('GET', 'project/board').status, 404);
});

test('a project file for someone else', () => {
    const defaults = request('GET', 'chip/demo').body.default_state;
    const state = { ...defaults, VCO: 200 };
    const { text } = request('POST', 'project-export', { chip: 'demo', state }).body;
    const read = (t: string) => request('POST', 'project-import', { text: t });
    assert.deepEqual(read(text).body, { name: '', chip: 'demo', state, warnings: [] });
    assert.deepEqual(read('\uFEFF' + text.replaceAll('\n', '\r\n')).body.state, state);
    // nothing is stored
    assert.deepEqual(request('GET', 'projects').body, []);

    // it is the format of the files in projects/
    request('PUT', 'project/same', { chip: 'demo', state });
    const file = path.join(dataDir, 'projects', 'same.json');
    assert.equal(fs.readFileSync(file, 'utf8'), text.trimEnd());
    request('DELETE', 'project/same');

    // of another version of the chip: says what does not fit
    const doc = JSON.parse(text);
    const other = structuredClone({ ...doc, project: 'mine' });
    Object.assign(other.state, { GONE: 1, PLLSRC: 'nothing' });
    delete other.state.HSE;
    const { body } = read(JSON.stringify(other));
    assert.deepEqual(body.state, state);
    assert.equal(body.project, undefined);
    assert.deepEqual(body.warnings.map((w: { id: string }) => w.id).sort(), [
        'GONE',
        'HSE',
        'PLLSRC',
    ]);

    const refused: [string, number, RegExp][] = [
        ['no json', 400, /not a clockcfg project/],
        ['{}', 400, /not a clockcfg project/],
        [JSON.stringify({ ...doc, version: 2 }), 400, /version/],
        [JSON.stringify({ ...doc, chip: 'other' }), 404, /"other", which is not installed/],
        [JSON.stringify({ ...doc, chip: '../demo' }), 404, /not installed/],
    ];
    for (const [content, status, error] of refused) {
        const answer = read(content);
        assert.equal(answer.status, status, content.slice(0, 30));
        assert.match(answer.body.error, error);
    }
    assert.equal(request('POST', 'project-import', {}).status, 400);
    assert.equal(request('POST', 'project-export', { chip: 'demo' }).status, 400);
});

test('layouts are stored as XML; the old JSON file is still read', () => {
    const file = (name: string): string => path.join(dataDir, 'layouts', name);
    fs.mkdirSync(path.join(dataDir, 'layouts'), { recursive: true });

    fs.writeFileSync(file('demo.layout.json'), '{ "HSE": { "x": 5, "y": 6 } }');
    assert.deepEqual(request('GET', 'layout/demo').body, { HSE: { x: 5, y: 6 } });

    const layout = { HSE: { x: 7, y: 8 }, HCLK: { x: 1, y: 2, port: true } };
    assert.equal(request('PUT', 'layout/demo', layout).status, 200);

    const xml = fs.readFileSync(file('demo.layout.xml'), 'utf8');
    assert.match(xml, /<sheet id="pll">\n {8}<node id="HSE" x="7" y="8"\/>/);
    assert.match(xml, /<node id="HCLK" x="1" y="2" port="true"\/>/);
    assert.deepEqual(request('GET', 'layout/demo').body, layout);

    // a broken file is an error, not silently the default
    fs.writeFileSync(file('demo.layout.xml'), '<layout><node id="HSE"</layout>');
    assert.equal(request('GET', 'layout/demo').status, 500);

    request('DELETE', 'layout/demo');
    assert.equal(request('GET', 'layout/demo').status, 404);
});

test('bad names and requests', () => {
    const cases: [method: string, route: string, body: unknown, status: number][] = [
        ['GET', 'chip/..', undefined, 404],
        ['GET', 'project/_autosave_x', undefined, 400],
        ['PUT', 'project/a.b', {}, 400],
        // a device for Windows
        ['PUT', 'project/Con', {}, 400],
        ['GET', 'project/a/b', undefined, 404],
        ['POST', 'evaluate', {}, 400],
        ['POST', 'decode', { chip: 'demo', register: 'X', value: 0 }, 400],
        ['POST', 'rate', { chip: 'demo', node: 'NOPE', rate: 9 }, 400],
        ['PUT', 'layout/demo', { HSE: { x: 'a', y: 0 } }, 400],
        ['GET', 'constructor', undefined, 404],
    ];
    for (const [method, route, body, status] of cases) {
        assert.equal(request(method, route, body).status, status, `${method} ${route}`);
    }
});

test('settings of an older version: a project keeps its values, a session does not', () => {
    const defaults = request('GET', 'chip/demo').body.default_state;
    const old = {
        format: 'clockcfg-project',
        version: 1,
        chip: 'demo',
        state_version: 1,
        state: { ...defaults, VCO: 200 },
    };
    const projects = path.join(dataDir, 'projects');
    fs.mkdirSync(projects, { recursive: true });
    fs.writeFileSync(path.join(projects, 'old.json'), JSON.stringify(old));
    const project = request('GET', 'project/old').body;
    assert.equal(project.state.VCO, 200);
    assert.match(project.warnings[0].msg, /saved values kept/);
    request('DELETE', 'project/old');

    const session = path.join(projects, '_autosave_demo.json');
    // the first files had no version at all
    for (const version of [1, undefined]) {
        const doc = { ...old, state_version: version, project: 'old' };
        fs.writeFileSync(session, JSON.stringify(doc));
        const restored = request('GET', 'autosave/demo').body;
        assert.deepEqual(restored.state, defaults);
        assert.equal(restored.project, undefined);
        assert.match(restored.warnings[0].msg, /chip defaults used/);
    }
    fs.rmSync(session);
});

test('presets are listed, but need the simulator', () => {
    assert.deepEqual(request('GET', 'chip/demo').body.presets, [
        { id: 'base', title: 'Base settings' },
    ]);
    const apply = (preset: string) => request('POST', 'preset', { chip: 'demo', preset });
    assert.equal(apply('nope').status, 404);
    assert.equal(apply('base').status, 400);
    assert.match(apply('base').body.error, /not found/);
});

test('without the driver the built-in model is used', () => {
    const result = request('POST', 'evaluate', { chip: 'demo', state: {} }).body;
    assert.equal(result.engine, 'model');
    assert.match(result.driver_warning, /not found/);

    const rate = { chip: 'demo', node: 'SYSCLK', rate: 100e6, commit: true };
    const set = request('POST', 'rate', rate).body;
    assert.ok(set.ok && set.state.VCO);
    // what it did, and only the determined rate without `commit`
    assert.ok(set.runs && set.changes.length > 0 && !set.affected.includes('SYSCLK'));
    const { state: applied, ...told } = set;
    assert.ok(applied);
    assert.deepEqual(request('POST', 'rate', { ...rate, commit: false }).body, told);

    const sequence = request('POST', 'sequence', { chip: 'demo', node: 'SYSCLK' }).body;
    assert.deepEqual([sequence.ok, sequence.steps], [false, []]);
    const pll = request('POST', 'pll', { chip: 'demo', node: 'VCO', params: { m: 1 } }).body;
    assert.equal(pll.ok, false);
});
