/*
 * Editors for the settings of a node, used by the diagram, the tree and the detail panel. Which
 * editor a node gets depends only on its kind and its allowed values.
 */
import type {
    ClockNode,
    PllField,
    PllInfo,
    PllParams,
    PllResult,
    PllSpread,
} from '../shared/types';
import { pllSettings } from '../shared/pll-params.js';
import { api } from './api.js';
import { applyChanges, commitValue } from './controller.js';
import { html, option, setStatus } from './dom.js';
import { formatClock, formatHz } from './format.js';
import { app, bypassNote, chip, nodeById } from './store.js';

/** Refreshes a control from app.state (and app.result). */
export type Sync = () => void;

export interface Editor {
    element: HTMLElement;
    sync: Sync;
}

/**
 * Value editor of a divider, multiplier, PLL or adjustable oscillator; null if there is nothing
 * to edit. `commit`: with every key, or when the field is left or Enter is pressed.
 */
export function valueEditor(node: ClockNode, commit: 'typing' | 'done'): Editor | null {
    if (node.values) {
        const select = html('select');
        select.ariaLabel = node.label;
        select.append(...node.values.map((v) => option(v)));
        select.onchange = () => commitValue(node.id, Number(select.value));
        const sync = (): void => {
            select.value = String(app.state[node.id]);
        };
        return { element: select, sync };
    }
    if (!node.range && node.type !== 'pll') {
        return null;
    }

    const input = html('input');
    input.type = 'number';
    input.ariaLabel = node.label;
    // oscillators and PLLs are edited in MHz
    const scale = node.type === 'source' || node.type === 'pll' ? 1e6 : 1;
    input.step = scale > 1 ? 'any' : '1';
    input.min = String((node.range?.[0] ?? 0) / scale);
    if (node.range) {
        input.max = String(node.range[1] / scale);
        input.title = `${input.min} \u2013 ${input.max}${scale > 1 ? ' MHz' : ''}`;
    }
    const show = (): void => {
        input.value = String((app.state[node.id] as number) / scale);
    };
    const store = (): void => {
        const value = Math.round(+input.value * scale);
        if (input.value !== '' && !isNaN(value) && value !== app.state[node.id]) {
            commitValue(node.id, value);
        }
    };
    if (commit === 'typing') {
        input.oninput = store;
    } else {
        input.onchange = () => {
            store();
            show();
        };
    }
    const sync = (): void => {
        // do not overwrite what is being typed
        if (document.activeElement !== input) {
            show();
        }
    };
    return { element: input, sync };
}

/**
 * Drop-down list of the inputs of a mux with their frequencies. The list is filled when it is
 * about to open: a chip can have thousands of inputs in all.
 */
export function inputSelect(node: ClockNode): Editor {
    const select = html('select');
    select.ariaLabel = `Input of ${node.label}`;
    const sync = (): void => {
        const selected = String(app.state[node.id]);
        if (select.value !== selected) {
            select.replaceChildren(option(selected));
            select.value = selected;
        }
        select.title = selected;
    };
    const fillList = (): void => {
        const selected = String(app.state[node.id]);
        select.replaceChildren(
            ...node.inputs!.map((id) =>
                option(
                    id,
                    `${id} \u2014 ${formatClock(app.result?.freq[id])}${bypassNote(nodeById(id))}`,
                ),
            ),
        );
        select.value = selected;
    };
    const shrink = (): void => {
        select.replaceChildren(option(String(app.state[node.id])));
    };
    select.addEventListener('pointerdown', fillList);
    select.addEventListener('focus', fillList);
    select.addEventListener('blur', shrink);
    select.onchange = () => commitValue(node.id, select.value);
    return { element: select, sync };
}

/** On/off switch of a gate or a PLL. A PLL comes back with the rate it had. */
export function powerSwitch(node: ClockNode): Editor {
    const element = html('button', 'power');
    element.role = 'switch';
    element.ariaLabel = `${node.label} on`;
    let lastRate = 0;
    const isOn = (): boolean =>
        node.type === 'pll' ? Number(app.state[node.id]) > 0 : !!app.state[node.id];
    element.onclick = () => {
        if (node.type !== 'pll') {
            commitValue(node.id, !isOn());
        } else if (isOn()) {
            commitValue(node.id, 0);
        } else {
            const rate = lastRate || Number(chip().default_state[node.id]);
            if (rate > 0) {
                commitValue(node.id, rate);
            } else {
                setStatus(`${node.label}: enter a frequency to turn the PLL on`, true);
            }
        }
    };
    const sync = (): void => {
        element.ariaChecked = String(isOn());
        if (node.type === 'pll' && isOn()) {
            lastRate = Number(app.state[node.id]);
        }
    };
    return { element, sync };
}

/**
 * Settings inside a PLL: its ratio, or its spread spectrum modulation. The library decides which
 * fields there are. The simulator checks a change and turns it into a rate; the rate and all
 * fields are stored. A PLL that is off often needs several fields before the ratio is possible:
 * they are kept here until then, and turn the PLL on.
 */
