/*
 * The buttons at the top stay in one line: what does not fit is offered by the "..." menu.
 */
import { button, byId } from './dom.js';

const bar = (): HTMLElement => document.querySelector('body > header') as HTMLElement;
const menu = (): HTMLElement => byId('moreMenu');
const more = (): HTMLElement => byId('moreBtn');

/** Parts of the bar that can go to the menu; the lowest `data-fold` goes first. */
function foldable(): HTMLElement[] {
    const order = (e: HTMLElement): number => Number(e.dataset.fold);
    return [...bar().querySelectorAll<HTMLElement>('[data-fold]')].sort(
        (a, b) => order(a) - order(b),
    );
}

function fit(): void {
    const parts = foldable();
    const before = parts.filter((p) => p.classList.contains('folded')).length;
    parts.forEach((p) => p.classList.remove('folded'));
    bar().classList.remove('tight');
    more().hidden = true;
    let count = 0;
    while (count < parts.length && bar().scrollWidth > bar().clientWidth) {
        more().hidden = false;
        parts[count++].classList.add('folded');
    }
    // nothing left to fold: a long project name is cut off
    bar().classList.toggle('tight', bar().scrollWidth > bar().clientWidth);
    if (count !== before) {
        close();
    }
}

function items(): HTMLButtonElement[] {
    return [...menu().querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
}

/** The entries press the buttons they stand for. */
function open(): void {
    const folded = [...bar().querySelectorAll<HTMLElement>('.folded')];
    const buttons = folded.flatMap((p) =>
        p instanceof HTMLButtonElement ? [p] : [...p.querySelectorAll('button')],
    );
    menu().replaceChildren(
        ...buttons.map((original) => {
            const entry = button(original.textContent!.trim(), () => {
                // a dialog gives the focus back to where it was
                close(true);
                original.click();
            });
            entry.role = 'menuitem';
            entry.title = original.title;
            entry.disabled = original.disabled;
            return entry;
        }),
    );
    menu().hidden = false;
    more().ariaExpanded = 'true';
    items()[0]?.focus();
}

function close(focusButton = false): void {
    menu().hidden = true;
    more().ariaExpanded = 'false';
    if (focusButton) {
        more().focus();
    }
}

function onKey(event: KeyboardEvent): void {
    if (menu().hidden) {
        return;
    }
    const all = items();
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'Escape') {
        close(true);
    } else if (event.key === 'ArrowDown') {
        all[(at + 1) % all.length]?.focus();
    } else if (event.key === 'ArrowUp') {
        all[(Math.max(at, 0) + all.length - 1) % all.length]?.focus();
    } else {
        return;
    }
    event.preventDefault();
    // Escape would also deselect the node
    event.stopPropagation();
}

export function initToolbar(): void {
    more().onclick = () => (menu().hidden ? open() : close());
    const holder = more().parentElement!;
    holder.addEventListener('keydown', onKey);
    holder.addEventListener('focusout', (event) => {
        if (event.relatedTarget && !holder.contains(event.relatedTarget as Node)) {
            close();
        }
    });
    addEventListener('pointerdown', (event) => {
        if (!holder.contains(event.target as Node)) {
            close();
        }
    });

    const observer = new ResizeObserver(fit);
    [bar(), byId('chipSel'), byId('projName'), byId('errorBadge')].forEach((e) =>
        observer.observe(e),
    );
}
