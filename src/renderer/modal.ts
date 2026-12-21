/*
 * The one dialog box of the page.
 */
import { byId } from './dom.js';

const box = (): HTMLElement => document.querySelector('#modal .mbox') as HTMLElement;

export function openModal(title: string, fill: (body: HTMLElement) => void, wide = false): void {
    byId('mTitle').textContent = title;
    const body = byId('mBody');
    body.replaceChildren();
    fill(body);
    box().classList.toggle('wide', wide);
    byId('modal').hidden = false;
    body.querySelector<HTMLElement>('input, button')?.focus();
}

export function closeModal(): void {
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
            closeModal();
        }
    });
}
