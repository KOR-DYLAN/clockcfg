/*
 * Node positions as XML. The default arrangement of a chip (chips/<name>/layout.xml) and a
 * layout saved by the user (layouts/<name>.layout.xml) use the same format:
 *
 *   <layout chip="stm32f407" version="1">
 *       <sheet id="pll">
 *           <node id="HSE" x="20" y="170"/>
 *           <node id="VCO" x="690" y="100" port="true"/>
 *       </sheet>
 *   </layout>
 *
 * <sheet> only groups the entries for the reader; a node id is unique in the whole chip.
 */
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import type { Chip, Layout, Position } from '../shared/types';

type Attributes = Record<string, string>;

interface ParsedLayout {
    node?: Attributes[];
    sheet?: { node?: Attributes[] }[];
}

const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '',
    // always arrays, also when there is only one element
    isArray: (name) => name === 'node' || name === 'sheet',
});

function readPosition(attributes: Attributes): Position {
    const { id, x, y, port } = attributes;
    const coordinate = (text: string | undefined): number => {
        const value = text === undefined || text.trim() === '' ? NaN : Number(text);
        if (!Number.isFinite(value)) {
            throw new Error(`node '${id}' needs numeric x and y`);
        }
        return value;
    };

    const position: Position = { x: coordinate(x), y: coordinate(y) };
    if (port !== undefined) {
        if (port !== 'true' && port !== 'false') {
            throw new Error(`node '${id}': port must be "true" or "false"`);
        }
        position.port = port === 'true';
    }
    return position;
}

/** Parse a layout document. Throws an Error that says what is wrong. */
export function parseLayout(xml: string): Layout {
    const validity = XMLValidator.validate(xml);
    if (validity !== true) {
        throw new Error(`line ${validity.err.line}: ${validity.err.msg}`);
    }

    const root = (parser.parse(xml) as { layout?: ParsedLayout | string }).layout;
    if (root === undefined) {
        throw new Error('the root element must be <layout>');
    }
    // an empty <layout/> is parsed as an empty string
    if (typeof root === 'string') {
        return {};
    }

    const nodes = [...(root.node ?? []), ...(root.sheet ?? []).flatMap((s) => s.node ?? [])];
    const layout: Layout = {};
    for (const attributes of nodes) {
        const id = attributes.id;
        if (!id) {
            throw new Error('<node> without an id');
        }
        if (Object.hasOwn(layout, id)) {
            throw new Error(`node '${id}' is listed twice`);
        }
        layout[id] = readPosition(attributes);
    }
    return layout;
}

const escapeAttribute = (text: string): string =>
    text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function nodeElement(id: string, position: Position): string {
    const port = position.port === undefined ? '' : ` port="${position.port}"`;
    return `<node id="${escapeAttribute(id)}" x="${position.x}" y="${position.y}"${port}/>`;
}

/** Write a layout, grouped by the sheets of the chip. */
export function serializeLayout(chip: Chip, chipName: string, layout: Layout): string {
    const lines = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        `<layout chip="${escapeAttribute(chipName)}" version="1">`,
    ];
    const written = new Set<string>();

    for (const sheet of chip.sheets) {
        const ids = chip.nodes
            .filter((n) => n.sheet === sheet.id && Object.hasOwn(layout, n.id))
            .map((n) => n.id);
        if (!ids.length) {
            continue;
        }
        lines.push(`    <sheet id="${escapeAttribute(sheet.id)}">`);
        for (const id of ids) {
            lines.push('        ' + nodeElement(id, layout[id]));
            written.add(id);
        }
        lines.push('    </sheet>');
    }

    // entries for nodes the chip does not (or no longer) have are kept, outside any sheet
    for (const [id, position] of Object.entries(layout)) {
        if (!written.has(id)) {
            lines.push('    ' + nodeElement(id, position));
        }
    }
    lines.push('</layout>', '');
    return lines.join('\n');
}
