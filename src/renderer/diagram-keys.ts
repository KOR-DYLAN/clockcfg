/*
 * The diagram by keyboard: arrows go from node to node, Enter changes one, Escape comes back.
 */
import { type Direction, nearestBox } from '../shared/nearest.js';
import { commitValue } from './controller.js';
import { select } from './detail.js';
import { nodeBoxes, nodeElement } from './diagram.js';
import { byId, isTyping } from './dom.js';
import { app, nodeById } from './store.js';
import { isBrief, scrollToPoint } from './zoom.js';

const ARROWS: Record<string, Direction> = {
    ArrowLeft: 'left',
    ArrowRight: 'right',
    ArrowUp: 'up',
    ArrowDown: 'down',
};

/** Give the keys to the diagram. */
export function focusDiagram(): void {
    byId('canvasWrap').focus({ preventScroll: true });
}

/** Whether a node is completely in the visible part of the sheet. */
function isInView(id: string): boolean {
    const wrap = byId('canvasWrap');
    const view = wrap.getBoundingClientRect();
    const node = nodeElement(id)!.getBoundingClientRect();
    return (
        node.left >= view.left &&
        node.top >= view.top &&
        node.right <= view.left + wrap.clientWidth &&
        node.bottom <= view.top + wrap.clientHeight
    );
}

function move(direction: Direction): void {
    const boxes = nodeBoxes();
    const from = boxes.find((b) => b.id === app.selected);
    // nothing selected here yet: start with the first node that is in view
    const to = from
        ? nearestBox(boxes, from, direction)
        : (boxes.find((b) => isInView(b.id)) ?? boxes[0]);
    if (!to) {
        return;
    }
    select(to.id);
    if (!isInView(to.id)) {
        scrollToPoint(to.x, to.y);
    }
}

/** Switch a gate, or go to the field of the node: in the diagram, else in the panel. */
function edit(): void {
    const node = app.selected ? nodeById(app.selected) : undefined;
    const element = node && nodeElement(node.id);
    if (!node || !element || app.editing) {
        return;
    }
    if (node.type === 'gate') {
        commitValue(node.id, !app.state[node.id]);
        return;
    }
    const fields = 'input:not(:disabled), select:not(:disabled)';
    const field =
        (isBrief() ? null : element.querySelector<HTMLElement>(fields)) ??
        byId('detail').querySelector<HTMLElement>(`.kv :is(${fields})`);
    field?.focus({ preventScroll: true });
    if (field instanceof HTMLInputElement) {
        field.select();
    }
}

export function initDiagramKeys(): void {
    const wrap = byId('canvasWrap');
    wrap.addEventListener('keydown', (event) => {
        const modified = event.ctrlKey || event.altKey || event.metaKey || event.shiftKey;
        if (event.target !== wrap || modified) {
            return;
        }
        if (event.key in ARROWS) {
            event.preventDefault();
            move(ARROWS[event.key]);
        } else if (event.key === 'Enter') {
            event.preventDefault();
            edit();
        }
    });

    // from a field back to the diagram; the node stays selected
    const leave = (event: KeyboardEvent): void => {
        if (event.key === 'Escape' && isTyping(event.target) && app.view === 'diagram') {
            focusDiagram();
        }
    };
    wrap.addEventListener('keydown', leave);
    byId('detail').addEventListener('keydown', leave);
}
