/*
 * "Load memory" and "Export memory": settings from a dump of the clock registers, and back.
 */
import type {
    EvalResult,
    Issue,
    MemoryExport,
    MemoryImport,
    MemoryMap,
    State,
    Value,
    Word,
} from '../shared/types';
import { type ClockDifference, compare as compareSides, type Side } from '../shared/compare.js';
import {
    addressInName,
    binaryOf,
    type BlockImage,
    isBinary,
    MEMORY_FORMATS,
    parseMemoryText,
    registerRanges,
    type TextProblem,
    wordsOfBinary,
} from '../shared/memory-text.js';
import { hex32 } from '../shared/register-format.js';
import { api } from './api.js';
import { settingText } from './change-text.js';
import { openCompare } from './compare-dialog.js';
import { applyStateWithHighlight } from './controller.js';
import { clockTable } from './difference-table.js';
import { button, byId, html, option, saveFile, setStatus } from './dom.js';
import { closeModal, keepOpen, openModal } from './modal.js';
import { app, chip } from './store.js';

const FORMAT_KEY = 'clockcfg.memoryFormat';
const AUTOMATIC = -1;
/** Lines of a list in the dialog. */
const LISTED = 200;
/** Blocks that are named; the tooltip has all. */
const BLOCKS = 4;
/** Wait for the end of typing (ms). */
const TYPING_MS = 300;

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

function list(items: string[], className: string): HTMLElement {
    const element = html('ul', className);
    element.append(...items.slice(0, LISTED).map((text) => html('li', '', text)));
    if (items.length > LISTED) {
        element.append(html('li', '', `… ${items.length - LISTED} more`));
    }
    return element;
}

/* ---- load ----------------------------------------------------------------------------------- */

interface Source {
    name: string;
    /** Text files. */
    text?: string;
    /** Binary files, with the address they were read from. */
    file?: File;
    base?: number;
}

/** A binary may be large: only the parts with registers are read. */
async function readBinary(map: MemoryMap, file: File, base: number): Promise<Word[]> {
    const words: Word[] = [];
    for (const { from, to } of registerRanges(map, base, file.size)) {
        const bytes = new Uint8Array(await file.slice(from, to).arrayBuffer());
        words.push(...wordsOfBinary(bytes, base + from));
    }
    return words;
}

/** What a dump does to the clocks. */
interface Effect {
    sides: { a: Side; b: Side };
    clocks: ClockDifference[];
    /** Errors that are not there now. */
    errors: Issue[];
}

async function sideOf(chipName: string, state: State): Promise<Side> {
    const result = await api<EvalResult>('evaluate', 'POST', { chip: chipName, state });
    return { state, result };
}

function effectOf(a: Side, b: Side): Effect {
    const key = (e: Issue): string => `${e.id} ${e.msg}`;
    const known = new Set(a.result.errors.map(key));
    return {
        sides: { a, b },
        clocks: compareSides(chip().nodes, a, b).clocks,
        errors: b.result.errors.filter((e) => !known.has(key(e))),
    };
}

