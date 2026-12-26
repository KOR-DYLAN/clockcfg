/*
 * "Compare": the current settings, a project, a preset or a memory dump side by side.
 */
import type { EvalResult, PresetApplyResult, Project, ProjectInfo, State } from '../shared/types';
import {
    compare,
    type ClockDifference,
    type Comparison,
    type SettingDifference,
    settingName,
    type Side,
    takeSettings,
} from '../shared/compare.js';
import { api } from './api.js';
import { settingText } from './change-text.js';
import { applyStateWithHighlight } from './controller.js';
import { select } from './detail.js';
import { showSheet } from './diagram.js';
import { button, byId, html, option, setStatus } from './dom.js';
import { formatClock } from './format.js';
import { closeModal, openModal } from './modal.js';
import { openChangeSequence } from './sequence-dialog.js';
import { app, chip, nodeById, sheetOf } from './store.js';

/** Rows of a table; the filter finds the others. */
const ROWS = 500;

interface Source {
    /** What the choice is remembered by. */
    id: string;
    label: string;
    group: string;
    load(): State | Promise<State>;
}

const CURRENT = 'current';
const DUMP = 'dump';
const LOAD_DUMP = 'load-dump';

/** The last dump that was handed over by "Load memory". */
let dump: { chip: string; state: State } | undefined;
/** The last choice, so that a look at the diagram in between does not lose it. */
let last: { chip: string; a: string; b: string } | undefined;

async function listSources(): Promise<Source[]> {
    const current: Source = {
        id: CURRENT,
        label: 'Current settings',
        group: '',
        load: () => app.state,
    };
    const presets = (chip().presets ?? []).map(({ id, title }): Source => ({
        id: 'preset:' + id,
        label: title || id,
        group: 'Presets',
        load: async () => {
            const body = { chip: app.chipName, preset: id };
            return (await api<PresetApplyResult>('preset', 'POST', body)).state;
        },
    }));
    const defaults: Source = {
        id: 'defaults',
        label: 'Chip defaults',
        group: 'Presets',
        load: () => chip().default_state,
    };
    const projects = (await api<ProjectInfo[]>('projects'))
        .filter((p) => p.chip === app.chipName)
        .sort((x, y) => y.modified - x.modified)
        .map(({ name }): Source => ({
            id: 'project:' + name,
            label: name === app.project ? `${name} (as saved)` : name,
            group: 'Projects',
            load: async () => (await api<Project>('project/' + name)).state,
        }));
    const { state } = dump?.chip === app.chipName ? dump : {};
    const loaded: Source[] = state
        ? [{ id: DUMP, label: 'Memory dump', group: 'Memory', load: () => state }]
        : [];
    return [current, ...projects, ...(presets.length ? presets : [defaults]), ...loaded];
}

function sourceSelect(sources: Source[], label: string): HTMLSelectElement {
    const element = html('select');
    element.ariaLabel = label;
    const groups = new Map<string, HTMLElement>();
    const groupOf = (name: string): HTMLElement => {
        if (!name) {
            return element;
        }
        let group = groups.get(name);
        if (!group) {
            group = html('optgroup');
            (group as HTMLOptGroupElement).label = name;
            groups.set(name, group);
            element.append(group);
        }
        return group;
    };
    sources.forEach((s) => groupOf(s.group).append(option(s.id, s.label)));
    if (chip().engine.kind === 'driver') {
        groupOf('Memory').append(option(LOAD_DUMP, 'Load a memory dump…'));
    }
    return element;
}

async function sideOf(source: Source): Promise<Side> {
    const state = { ...chip().default_state, ...(await source.load()) };
    const result = await api<EvalResult>('evaluate', 'POST', { chip: app.chipName, state });
    return { state, result };
}

/** How a rate differs: in percent, or that the clock starts or stops. */
function changeOf({ a, b }: ClockDifference): string {
    if (!a || !b) {
        return a ? 'stops' : 'starts';
    }
    const percent = (b / a - 1) * 100;
    const digits = Math.abs(percent) < 1 ? percent.toPrecision(2) : percent.toFixed(1);
    return `${percent > 0 ? '+' : ''}${digits} %`;
}

function table(head: string[], rows: HTMLElement[][]): HTMLElement {
    const element = html('table', 'cmp');
    const header = html('tr');
    header.append(...head.map((text) => html('th', '', text)));
    element.append(html('thead'), html('tbody'));
    element.tHead!.append(header);
    element.tBodies[0].append(
        ...rows.map((cells) => {
            const row = html('tr');
            row.append(
                ...cells.map((content) => {
                    const cell = html('td');
                    cell.append(content);
                    return cell;
                }),
            );
            return row;
        }),
    );
    return element;
}

