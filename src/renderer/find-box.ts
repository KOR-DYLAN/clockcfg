/*
 * "Find": go to a node of any sheet by its name.
 */
import { findNodes } from '../shared/find-nodes.js';
import type { ClockNode } from '../shared/types';
import { select } from './detail.js';
import { showSheet } from './diagram.js';
import { focusDiagram } from './diagram-keys.js';
import { byId, html } from './dom.js';
import { formatClock } from './format.js';
import { isModalOpen } from './modal.js';
import { app, bypassNote, sheetOf, sheets } from './store.js';

/** Entries of the list; more words narrow it down. */
const SHOWN = 50;

const plain = (name: string): string => name.toLowerCase().replace(/[\s_\-/]+/g, '');

let found: ClockNode[] = [];
let active = 0;

const field = (): HTMLInputElement => byId<HTMLInputElement>('findInput');

function close(): void {
    byId('findList').hidden = true;
    field().ariaExpanded = 'false';
    field().removeAttribute('aria-activedescendant');
}

function goTo(node: ClockNode): void {
    close();
    showSheet(sheetOf(node), node.id);
    select(node.id);
    // go on from there with the arrows
    focusDiagram();
}

function setActive(i: number): void {
    const entries = byId('findList').querySelectorAll<HTMLElement>('[role=option]');
    entries[active]?.setAttribute('aria-selected', 'false');
    active = i;
    const entry = entries[active];
    if (entry) {
        entry.setAttribute('aria-selected', 'true');
        entry.scrollIntoView({ block: 'nearest' });
        field().setAttribute('aria-activedescendant', entry.id);
    }
}

function entryOf(node: ClockNode, i: number, sheetTitle: string): HTMLElement {
    const entry = html('div', 'findentry');
    entry.id = `find-${i}`;
    entry.setAttribute('role', 'option');
    entry.setAttribute('aria-selected', 'false');
    const name = html('span', 'findname', node.id);
    // the label of most nodes is their id, or nearly
    if (node.label && plain(node.label) !== plain(node.id)) {
        name.append(html('small', '', node.label));
    }
    const rate = formatClock(app.result?.freq[node.id] ?? 0) + bypassNote(node);
    entry.append(name, html('span', 'findrate', rate));
    entry.append(html('span', 'findsheet', `${node.type} · ${sheetTitle}`));
    entry.onclick = () => goTo(node);
    return entry;
}

function open(keepActive = false): void {
    const query = field().value.trim();
    if (!app.chip || !query) {
        found = [];
        close();
        return;
    }
    const before = keepActive ? found[active] : undefined;
    const all = findNodes(app.chip.nodes, query);
    found = all.slice(0, SHOWN);
    const titles = new Map(sheets().map((s) => [s.id, s.title]));

    const list = byId('findList');
    list.replaceChildren(
        ...found.map((node, i) => entryOf(node, i, titles.get(sheetOf(node)) ?? '')),
    );
    if (!all.length) {
        list.append(html('p', 'msg', 'No node has this name.'));
    } else if (all.length > SHOWN) {
        list.append(html('p', 'msg', `… ${all.length - SHOWN} more: add another word.`));
    }
    list.hidden = false;
    list.scrollTop = 0;
    field().ariaExpanded = 'true';
    active = 0;
    setActive(Math.max(before ? found.indexOf(before) : 0, 0));
}

function onKey(event: KeyboardEvent): void {
    const closed = byId('findList').hidden;
    if (event.key === 'Escape') {
        if (closed) {
            focusDiagram();
        }
        close();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        if (closed) {
            open(true);
        } else if (found.length) {
            const step = event.key === 'ArrowDown' ? 1 : -1;
            setActive((active + step + found.length) % found.length);
        }
    } else if (event.key === 'Enter' && !event.isComposing) {
        if (closed) {
            open(true);
        }
        if (found[active]) {
            goTo(found[active]);
        }
    }
}

export function initFind(): void {
    const input = field();
    input.oninput = () => open();
    input.onfocus = () => {
        input.select();
        open(true);
    };
    input.onblur = close;
    input.onkeydown = onKey;
    // a click in the list must not take the focus away first
    byId('findList').onpointerdown = (event) => event.preventDefault();
    byId('findList').onmousedown = (event) => event.preventDefault();

    // in the tree, Ctrl + F is its own filter
    addEventListener('keydown', (event) => {
        if (event.ctrlKey && event.key === 'f' && app.view === 'diagram' && !isModalOpen()) {
            event.preventDefault();
            if (document.activeElement === input) {
                input.select();
            } else {
                input.focus();
            }
        }
    });
}