function fillLoad(body: HTMLElement, map: MemoryMap): void {
    const request = { chip: app.chipName, state: structuredClone(app.state) };
    let sources: Source[] = [];
    let result: MemoryImport | undefined;
    /** Missing if the rates could not be calculated: the settings can be loaded all the same. */
    let effect: Effect | undefined;
    /** The settings before are the same for every dump. */
    let before: Promise<Side> | undefined;
    /** The list that was chosen. */
    let view: 'clocks' | 'settings' | undefined;
    /** Results of earlier input are dropped. */
    let run = 0;

    const intro = html(
        'p',
        'msg',
        'Paste a log or a dump, or open files: lines with address and value, dumps of a debugger ' +
            'or boot loader, Intel HEX, binary. Registers that are not in it keep their settings.',
    );
    const paste = html('textarea', 'memtext');
    paste.placeholder = '0x40001000: 0x00000001\naddr=0x40001004, val=0x00000300';
    paste.spellcheck = false;
    paste.ariaLabel = 'Memory contents';

    const picker = html('input');
    picker.type = 'file';
    picker.multiple = true;
    picker.hidden = true;
    const files = html('div', 'memfiles');
    const maps = html('select');
    maps.title = 'Address map: the bus master that read the memory';
    maps.append(option(AUTOMATIC, 'Address map: automatic'));
    maps.append(...map.paths.map((name, i) => option(i, name)));
    maps.hidden = map.paths.length < 2;
    const bar = html('div', 'seqbar');
    const open = button('Open files…', () => picker.click());
    bar.append(open, maps, picker);
    const report = html('div', 'memreport');
    report.setAttribute('role', 'status');

    const apply = button('Apply', () => {
        if (result?.ok) {
            applyStateWithHighlight(
                result.state,
                result.changes.map((c) => c.id.split(':', 1)[0]),
            );
            setStatus(`${plural(result.changes.length, 'setting')} loaded from memory`);
            closeModal();
        }
    });
    apply.disabled = true;
    const compare = button('Compare…', () => {
        if (result?.ok) {
            openCompare(result.state).catch((e: Error) => setStatus(e.message, true));
        }
    });
    compare.title = 'Settings and clocks of this dump beside the current ones';
    compare.disabled = true;

    /** Clocks and settings that change, one list at a time. */
    const showChanges = ({ changes }: MemoryImport): void => {
        const clocks = effect?.clocks ?? [];
        const tabs = html('div', 'btns memtabs');
        const holder = html('div', 'memchanges');
        const text = (id: string, value: Value | null): string =>
            value === null ? '–' : settingText(id, value);
        const show = (next: 'clocks' | 'settings'): void => {
            clocksTab.setAttribute('aria-pressed', String(next === 'clocks'));
            settingsTab.setAttribute('aria-pressed', String(next === 'settings'));
            if (next === 'settings') {
                const lines = changes.map(
                    (c) => `${c.id}: ${text(c.id, c.from)} → ${text(c.id, c.to)}`,
                );
                holder.replaceChildren(list(lines, ''));
            } else if (clocks.length) {
                const rows = clocks.slice(0, LISTED);
                const name = (id: string): HTMLElement => html('span', '', id);
                holder.replaceChildren(clockTable(['Now', 'Dump'], effect!.sides, rows, name));
                if (clocks.length > LISTED) {
                    const more = `… ${clocks.length - LISTED} more: Compare can filter them.`;
                    holder.append(html('p', 'msg', more));
                }
            } else {
                const none = effect
                    ? 'No clock rate changes.'
                    : 'The clock rates could not be calculated.';
                holder.replaceChildren(html('p', 'msg', none));
            }
        };
        const choose = (next: 'clocks' | 'settings') => () => {
            view = next;
            show(next);
        };
        const count = effect ? ` (${clocks.length})` : '';
        const clocksTab = button(`Clocks${count}`, choose('clocks'));
        const settingsTab = button(`Settings (${changes.length})`, choose('settings'));
        tabs.append(clocksTab, settingsTab);
        report.append(tabs, holder);
        show(view ?? (clocks.length ? 'clocks' : 'settings'));
    };

    const showResult = (problems: TextProblem[], name: (p: TextProblem) => string): void => {
        report.replaceChildren();
        const line = (text: string, className = 'msg'): HTMLElement => {
            const element = html('p', className, text);
            report.append(element);
            return element;
        };
        if (result && !result.ok) {
            line(result.error ?? 'cannot be loaded', 'msg bad');
        } else if (result) {
            const total = result.used.reduce((sum, b) => sum + b.words, 0);
            const names = result.used.map((b) => `${b.block} (${b.words})`);
            const more = names.length > BLOCKS ? ` and ${names.length - BLOCKS} more blocks` : '';
            const blocks = names.slice(0, BLOCKS).join(', ') + more;
            const where = map.paths.length > 1 ? `, address map ${map.paths[result.path]}` : '';
            line(`${plural(total, 'register word')} in ${blocks}${where}.`).title =
                names.join('\n');
            if (result.ignored) {
                line(`${plural(result.ignored, 'word')} at other addresses not used.`);
            }
            if (result.changes.length) {
                line('What will change:');
                showChanges(result);
            } else {
                line('The current settings are the same already.');
            }
            const errors = effect?.errors ?? [];
            if (errors.length) {
                line(`${plural(errors.length, 'new error')} with these settings:`, 'msg bad');
                report.append(
                    list(
                        errors.map((e) => (e.id ? `${e.id}: ${e.msg}` : e.msg)),
                        'seqnotes',
                    ),
                );
            }
            result.notes.forEach((note) => line(note, 'msg bad'));
        }
        if (problems.length) {
            line(`${plural(problems.length, 'line')} left out:`, 'msg bad');
            report.append(list(problems.map(name), 'seqnotes'));
        }
        apply.disabled = !result?.ok || !result.changes.length;
        compare.disabled = !result?.ok;
    };

    const update = async (): Promise<void> => {
        const current = ++run;
        result = undefined;
        apply.disabled = compare.disabled = true;
        const words: Word[] = [];
        const problems: (TextProblem & { source: string })[] = [];
        const missing: string[] = [];
        const addText = (source: string, text: string): void => {
            const parsed = parseMemoryText(text);
            parsed.words.forEach((w) => words.push(w));
            parsed.problems.forEach((p) => problems.push({ ...p, source }));
        };
        const name = (p: TextProblem): string => {
            const { source } = p as TextProblem & { source: string };
            return (
                [source, p.line ? `line ${p.line}` : ''].filter(Boolean).join(', ') + `: ${p.msg}`
            );
        };
        try {
            for (const { name, text, file, base } of sources) {
                if (text !== undefined) {
                    addText(name, text);
                } else if (base === undefined) {
                    missing.push(name);
                } else {
                    (await readBinary(map, file!, base)).forEach((w) => words.push(w));
                }
            }
            addText('', paste.value);
            let next: MemoryImport | undefined;
            if (words.length) {
                next = await api<MemoryImport>('memory-import', 'POST', {
                    ...request,
                    words,
                    ...(+maps.value !== AUTOMATIC && { path: +maps.value }),
                });
            }
            let rates: Effect | undefined;
            if (next?.ok && next.changes.length && current === run) {
                before ??= sideOf(request.chip, request.state);
                rates = await Promise.all([before, sideOf(request.chip, next.state)]).then(
                    ([a, b]) => effectOf(a, b),
                    () => {
                        // the next input tries again
                        before = undefined;
                        return undefined;
                    },
                );
            }
            if (current !== run) {
                return;
            }
            result = next;
            effect = rates;
            showResult(problems, name);
            if (missing.length) {
                const text = `Enter the start address of ${missing.join(', ')}.`;
                report.prepend(html('p', 'msg bad', text));
            } else if (!words.length && (paste.value.trim() || sources.length)) {
                report.prepend(html('p', 'msg bad', 'No clock registers found in it.'));
            }
        } catch (e) {
            if (current === run) {
                report.replaceChildren(html('p', 'msg bad', (e as Error).message));
            }
        }
    };

    const showFiles = (): void => {
        files.replaceChildren(
            ...sources.map((source) => {
                const row = html('div', 'memfile');
                row.append(html('span', 'memname', source.name));
                if (source.file) {
                    row.append(...addressInput(source));
                }
                const remove = button('×', () => {
                    sources = sources.filter((s) => s !== source);
                    showFiles();
                    void update();
                });
                remove.title = remove.ariaLabel = `Remove ${source.name}`;
                row.append(remove);
                return row;
            }),
        );
    };

    /** Start address of a binary: typed in, or the start of a block. */
    const addressInput = (source: Source): HTMLElement[] => {
        const input = html('input');
        input.type = 'text';
        input.placeholder = 'start address';
        input.ariaLabel = `Start address of ${source.name}`;
        input.value = source.base === undefined ? '' : hex32(source.base);
        const blocks = html('select');
        blocks.ariaLabel = `Block of ${source.name}`;
        blocks.append(option('', 'or start of…'), ...map.blocks.map((b, i) => option(i, b.name)));
        input.onchange = () => {
            const digits = /^\s*(?:0x)?([0-9a-f]+)\s*$/i.exec(input.value)?.[1];
            const base = digits ? parseInt(digits, 16) : NaN;
            const valid = Number.isSafeInteger(base) && base % 4 === 0;
            source.base = valid ? base : undefined;
            input.classList.toggle('invalid', !valid);
            blocks.value = '';
            void update();
        };
        blocks.onchange = () => {
            if (blocks.value !== '') {
                source.base = map.blocks[+blocks.value].bases[Math.max(+maps.value, 0)];
                input.value = hex32(source.base);
                input.classList.remove('invalid');
                void update();
            }
        };
        return [input, blocks];
    };

    const addFiles = async (added: FileList | null): Promise<void> => {
        for (const file of added ?? []) {
            const start = new Uint8Array(await file.slice(0, 4096).arrayBuffer());
            sources.push(
                isBinary(start)
                    ? { name: file.name, file, base: addressInName(file.name) }
                    : { name: file.name, text: await file.text() },
            );
        }
        picker.value = '';
        showFiles();
        void update();
    };

    let timer = 0;
    paste.oninput = () => {
        clearTimeout(timer);
        timer = window.setTimeout(() => void update(), TYPING_MS);
    };
    picker.onchange = () => void addFiles(picker.files);
    maps.onchange = () => void update();
    body.ondragover = (event) => event.preventDefault();
    body.ondrop = (event) => {
        event.preventDefault();
        void addFiles(event.dataTransfer?.files ?? null);
    };

    const actions = html('div', 'acts');
    const reminder = html('span', 'memkeep', 'Not loaded yet: Apply, or Cancel to discard.');
    reminder.setAttribute('role', 'alert');
    keepOpen(() => {
        const filled = paste.value.trim() !== '' || sources.length > 0;
        if (filled) {
            actions.prepend(reminder);
            reminder.scrollIntoView({ block: 'nearest' });
        }
        return filled;
    });
    actions.append(button('Cancel', closeModal), compare, apply);
    body.append(intro, paste, bar, files, report, actions);
}

