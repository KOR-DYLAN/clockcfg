/*
 * The application's backend as a request handler: request(method, route, body) -> {status, body}.
 * Electron calls it over IPC; the tests call it directly.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type {
    Chip,
    ChipPresetInfo,
    ChipResponse,
    EvalResult,
    Layout,
    MemoryExport,
    MemoryImport,
    MemoryMap,
    PllParams,
    PllResult,
    PllSpread,
    RegisterSequence,
    PresetApplyResult,
    Project,
    ProjectInfo,
    RateResult,
    Response,
    SaveResult,
    Solution,
    State,
    Word,
} from '../shared/types';
import { ChipNotFound, ChipStore, validName } from './chip-loader';
import { listChipPresets, loadPresetMeta, presetPath } from './sim-defaults';
import { affectedClocks } from './affected';
import { decodeRegister, defaultState, evaluate, normalizeState } from './clock-model';
import { driverPll, driverRate, evaluateWithDriver, pllRatesOf, rateNode } from './driver';
import { type DriverSession, DriverStore, OpenResult } from './driver-session';
import { exportMemory, importMemory } from './memory-image';
import { stateChanges } from '../shared/state-diff';
import { parseLayout, serializeLayout } from './layout-xml';
import { valueProblem } from './problems';
import { changeSequence, registerSequence } from './register-sequence';
import { BadRequest, solve } from './solver';

export interface BackendConfig {
    chipsDir: string;
    /** Holds projects/ and layouts/. */
    dataDir: string;
    driverDir: string;
    addonPath?: string;
}

export type Request = (method: string, route: string, body?: unknown) => Response;

class HttpError extends Error {
    constructor(
        readonly status: number,
        message: string,
    ) {
        super(message);
    }
}

function fail(status: number, message: string): never {
    throw new HttpError(status, message);
}

/* Request bodies come from outside and are checked field by field. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Body = any;

const isObject = (v: unknown): v is Record<string, unknown> =>
    v !== null && typeof v === 'object' && !Array.isArray(v);

/** '_' is reserved for autosave files. */
const isProjectName = (name: string): boolean => validName(name) && name[0] !== '_';

/** Write via a temporary file so an interrupted write never leaves a half-written file. */
function writeAtomic(file: string, data: string): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file + '.tmp', data);
    fs.renameSync(file + '.tmp', file);
}

interface ProjectFile {
    format: 'clockcfg-project';
    version: number;
    chip: string;
    /** Chip.state_version when saved; an older autosave is replaced by the chip defaults. */
    state_version?: number;
    project?: unknown;
    state: unknown;
}

/** The content of a project file, or null if it is not one. */
function parseProject(text: string): ProjectFile | null {
    try {
        // some editors put a byte order mark in front
        const doc = JSON.parse(text.replace(/^\uFEFF/, ''));
        const valid =
            isObject(doc) &&
            doc.format === 'clockcfg-project' &&
            typeof doc.chip === 'string' &&
            doc.state !== undefined;
        return valid ? (doc as unknown as ProjectFile) : null;
    } catch {
        return null;
    }
}

function readProject(file: string): ProjectFile | null {
    try {
        return parseProject(fs.readFileSync(file, 'utf8'));
    } catch {
        return null;
    }
}

