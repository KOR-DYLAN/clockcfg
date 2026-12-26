/*
 * "Register sequence": the register writes that set the clock of a node, as text for a tool.
 */
import type { ClockNode, RegisterSequence } from '../shared/types';
import { formatSequence, SEQUENCE_FORMATS, tokenize } from '../shared/register-format.js';
import { api } from './api.js';
import { button, html, option } from './dom.js';
import { formatHz } from './format.js';
import { closeModal, openModal } from './modal.js';
import { app } from './store.js';

const FORMAT_KEY = 'clockcfg.sequenceFormat';

function checkbox(
    text: string,
    checked: boolean,
    onChange: () => void,
): [HTMLElement, HTMLInputElement] {
    const label = html('label');
    const input = html('input');
    input.type = 'checkbox';
    input.checked = checked;
    input.onchange = onChange;
    label.append(input, text);
    return [label, input];
}

/** Coloured, read-only text. Whatever is copied from it is plain text. */
function codeView(): HTMLElement {
    const view = html('pre', 'seqtext');
    view.tabIndex = 0;
    view.setAttribute('role', 'region');
    view.setAttribute('aria-label', 'Register sequence');
    view.addEventListener('copy', (event) => {
        event.clipboardData?.setData('text/plain', getSelection()?.toString() ?? '');
        event.preventDefault();
    });
    // select this text, not the whole page
    view.addEventListener('keydown', (event) => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
            event.preventDefault();
            getSelection()?.selectAllChildren(view);
        }
    });
    return view;
}

function fillDialog(body: HTMLElement, node: ClockNode): void {
    // the settings at the time of opening
    const request = { chip: app.chipName, state: structuredClone(app.state), node: node.id };
    let sequence: RegisterSequence | undefined;
    /** Clocks the user left out. */
    const skipped = new Set<string>();

    const tabs = html('div', 'btns');
    const map = html('select');
    map.title = 'Address map: the bus master that does the writes';
    map.hidden = true;
    const bar = html('div', 'seqbar');
    bar.append(tabs, map);

    const clocks = html('div', 'seqclocks');
    const hint = html('p', 'msg', '');
    /** What is shown, without colours. */
    let plain = '';
    const text = codeView();
    const notes = html('ul', 'seqnotes');

    let format =
        SEQUENCE_FORMATS.find((f) => f.id === localStorage.getItem(FORMAT_KEY)) ??
        SEQUENCE_FORMATS[0];

    const show = (): void => {
        [...tabs.children].forEach((tab, i) => {
            const active = SEQUENCE_FORMATS[i] === format;
            tab.classList.toggle('active', active);
            tab.setAttribute('aria-pressed', String(active));
        });
        hint.className = 'msg';
        hint.textContent = format.hint;
        copy.disabled = true;
        if (!sequence) {
            return;
        }
        if (!sequence.ok) {
            hint.className = 'msg bad';
            hint.textContent = sequence.error ?? 'no sequence';
            plain = '';
            text.replaceChildren();
            return;
        }
        const steps = sequence.steps.filter((s) => !skipped.has(s.clock));
        const left = [...skipped];
        const title = [`${app.chipName}: ${sequence.clock} = ${formatHz(sequence.rate)}`];
        if (sequence.paths.length > 1) {
            title.push(`address map: ${sequence.paths[+map.value]}`);
        }
        if (left.length) {
            title.push(`left out, expected to be set already: ${left.join(', ')}`);
        }
        plain = formatSequence(format, steps, title);
        text.replaceChildren(
            ...tokenize(format, plain, steps).map((t) =>
                t.kind ? html('span', 'tok-' + t.kind, t.text) : t.text,
            ),
        );
        copy.disabled = !steps.length;
    };

    const load = async (): Promise<void> => {
        try {
            sequence = await api<RegisterSequence>('sequence', 'POST', {
                ...request,
                path: +map.value || 0,
            });
        } catch (e) {
            hint.className = 'msg bad';
            hint.textContent = (e as Error).message;
            return;
        }
        if (!map.options.length) {
            map.append(...sequence.paths.map((name, i) => option(i, name)));
            map.hidden = sequence.paths.length < 2;
        }
        const names = [...new Set(sequence.steps.map((s) => s.clock))];
        clocks.replaceChildren(
            ...names.map((name) => {
                const [label, input] = checkbox(name, !skipped.has(name), () => {
                    if (input.checked) {
                        skipped.delete(name);
                    } else {
                        skipped.add(name);
                    }
                    show();
                });
                return label;
            }),
        );
        notes.replaceChildren(...sequence.notes.map((n) => html('li', '', n)));
        show();
    };

    tabs.append(
        ...SEQUENCE_FORMATS.map((f) =>
            button(f.label, () => {
                format = f;
                localStorage.setItem(FORMAT_KEY, f.id);
                show();
            }),
        ),
    );
    map.onchange = load;

    const copy = button('Copy', () => {
        navigator.clipboard
            .writeText(plain)
            .then(() => {
                copy.textContent = 'Copied';
                setTimeout(() => (copy.textContent = 'Copy'), 1500);
            })
            .catch((e: Error) => {
                hint.className = 'msg bad';
                hint.textContent = 'copy failed: ' + e.message;
            });
    });
    const actions = html('div', 'acts');
    actions.append(button('Close', closeModal), copy);
    body.append(bar, clocks, text, hint, notes, actions);
    show();
    load();
}

export function openSequence(node: ClockNode): void {
    openModal(`Register sequence: ${node.hw ?? node.id}`, (body) => fillDialog(body, node), true);
}