/* ---- export --------------------------------------------------------------------------------- */

function fillExport(body: HTMLElement, { map, registers, notes }: MemoryExport): void {
    let format =
        MEMORY_FORMATS.find((f) => f.id === localStorage.getItem(FORMAT_KEY)) ?? MEMORY_FORMATS[0];

    const tabs = html('div', 'btns');
    const maps = html('select');
    maps.title = 'Address map: the bus master that uses the addresses';
    maps.append(...map.paths.map((name, i) => option(i, name)));
    maps.hidden = map.paths.length < 2;
    const blocks = html('select');
    blocks.title = 'Registers to export';
    const bar = html('div', 'seqbar');
    bar.append(tabs, blocks, maps);
    const text = html('pre', 'seqtext');
    text.tabIndex = 0;
    const hint = html('p', 'msg');

    const listBlocks = (): void => {
        const selected = blocks.value;
        blocks.replaceChildren(
            option('', 'All blocks'),
            ...map.blocks.map((b, i) => option(i, `${b.name} (${hex32(b.bases[+maps.value])})`)),
        );
        blocks.value = selected;
    };
    const images = (): BlockImage[] =>
        map.blocks
            .map(({ name, size, bases }, i) => ({
                name,
                size,
                base: bases[+maps.value],
                registers: registers[i],
            }))
            .filter((_, i) => blocks.value === '' || +blocks.value === i);

    const show = (): void => {
        [...tabs.children].forEach((tab, i) => {
            const active = MEMORY_FORMATS[i] === format;
            tab.classList.toggle('active', active);
            tab.setAttribute('aria-pressed', String(active));
        });
        const binary = format.id === 'bin';
        const unclear = binary && blocks.value === '';
        text.textContent = unclear ? '' : format.text(images());
        hint.textContent = unclear
            ? 'Choose one block: a binary file does not tell its addresses.'
            : format.hint;
        saveButton.disabled = unclear;
        copy.hidden = binary;
    };

    const copy = button('Copy', () => {
        navigator.clipboard
            .writeText(text.textContent ?? '')
            .then(() => {
                copy.textContent = 'Copied';
                setTimeout(() => (copy.textContent = 'Copy'), 1500);
            })
            .catch((e: Error) => {
                hint.textContent = 'copy failed: ' + e.message;
            });
    });
    const saveButton = button('Save file', () => {
        const [first] = images();
        const part = blocks.value === '' ? 'all' : `${first.name}_${hex32(first.base)}`;
        saveFile(
            `${app.chipName}_${part}.${format.extension}`,
            format.id === 'bin' ? binaryOf(first) : format.text(images()),
        );
    });

    tabs.append(
        ...MEMORY_FORMATS.map((f) =>
            button(f.label, () => {
                format = f;
                localStorage.setItem(FORMAT_KEY, f.id);
                show();
            }),
        ),
    );
    blocks.onchange = show;
    maps.onchange = () => {
        listBlocks();
        show();
    };

    const warning = html(
        'p',
        'msg',
        'Bits that are no clock settings are 0. Do not write this to a running board: clocks must ' +
            'be set in order, see “Register sequence” of a node.',
    );
    const actions = html('div', 'acts');
    actions.append(button('Close', closeModal), copy, saveButton);
    body.append(bar, text, hint, warning, list(notes, 'seqnotes'), actions);
    listBlocks();
    show();
}

/* ---- buttons -------------------------------------------------------------------------------- */

function whenReady(open: () => Promise<void>): () => void {
    return () => {
        if (chip().engine.kind !== 'driver') {
            setStatus('memory images need the chipset simulator', true);
            return;
        }
        open().catch((e: Error) => setStatus(e.message, true));
    };
}

export function initMemory(): void {
    byId('loadMemBtn').onclick = whenReady(async () => {
        const map = await api<MemoryMap>('memory-map/' + app.chipName);
        openModal('Load memory', (body) => fillLoad(body, map), true);
    });
    byId('exportMemBtn').onclick = whenReady(async () => {
        const image = await api<MemoryExport>('memory-export', 'POST', {
            chip: app.chipName,
            state: app.state,
        });
        openModal('Export memory', (body) => fillExport(body, image), true);
    });
}
