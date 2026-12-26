/*
 * Dragging a row of the tree onto another one. Made with pointer events: the drag and drop of the
 * browser goes through the window system, which is slow or missing on forwarded displays.
 */
export interface RowDrag {
    /** Whether the row under the pointer can be picked up here. */
    canDrag(row: HTMLElement, target: Element): boolean;
    /** Text at the pointer while dragging. */
    label(row: HTMLElement): string;
    canDrop(row: HTMLElement, onto: HTMLElement): boolean;
    drop(row: HTMLElement, onto: HTMLElement): void;
}

/** Movement that makes a click a drag (px). */
const THRESHOLD = 5;
/** Near the edge of the list it scrolls by up to this per frame (px). */
const SCROLL_ZONE = 32;
const SCROLL_STEP = 12;

export function initRowDrag(list: HTMLElement, drag: RowDrag): void {
    const rowAt = (target: Element | null): HTMLElement | null =>
        target?.closest<HTMLElement>('tbody tr') ?? null;

    list.addEventListener('pointerdown', (down) => {
        const row = down.target instanceof Element ? rowAt(down.target) : null;
        if (!row || down.button !== 0 || !drag.canDrag(row, down.target as Element)) {
            return;
        }
        let ghost: HTMLElement | null = null;
        let onto: HTMLElement | null = null;
        let at = { x: down.clientX, y: down.clientY };
        let frame = 0;

        const aim = (): void => {
            const next = rowAt(document.elementFromPoint(at.x, at.y));
            const target = next && list.contains(next) && drag.canDrop(row, next) ? next : null;
            if (target !== onto) {
                onto?.classList.remove('drop');
                target?.classList.add('drop');
                onto = target;
            }
            ghost!.classList.toggle('no', !onto);
            ghost!.style.transform = `translate(${at.x + 14}px, ${at.y + 10}px)`;
        };
        const scroll = (): void => {
            const box = list.getBoundingClientRect();
            const past =
                Math.min(0, at.y - box.top - SCROLL_ZONE * 2) ||
                Math.max(0, at.y - box.bottom + SCROLL_ZONE);
            if (past) {
                list.scrollTop += Math.sign(past) * Math.min(SCROLL_STEP, Math.abs(past) / 2);
                aim();
            }
            frame = requestAnimationFrame(scroll);
        };
        const start = (): void => {
            ghost = document.createElement('div');
            ghost.className = 'drag-ghost';
            ghost.textContent = drag.label(row);
            document.body.append(ghost);
            row.classList.add('dragged');
            list.classList.add('dragging');
            for (const other of list.querySelectorAll<HTMLElement>('tbody tr')) {
                other.classList.toggle('can-drop', drag.canDrop(row, other));
            }
            frame = requestAnimationFrame(scroll);
        };

        const events = new AbortController();
        const { signal } = events;
        const finish = (commit: boolean): void => {
            events.abort();
            cancelAnimationFrame(frame);
            if (!ghost) {
                return;
            }
            ghost.remove();
            row.classList.remove('dragged');
            list.classList.remove('dragging');
            for (const other of list.querySelectorAll('.can-drop, .drop')) {
                other.classList.remove('can-drop', 'drop');
            }
            // the click at the end of a drag is not a click on a row
            const swallow = (event: Event): void => event.stopPropagation();
            addEventListener('click', swallow, { capture: true });
            setTimeout(() => removeEventListener('click', swallow, { capture: true }), 0);
            if (commit && onto) {
                drag.drop(row, onto);
            }
        };

        addEventListener(
            'pointermove',
            (move) => {
                at = { x: move.clientX, y: move.clientY };
                if (!ghost && Math.hypot(at.x - down.clientX, at.y - down.clientY) > THRESHOLD) {
                    start();
                }
                if (ghost) {
                    move.preventDefault();
                    aim();
                }
            },
            { signal },
        );
        addEventListener('pointerup', () => finish(true), { signal });
        addEventListener('pointercancel', () => finish(false), { signal });
        addEventListener('blur', () => finish(false), { signal });
        addEventListener(
            'keydown',
            (event) => {
                if (event.key === 'Escape' && ghost) {
                    event.stopPropagation();
                    finish(false);
                }
            },
            { signal, capture: true },
        );
    });
}
