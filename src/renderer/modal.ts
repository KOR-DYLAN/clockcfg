/*
 * The one dialog box of the page.
 */
import { byId } from './dom.js';

const box = (): HTMLElement => document.querySelector('#modal .mbox') as HTMLElement;

/** Refuses to close the box by a slip, and says so; see `keepOpen`. */
let guard: (() => boolean) | undefined;

/**
 * For a dialog with input that would be lost: `refuse` is asked when the box is about to close by
 * Escape or a click beside it. A button of the dialog still closes it.
 */
export function keepOpen(refuse: () => boolean): void {
    guard = refuse;
}

/** Escape, or a click beside the box. */
export function dismissModal(): void {
    if (!guard?.()) {
        closeModal();
    }
}

export function openModal(title: string, fill: (body: HTMLElement) => void, wide = false): void {
    byId('mTitle').textContent = title;
    const body = byId('mBody');
    body.replaceChildren();
    guard = undefined;
    fill(body);
    box().classList.toggle('wide', wide);
    byId('modal').hidden = false;
    body.querySelector<HTMLElement>('input, button')?.focus();
}

export function closeModal(): void {
    guard = undefined;
    byId('modal').hidden = true;
    byId('mBody').replaceChildren();
    box().classList.remove('wide');
}

export function isModalOpen(): boolean {
    return !byId('modal').hidden;
}

export function initModal(): void {
    // a click beside the box closes it
    byId('modal').addEventListener('pointerdown', (event) => {
        if (event.target === byId('modal')) {
            dismissModal();
        }
    });
}