export function createBackend(config: BackendConfig): Request {
    const store = new ChipStore(config.chipsDir);
    const drivers = new DriverStore(config.driverDir, config.addonPath);
    const layoutDir = path.join(config.dataDir, 'layouts');
    const projectDir = path.join(config.dataDir, 'projects');
    const defaultsRoot = path.dirname(config.chipsDir);

    const projectFile = (name: string): string => path.join(projectDir, name + '.json');
    const autosaveFile = (chip: string): string => projectFile('_autosave_' + chip);

    /** Where a user layout is kept; `.json` is the format of earlier versions. */
    const layoutFiles = (chip: string) => ({
        xml: path.join(layoutDir, chip + '.layout.xml'),
        json: path.join(layoutDir, chip + '.layout.json'),
    });

    const getChip = (name: string): Chip => {
        try {
            return store.get(name);
        } catch (e) {
            const message = (e as Error).message;
            if (e instanceof ChipNotFound) {
                return fail(404, message);
            }
            return fail(500, 'invalid chip description: ' + message);
        }
    };

    /** A driver session of the chip, or the reason why the built-in model is used instead. */
    const openSession = (chip: Chip): OpenResult | { session?: undefined; why?: undefined } =>
        chip.driver ? drivers.open(chip.driver) : {};

    const evaluateChip = (chip: Chip, state: State): EvalResult => {
        const { session, why } = openSession(chip);
        if (session) {
            return evaluateWithDriver(chip, session, state);
        }
        return {
            ...evaluate(chip, state),
            engine: 'model',
            ...(why ? { driver_warning: why } : {}),
        };
    };

    /* ---- chips and evaluation --------------------------------------------------------------- */

    const presetCatalog = (chip: Chip): ChipPresetInfo[] => {
        const chipset = (chip.driver ?? chip.chip).toLowerCase();
        return listChipPresets(defaultsRoot, chipset).map((id) => {
            const meta = loadPresetMeta(presetPath(defaultsRoot, chipset, id));
            return { id, title: meta?.title };
        });
    };

    const chipResponse = (name: string): ChipResponse => {
        const chip = getChip(name);
        const { session, why } = openSession(chip);
        return {
            ...chip,
            default_state: defaultState(chip),
            ...(session && { limits: session.limits(chip) }),
            presets: presetCatalog(chip),
            engine: session
                ? { kind: 'driver', driver: session.name }
                : { kind: 'model', warning: why || '' },
        };
    };

    const postPreset = (body: Body): PresetApplyResult => {
        if (!isObject(body) || typeof body.chip !== 'string' || typeof body.preset !== 'string') {
            fail(400, 'bad request');
        }
        const chip = getChip(body.chip as string);
        const preset = (body.preset as string).trim();
        const catalog = presetCatalog(chip);
        if (!catalog.some((p) => p.id === preset)) {
            fail(404, `unknown preset '${preset}'`);
        }
        const base =
            body.state === undefined ? defaultState(chip) : normalizeState(chip, body.state).state;
        const { session, why } = openSession(chip);
        if (!session) {
            fail(400, why || 'preset needs the chipset simulator');
        }
        const state = session.presetState(chip, defaultsRoot, preset);
        return { preset, state, changes: stateChanges(base, state) };
    };

    const postEvaluate = (body: Body): EvalResult => {
        if (!isObject(body) || typeof body.chip !== 'string') {
            fail(400, 'bad request');
        }
        const state = body.state === undefined ? {} : body.state;
        if (!isObject(state)) {
            fail(400, 'state must be an object');
        }
        return evaluateChip(getChip(body.chip), state as State);
    };

    const postDecode = (body: Body) => {
        const valid =
            isObject(body) &&
            typeof body.chip === 'string' &&
            typeof body.register === 'string' &&
            Number.isInteger(body.value) &&
            (body.value as number) >= 0 &&
            (body.value as number) <= 0xffffffff;
        if (!valid) {
            fail(400, 'bad request');
        }
        const {
            chip: chipName,
            register,
            value,
        } = body as {
            chip: string;
            register: string;
            value: number;
        };
        const chip = getChip(chipName);
        try {
            return decodeRegister(chip, register, value);
        } catch (e) {
            return fail(400, (e as Error).message);
        }
    };

    const postSolve = (body: Body) => {
        if (!isObject(body) || typeof body.chip !== 'string') {
            fail(400, 'bad request');
        }
        const { chip: chipName, ...request } = body;
        const chip = getChip(chipName as string);
        // candidates are verified by the same engine that computes the rates on screen
        const { session } = openSession(chip);
        return solve(
            chip,
            request,
            (state) => evaluateChip(chip, state),
            session && pllRatesOf(chip, session),
        );
    };

    const postRate = (body: Body): RateResult => {
        const valid =
            isObject(body) &&
            typeof body.chip === 'string' &&
            typeof body.node === 'string' &&
            typeof body.rate === 'number' &&
            body.rate >= 1 &&
            body.rate <= 1.8e19 &&
            (body.commit === undefined || typeof body.commit === 'boolean') &&
            (body.state === undefined || isObject(body.state));
        if (!valid) {
            fail(400, 'bad request');
        }

        const {
            chip: chipName,
            node,
            rate,
            commit = false,
            state = {},
        } = body as {
            chip: string;
            node: string;
            rate: number;
            commit?: boolean;
            state?: State;
        };
        const chip = getChip(chipName);

        const { session, why } = openSession(chip);
        const before = normalizeState(chip, state).state;

        /** Add what the settings `next` do; they are only handed out to be applied. */
        const describe = (result: RateResult, next: State): RateResult => {
            const targets = [node, ...(result.via ? [result.via] : [])];
            const old = evaluateChip(chip, before);
            const now = evaluateChip(chip, next);
            const known = new Set(old.errors.map((e) => `${e.id} ${e.msg}`));
            return {
                ...result,
                runs: now.freq[node] > 0,
                changes: stateChanges(before, next),
                affected: affectedClocks(chip, next, old.freq, now.freq, targets),
                errors: now.errors.filter((e) => !known.has(`${e.id} ${e.msg}`)),
                ...(commit && { state: next }),
            };
        };

        if (session) {
            const engine = { engine: 'driver' as const, driver: session.name };
            const target = rateNode(chip, session, node, Math.trunc(rate));
            if (target === undefined) {
                const error = 'nothing on the way to this clock can change its rate';
                return { ...engine, ok: false, rate: 0, error };
            }
            const via = target === node ? {} : { via: target };
            const ask = (set: boolean) =>
                driverRate(chip, session, state, target, Math.trunc(rate), set);
            const { state: next, ...result } = ask(commit);
            const settings = next ?? (result.ok ? ask(true).state : undefined);
            const answer = { ...engine, ...result, ...via };
            return settings ? describe(answer, settings) : answer;
        }

        // like the library: only the way to this node, no PLL or gate that others depend on
        const fixed = chip.nodes
            .filter((n) => (n.type === 'pll' || n.type === 'gate') && n.id !== node)
            .map((n) => n.id);
        const isGate = chip.nodes.some((n) => n.id === node && n.type === 'gate');
        const solved = solve(chip, {
            targets: [{ node, freq: rate }],
            fixed,
            state: isGate ? { ...state, [node]: true } : state,
            max_solutions: 1,
        });
        // undefined when nothing reaches the rate
        const best: Solution | undefined = solved.solutions[0];
        const pll = chip.nodes.find((n) => n.id === node && n.type === 'pll');
        const problem = (pll && valueProblem(pll, rate)) ?? {
            msg: 'no setting reaches this rate within the clock limits',
        };
        const answer: RateResult = {
            engine: 'model',
            ok: !!best,
            rate: best ? best.freq[node] : 0,
            ...(why ? { driver_warning: why } : {}),
            ...(best ? {} : { error: problem.msg, suggest: problem.suggest }),
        };
        // the gate itself stays as it is
        return best
            ? describe(answer, isGate ? { ...best.state, [node]: before[node] } : best.state)
            : answer;
    };

    const postPll = (body: Body): PllResult => {
        const valid =
            isObject(body) &&
            typeof body.chip === 'string' &&
            typeof body.node === 'string' &&
            (body.params === undefined ||
                (isObject(body.params) &&
                    Object.values(body.params).every((v) => Number.isSafeInteger(v)))) &&
            (body.spread === undefined ||
                (isObject(body.spread) &&
                    [body.spread.freq, body.spread.depth].every(
                        (v) => Number.isInteger(v) && (v as number) >= 0 && (v as number) < 2 ** 32,
                    ))) &&
            (body.state === undefined || isObject(body.state));
        if (!valid) {
            fail(400, 'bad request');
        }
        const chip = getChip(body.chip as string);
        const { session, why } = openSession(chip);
        if (!session) {
            return {
                ok: false,
                rate: 0,
                params: {},
                error: why || 'needs the chipset simulator',
            };
        }
        return driverPll(chip, session, body.state ?? {}, body.node as string, {
            params: body.params as PllParams | undefined,
            spread: body.spread as PllSpread | undefined,
        });
    };

    /** The simulator of a chip; memory images are not possible without. */
    const simulatorOf = (chip: Chip): DriverSession => {
        const { session, why } = openSession(chip);
        return session ?? fail(400, why || 'needs the chipset simulator');
    };

    const getMemoryMap = (name: string): MemoryMap => simulatorOf(getChip(name)).memoryMap();

    const postMemoryExport = (body: Body): MemoryExport => {
        if (!isObject(body) || typeof body.chip !== 'string' || !isObject(body.state)) {
            fail(400, 'bad request');
        }
        const chip = getChip(body.chip);
        return exportMemory(chip, simulatorOf(chip), body.state);
    };

    const isWord = (word: unknown): word is Word =>
        Array.isArray(word) &&
        word.length === 2 &&
        word.every((x) => Number.isSafeInteger(x) && x >= 0) &&
        word[0] % 4 === 0 &&
        word[1] <= 0xffffffff;

    const postMemoryImport = (body: Body): MemoryImport => {
        if (
            !isObject(body) ||
            typeof body.chip !== 'string' ||
            !isObject(body.state) ||
            !Array.isArray(body.words) ||
            !body.words.every(isWord) ||
            !(body.path === undefined || Number.isInteger(body.path))
        ) {
            fail(400, 'bad request');
        }
        const chip = getChip(body.chip);
        const path = body.path as number | undefined;
        return importMemory(chip, simulatorOf(chip), body.state, body.words, path);
    };

    const postSequence = (body: Body): RegisterSequence => {
        const valid =
            isObject(body) &&
            typeof body.chip === 'string' &&
            typeof body.node === 'string' &&
            (body.path === undefined || Number.isInteger(body.path)) &&
            (body.state === undefined || isObject(body.state));
        if (!valid) {
            fail(400, 'bad request');
        }
        const chip = getChip(body.chip as string);
        const node = body.node as string;
        const { session, why } = openSession(chip);
        if (!session) {
            const error = why || 'needs the chipset simulator';
            return { ok: false, clock: node, rate: 0, paths: [], steps: [], notes: [], error };
        }
        return registerSequence(chip, session, body.state ?? {}, node, body.path as number);
    };

    const postChange = (body: Body): RegisterSequence => {
        const valid =
            isObject(body) &&
            typeof body.chip === 'string' &&
            isObject(body.from) &&
            isObject(body.to) &&
            (body.path === undefined || Number.isInteger(body.path));
        if (!valid) {
            fail(400, 'bad request');
        }
        const chip = getChip(body.chip as string);
        const { session, why } = openSession(chip);
        if (!session) {
            const error = why || 'needs the chipset simulator';
            return { ok: false, paths: [], steps: [], notes: [], error };
        }
        return changeSequence(chip, session, body.from, body.to, body.path as number);
    };

    /* ---- projects: saved settings of one chip ----------------------------------------------- */

    const listProjects = (): ProjectInfo[] => {
        let files: string[] = [];
        try {
            files = fs.readdirSync(projectDir);
        } catch {
            // nothing saved yet
        }
        return files
            .filter((f) => f.endsWith('.json') && isProjectName(f.slice(0, -5)))
            .flatMap((f) => {
                const file = path.join(projectDir, f);
                const doc = readProject(file);
                if (!doc) {
                    return [];
                }
                const modified = Math.floor(fs.statSync(file).mtimeMs / 1000);
                return [{ name: f.slice(0, -5), chip: doc.chip, modified }];
            });
    };

    const openProject = (file: string, name: string): Project => {
        if (!fs.existsSync(file)) {
            fail(404, 'no such project');
        }
        return projectOf(readProject(file), name, file);
    };

    /** The settings in a project file; `file` is where it is kept, if it is one of ours. */
    const projectOf = (doc: ProjectFile | null, name: string, file?: string): Project => {
        if (!doc) {
            fail(400, 'not a clockcfg project file');
        }
        if (doc.version !== 1) {
            fail(400, 'unsupported project version');
        }
        const chip = getChip(doc.chip);
        const need = chip.state_version ?? 0;
        const have = typeof doc.state_version === 'number' ? doc.state_version : 0;
        const stale = have < need;
        // a session nobody saved is not worth more than the new defaults; it also must not stay
        // tied to its project, or the next Save would write the defaults over that project
        if (stale && file === autosaveFile(doc.chip)) {
            return {
                name,
                chip: doc.chip,
                state: defaultState(chip),
                warnings: [
                    {
                        id: '',
                        msg: `settings version ${have} is older than the chip (${need}); chip defaults used`,
                    },
                ],
            };
        }
        const { state, warnings } = normalizeState(chip, doc.state);
        if (stale) {
            warnings.unshift({
                id: '',
                msg: `saved for version ${have} of the chip settings (now ${need}); saved values kept, new settings use the chip defaults`,
            });
        }
        return {
            name,
            chip: doc.chip,
            state,
            warnings,
            ...(typeof doc.project === 'string' && { project: doc.project }),
        };
    };

    /** What a project file has to contain. */
    const projectDoc = (
        chipName: string,
        body: Body,
    ): { doc: ProjectFile; warnings: SaveResult['warnings'] } => {
        if (!isObject(body) || !isObject(body.state)) {
            fail(400, 'state must be an object');
        }
        const chip = getChip(chipName);
        const { state, warnings } = normalizeState(chip, body.state);
        const doc: ProjectFile = {
            format: 'clockcfg-project',
            version: 1,
            chip: chipName,
            state,
            ...(chip.state_version !== undefined && { state_version: chip.state_version }),
        };
        return { doc, warnings };
    };

    /** A project as text, to be given to someone else. */
    const postProjectExport = (body: Body): { text: string } => {
        if (!isObject(body) || typeof body.chip !== 'string') {
            fail(400, 'bad request');
        }
        return { text: JSON.stringify(projectDoc(body.chip, body).doc, null, 4) + '\n' };
    };

    /** The settings in the text of a project file. Nothing is stored. */
    const postProjectImport = (body: Body): Project => {
        if (!isObject(body) || typeof body.text !== 'string') {
            fail(400, 'bad request');
        }
        const doc = parseProject(body.text);
        if (doc && !store.list().includes(doc.chip)) {
            fail(404, `it is for the chip "${doc.chip}", which is not installed here`);
        }
        const project = projectOf(doc, '');
        // a session of someone else names a project that is not here
        delete project.project;
        const given = isObject(doc!.state) ? doc!.state : {};
        for (const id of Object.keys(defaultState(getChip(project.chip)))) {
            if (!Object.hasOwn(given, id)) {
                project.warnings.push({ id, msg: 'not in the file, default used' });
            }
        }
        return project;
    };

    const saveProject = (
        file: string,
        chipName: string,
        body: Body,
        autosave: boolean,
    ): SaveResult => {
        const { doc, warnings } = projectDoc(chipName, body);
        if (autosave && isProjectName(body.project as string)) {
            doc.project = body.project;
        }
        writeAtomic(file, JSON.stringify(doc, null, 4));
        return { ok: true, warnings };
    };

    /* ---- node positions --------------------------------------------------------------------- */

    const getLayout = (name: string): Layout => {
        const files = layoutFiles(name);
        if (fs.existsSync(files.xml)) {
            try {
                return parseLayout(fs.readFileSync(files.xml, 'utf8'));
            } catch (e) {
                return fail(500, `${files.xml}: ${(e as Error).message}`);
            }
        }
        if (fs.existsSync(files.json)) {
            return JSON.parse(fs.readFileSync(files.json, 'utf8')) as Layout;
        }
        return fail(404, 'no saved layout');
    };

    const putLayout = (name: string, body: Body): SaveResult => {
        if (!isObject(body)) {
            fail(400, 'bad layout');
        }
        for (const [id, position] of Object.entries(body as Record<string, Body>)) {
            const valid =
                isObject(position) && Number.isFinite(position.x) && Number.isFinite(position.y);
            if (!valid) {
                fail(400, 'bad node position: ' + id);
            }
        }
        const xml = serializeLayout(getChip(name), name, body as unknown as Layout);
        writeAtomic(layoutFiles(name).xml, xml);
        return { ok: true };
    };

    const deleteLayout = (name: string): SaveResult => {
        const files = layoutFiles(name);
        fs.rmSync(files.xml, { force: true });
        fs.rmSync(files.json, { force: true });
        return { ok: true };
    };

    /* ---- routing ---------------------------------------------------------------------------- */

    /** Reject names that could leave their directory, then call the handler. */
    const named =
        (handler: (name: string, body: Body) => unknown, check: (name: string) => boolean) =>
        (name: string, body: Body): unknown => {
            if (!check(name)) {
                fail(
                    400,
                    'bad name (use letters, digits, _ and -; not starting with _, and no device name such as con)',
                );
            }
            return handler(name, body);
        };

    const routes: Record<string, (argument: string, body: Body) => unknown> = {
        'GET chips': () => store.list(),
        'GET chip': chipResponse,
        'POST evaluate': (_, body) => postEvaluate(body),
        'POST decode': (_, body) => postDecode(body),
        'POST solve': (_, body) => postSolve(body),
        'POST rate': (_, body) => postRate(body),
        'POST pll': (_, body) => postPll(body),
        'POST sequence': (_, body) => postSequence(body),
        'POST change-sequence': (_, body) => postChange(body),
        'POST preset': (_, body) => postPreset(body),
        'GET memory-map': getMemoryMap,
        'POST memory-export': (_, body) => postMemoryExport(body),
        'POST memory-import': (_, body) => postMemoryImport(body),

        'GET projects': listProjects,
        'GET project': named((name) => openProject(projectFile(name), name), isProjectName),
        'PUT project': named((name, body) => {
            if (!isObject(body) || typeof body.chip !== 'string') {
                fail(400, 'bad request');
            }
            return saveProject(projectFile(name), body.chip, body, false);
        }, isProjectName),
        'DELETE project': named((name) => {
            fs.rmSync(projectFile(name), { force: true });
            return { ok: true };
        }, isProjectName),

        'POST project-export': (_, body) => postProjectExport(body),
        'POST project-import': (_, body) => postProjectImport(body),

        'GET autosave': named((chip) => openProject(autosaveFile(chip), ''), validName),
        'PUT autosave': named(
            (chip, body) => saveProject(autosaveFile(chip), chip, body, true),
            validName,
        ),

        'GET layout': named(getLayout, validName),
        'PUT layout': named(putLayout, validName),
        'DELETE layout': named(deleteLayout, validName),
    };

    return function request(method, route, body) {
        const [head, argument = '', extra] = String(route).split('/');
        const key = `${method} ${head}`;
        if (extra !== undefined || !Object.hasOwn(routes, key)) {
            return { status: 404, body: { error: 'not found' } };
        }
        try {
            return { status: 200, body: routes[key](argument, body) };
        } catch (e) {
            let status = 500;
            if (e instanceof HttpError) {
                status = e.status;
            } else if (e instanceof BadRequest) {
                status = 400;
            }
            return { status, body: { error: (e as Error).message } };
        }
    };
}
