/*
 * Editors for the settings of a node, used by the diagram, the tree and the detail panel. Which
 * editor a node gets depends only on its kind and its allowed values.
 */
import type { ClockNode, PllRatioResult } from '../shared/types';
import { api } from './api.js';
import { commitValue } from './controller.js';
import { html, option, setStatus } from './dom.js';
import { formatClock, formatHz } from './format.js';
import { app, chip } from './store.js';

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
                option(id, `${id} \u2014 ${formatClock(app.result?.freq[id])}`),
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
 * The dividers and multipliers inside a PLL. A change is turned into a rate by the simulator and
 * stored as that; empty while the PLL is off or its ratio is not known.
 */
export function ratioEditor(node: ClockNode): Editor {
    const element = html('span', 'ratio');
    let inputs = new Map<string, HTMLInputElement>();

    const apply = async (field: string, input: HTMLInputElement): Promise<void> => {
        const value = Number(input.value);
        const problem = (text: string): void => {
            setStatus(`${node.label} ${field.toUpperCase()}: ${text}`, true);
            sync(true);
        };
        if (input.value === '' || !Number.isInteger(value)) {
            problem('must be a whole number');
            return;
        }
        const chipName = app.chipName;
        try {
            const result = await api<PllRatioResult>('pll', 'POST', {
                chip: chipName,
                state: app.state,
                node: node.id,
                ratio: { [field]: value },
            });
            if (chipName !== app.chipName) {
                return;
            }
            if (!result.ok) {
                problem(result.error ?? 'not possible');
                return;
            }
            commitValue(node.id, result.rate);
            setStatus(`${node.label}: ${formatHz(result.rate)}`);
        } catch (e) {
            problem((e as Error).message);
        }
    };

    const sync = (force = false): void => {
        const ratio = app.result?.pll?.[node.id] ?? {};
        const fields = Object.keys(ratio);
        if (fields.join() !== [...inputs.keys()].join()) {
            inputs = new Map();
            element.replaceChildren();
            for (const field of fields) {
                const input = html('input');
                input.type = 'number';
                input.step = '1';
                input.ariaLabel = `${node.label} ${field}`;
                input.onchange = () => void apply(field, input);
                const box = html('label', '', field.toUpperCase());
                box.append(input);
                element.append(box);
                inputs.set(field, input);
            }
        }
        for (const [field, input] of inputs) {
            if (force || document.activeElement !== input) {
                input.value = String(ratio[field]);
            }
        }
    };
    return { element, sync: () => sync() };
}