export function pllEditor(node: ClockNode, group: PllField['group']): Editor {
    const element = html('span', 'ratio');
    let inputs = new Map<string, HTMLInputElement>();
    let draft: PllParams = {};
    const info = (): PllInfo | undefined => app.result?.pll?.[node.id];
    // off, or without a ratio because its rate was refused
    const isOff = (): boolean =>
        !(Number(app.state[node.id]) > 0) ||
        !info()?.fields.some((f) => f.group === 'ratio' && f.value !== 0);

    const send = async (
        label: string,
        change: { params?: PllParams; spread?: PllSpread },
    ): Promise<void> => {
        const problem = (text: string): void => {
            setStatus(`${node.label} ${label}: ${text}`, true);
            sync(true);
        };
        const chipName = app.chipName;
        try {
            const result = await api<PllResult>('pll', 'POST', {
                chip: chipName,
                state: app.state,
                node: node.id,
                ...change,
            });
            if (chipName !== app.chipName) {
                return;
            }
            if (!result.ok && isOff()) {
                setStatus(`${node.label} stays off, fill in the whole ratio: ${result.error}`);
                return;
            }
            if (!result.ok) {
                problem(result.error ?? 'not possible');
                return;
            }
            draft = {};
            applyChanges(pllSettings(node.id, result.rate, result.params));
            setStatus(`${node.label}: ${formatHz(result.rate)}`);
        } catch (e) {
            problem((e as Error).message);
        }
    };

    const applyField = (field: PllField, input: HTMLInputElement): void => {
        const value = isSwitch(field) ? Number(input.checked) : Number(input.value);
        const label = field.name.toUpperCase();
        if (input.value === '' || !Number.isInteger(value)) {
            setStatus(`${node.label} ${label}: must be a whole number`, true);
            sync(true);
            return;
        }
        if (group === 'spread' && input.checked && !info()?.spread?.depth) {
            setStatus(`${node.label}: set the modulation depth (%) first`, true);
            sync(true);
            return;
        }
        const params = { ...draft, [field.name]: value };
        if (isOff()) {
            draft = params;
        }
        void send(label, { params });
    };

    // kHz and %: the library finds the fields that come closest
    const applySpread = (key: keyof PllSpread, input: HTMLInputElement): void => {
        const { freq = 0, depth = 0 } = info()?.spread ?? {};
        const value = Math.round(Number(input.value) * SPREAD_UNITS[key].scale);
        if (input.value === '' || !(value >= 0)) {
            setStatus(`${node.label}: enter a number`, true);
            sync(true);
            return;
        }
        void send('modulation', { spread: { freq, depth, [key]: value } });
    };

    const addInput = (key: string, name: string, unit = ''): HTMLInputElement => {
        const input = html('input');
        input.type = 'number';
        input.ariaLabel = `${node.label} ${key}`;
        const box = html('label', '', name);
        box.append(input);
        if (unit) {
            box.append(unit);
        }
        element.append(box);
        inputs.set(key, input);
        return input;
    };

    const build = (fields: PllField[], spread: boolean): void => {
        inputs = new Map();
        element.replaceChildren();
        for (const field of fields.filter(isSwitch)) {
            const input = addInput(field.name, field.name.toUpperCase());
            input.type = 'checkbox';
            input.onchange = () => applyField(field, input);
        }
        if (spread) {
            for (const key of ['freq', 'depth'] as const) {
                const input = addInput(key, '', SPREAD_UNITS[key].unit);
                input.min = '0';
                input.step = 'any';
                input.title = SPREAD_UNITS[key].title;
                input.onchange = () => applySpread(key, input);
            }
        }
        for (const field of fields.filter((f) => !isSwitch(f))) {
            const input = addInput(field.name, field.name.toUpperCase());
            input.step = '1';
            if (field.min !== undefined && field.max !== undefined) {
                input.min = String(field.min);
                input.max = String(field.max);
                input.title = `${field.min} to ${field.max}`;
            }
            input.onchange = () => applyField(field, input);
        }
    };

    const sync = (force = false): void => {
        if (!isOff()) {
            draft = {};
        }
        const spread = group === 'spread' && !isOff() ? info()?.spread : undefined;
        // a field with a single value cannot be set
        const fields = (info()?.fields ?? []).filter(
            (f) => f.group === group && (f.max === undefined || f.max !== f.min),
        );
        const shown = group === 'ratio' || spread ? fields : [];
        const values = new Map<string, number>(
            shown.map((f) => [f.name, draft[f.name] ?? f.value]),
        );
        if (spread) {
            values.set('freq', spread.freq / SPREAD_UNITS.freq.scale);
            values.set('depth', spread.depth / SPREAD_UNITS.depth.scale);
        }
        if (group === 'spread' && !spread) {
            inputs = new Map();
            element.replaceChildren('while the PLL runs');
            return;
        }
        if ([...values.keys()].sort().join() !== [...inputs.keys()].sort().join()) {
            build(shown, !!spread);
        }
        for (const [name, input] of inputs) {
            const value = values.get(name)!;
            input.checked = value === 1;
            if (force || document.activeElement !== input) {
                input.value = input.type === 'checkbox' ? 'on' : String(value);
            }
        }
    };
    return { element, sync: () => sync() };
}

const isSwitch = (f: PllField): boolean => f.min === 0 && f.max === 1;

const SPREAD_UNITS = {
    freq: { unit: 'kHz', scale: 1e3, title: 'Modulation frequency' },
    depth: { unit: '%', scale: 1e4, title: 'Modulation depth, in % of the clock' },
} as const;

/** Tells in one line that a PLL modulates its clock; empty if it does not. */
export function spreadNote(node: ClockNode): Editor {
    const element = html('span', 'spread');
    element.title = 'Spread spectrum: modulation frequency and depth';
    const sync = (): void => {
        const spread = app.result?.pll?.[node.id]?.spread;
        const { freq, depth } = SPREAD_UNITS;
        element.textContent =
            spread?.on && Number(app.state[node.id]) > 0
                ? `SSC ${spread.freq / freq.scale} ${freq.unit} ${spread.depth / depth.scale} ${depth.unit}`
                : '';
    };
    return { element, sync };
}