function nodeLink(id: string, text: string): HTMLElement {
    const link = button(text, () => {
        const node = nodeById(id)!;
        closeModal();
        select(id);
        if (app.view === 'diagram') {
            showSheet(sheetOf(node), id);
        }
    });
    link.className = 'link';
    link.title = 'Show this node; Compare opens with the same choice again';
    return link;
}

function fillDialog(
    body: HTMLElement,
    sources: Source[],
    choice: { a: string; b: string },
    loadDump: () => void,
): void {
    const byKey = new Map(sources.map((s) => [s.id, s]));
    const left = sourceSelect(sources, 'First settings');
    const right = sourceSelect(sources, 'Second settings');
    left.value = choice.a;
    right.value = choice.b;
    const swap = button('⇄', () => {
        [left.value, right.value] = [right.value, left.value];
        void update();
    });
    swap.title = swap.ariaLabel = 'Swap the two sides';
    const pick = html('div', 'cmppick');
    pick.append(left, swap, right);

    let view: 'settings' | 'clocks' = 'settings';
    let sides: { a: Side; b: Side } | undefined;
    let found: Comparison = { settings: [], clocks: [] };
    /** Results of an earlier choice are dropped. */
    let run = 0;

    const message = html('p', 'msg');
    message.setAttribute('role', 'status');
    const tabs = html('span', 'btns');
    const settingsTab = button('Settings', () => show('settings'));
    const clocksTab = button('Clocks', () => show('clocks'));
    tabs.append(settingsTab, clocksTab);
    const filter = html('input');
    filter.type = 'text';
    filter.placeholder = 'Filter by name';
    filter.ariaLabel = 'Filter by name';
    filter.oninput = () => show(view);
    const bar = html('div', 'cmpbar');
    bar.append(tabs, filter);
    const list = html('div', 'cmplist');

    const names = (): [string, string] => [
        byKey.get(left.value)!.label,
        byKey.get(right.value)!.label,
    ];
    /** The side whose settings can be taken over: the one beside the current settings. */
    const other = (): Side | undefined => {
        if (!sides || (left.value === CURRENT) === (right.value === CURRENT)) {
            return undefined;
        }
        return left.value === CURRENT ? sides.b : sides.a;
    };
    const take = (ids: string[]): void => {
        applyStateWithHighlight(takeSettings(app.state, other()!.state, ids));
        void update();
    };

    const settingRow = (d: SettingDifference, i: number, all: SettingDifference[]) => {
        const text = (value: SettingDifference['a']): string =>
            value === null
                ? '–'
                : d.param === undefined
                  ? settingText(d.node, value)
                  : String(value);
        const cells = [
            nodeLink(d.node, settingName(d)),
            html('span', '', text(d.a)),
            html('span', '', text(d.b)),
        ];
        if (other()) {
            // the settings of one PLL belong together
            const first = all[i - 1]?.node !== d.node;
            const use = button('Use', () => take([d.node]));
            use.title = `Take ${d.node} into the current settings`;
            cells.push(first ? use : html('span'));
        }
        return cells;
    };
    const clockRow = (d: ClockDifference) => [
        nodeLink(d.node, d.node),
        html('span', '', formatClock(d.a)),
        html('span', '', formatClock(d.b)),
        html('span', '', changeOf(d)),
    ];

    const show = (next: typeof view): void => {
        view = next;
        settingsTab.textContent = `Settings (${found.settings.length})`;
        clocksTab.textContent = `Clocks (${found.clocks.length})`;
        settingsTab.setAttribute('aria-pressed', String(view === 'settings'));
        clocksTab.setAttribute('aria-pressed', String(view === 'clocks'));
        const text = filter.value.trim().toLowerCase();
        const matches = (d: { node: string }): boolean => d.node.toLowerCase().includes(text);
        const [a, b] = names();

        const settings = found.settings.filter(matches);
        const clocks = found.clocks.filter(matches);
        const count = view === 'settings' ? settings.length : clocks.length;
        list.replaceChildren();
        if (!sides) {
            return;
        }
        if (!count) {
            const what = view === 'settings' ? 'settings' : 'clock rates';
            const none = text ? 'No difference matches the filter.' : `The ${what} are the same.`;
            list.append(html('p', 'msg', none));
        } else if (view === 'settings') {
            const rows = settings.slice(0, ROWS).map(settingRow);
            list.append(table(['Setting', a, b, ...(other() ? [''] : [])], rows));
        } else {
            list.append(table(['Clock', a, b, 'Change'], clocks.slice(0, ROWS).map(clockRow)));
        }
        if (count > ROWS) {
            list.append(html('p', 'msg', `… ${count - ROWS} more: use the filter.`));
        }
    };

    const update = async (): Promise<void> => {
        const current = ++run;
        last = { chip: app.chipName, a: left.value, b: right.value };
        const say = (text: string, isError = false): void => {
            message.textContent = text;
            message.className = isError ? 'msg bad' : 'msg';
        };
        useAll.hidden = copy.disabled = sequence.disabled = true;
        try {
            const [a, b] = await Promise.all([left, right].map((s) => sideOf(byKey.get(s.value)!)));
            if (current !== run) {
                return;
            }
            sides = { a, b };
            found = compare(chip().nodes, a, b);
            const errors = [a, b]
                .map((side, i) => ({ name: names()[i], n: side.result.errors.length }))
                .filter(({ n }) => n)
                .map(({ name, n }) => `${name} has ${n} error${n > 1 ? 's' : ''}.`);
            say(errors.join(' '), errors.length > 0);
        } catch (e) {
            if (current !== run) {
                return;
            }
            sides = undefined;
            found = { settings: [], clocks: [] };
            say((e as Error).message, true);
        }
        const nodes = new Set(found.settings.map((d) => d.node)).size;
        useAll.hidden = !other() || !nodes;
        if (!useAll.hidden) {
            const name = names()[left.value === CURRENT ? 1 : 0];
            useAll.title = `Take all settings of ${name} into the current ones`;
        }
        copy.disabled = !sides;
        sequence.disabled = !nodes;
        show(view);
    };

    const choose = (side: HTMLSelectElement, before: () => string) => () => {
        if (side.value === LOAD_DUMP) {
            side.value = before();
            loadDump();
            return;
        }
        void update();
    };
    left.onchange = choose(left, () => last!.a);
    right.onchange = choose(right, () => last!.b);

    const useAll = button('Use all', () => {
        take(found.settings.map((d) => d.node));
        setStatus('settings taken over: Undo takes them back');
    });
    const copy = button('Copy', () => {
        const [a, b] = names();
        const lines = [
            ['Setting', a, b],
            ...found.settings.map((d) => [settingName(d), String(d.a ?? ''), String(d.b ?? '')]),
            [],
            ['Clock (Hz)', a, b, 'Change'],
            ...found.clocks.map((d) => [d.node, String(d.a), String(d.b), changeOf(d)]),
        ];
        navigator.clipboard
            .writeText(lines.map((l) => l.join('\t')).join('\n') + '\n')
            .then(() => {
                copy.textContent = 'Copied';
                setTimeout(() => (copy.textContent = 'Copy'), 1500);
            })
            .catch((e: Error) => {
                message.textContent = 'copy failed: ' + e.message;
                message.className = 'msg bad';
            });
    });
    copy.title = 'All differences as a table for a spreadsheet';
    const sequence = button('Register sequence…', () => {
        const [a, b] = names();
        openChangeSequence(
            { name: a, state: sides!.a.state },
            { name: b, state: sides!.b.state },
            () => void openCompare(),
        );
    });
    sequence.title = 'Register writes that lead from the left settings to the right ones';
    sequence.hidden = chip().engine.kind !== 'driver';
    const actions = html('div', 'acts');
    actions.append(button('Close', closeModal), copy, sequence, useAll);
    body.append(pick, message, bar, list, actions);
    void update();
}

let loadDump = (): void => {};

/** With `imported`: the settings of a memory dump, beside the current ones. */
export async function openCompare(imported?: State): Promise<void> {
    if (imported) {
        dump = { chip: app.chipName, state: imported };
    }
    const sources = await listSources();
    const known = (id: string | undefined): id is string => sources.some((s) => s.id === id);
    // what the current settings started from
    const base = [app.project && 'project:' + app.project, 'preset:' + app.presetId].find(
        (id) => id && known(id),
    );
    let choice = { a: base || sources[1].id, b: CURRENT };
    if (imported) {
        choice = { a: CURRENT, b: DUMP };
    } else if (last?.chip === app.chipName && known(last.a) && known(last.b)) {
        choice = { a: last.a, b: last.b };
    }
    openModal('Compare settings', (body) => fillDialog(body, sources, choice, loadDump), true);
}

/** `onLoadDump` opens the dialog that reads a dump. */
export function initCompare(onLoadDump: () => void): void {
    loadDump = onLoadDump;
    byId('compareBtn').onclick = () => {
        openCompare().catch((e: Error) => setStatus('compare failed: ' + e.message, true));
    };
}
