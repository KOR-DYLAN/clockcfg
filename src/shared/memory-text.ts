/*
 * Memory contents as text and as files: logs of address and value, dumps of debuggers and boot
 * loaders, Intel HEX, plain binary. No DOM, no chipset knowledge. Words are 32 bit, little endian.
 */
import { hex32 } from './register-format.js';
import type { MemoryMap, Word } from './types';

/** Something in the text that was left out. */
export interface TextProblem {
    line: number;
    msg: string;
}

export interface ParsedText {
    words: Word[];
    problems: TextProblem[];
}

const MAX_WORD = 0xffffffff;

const PREFIXED = /0x[0-9a-f]+/gi;
const LABELLED = /\b(?:value|val|data|wdata|rdata)\b\s*[:=]?\s*\(?\s*(0x[0-9a-f]+|[0-9a-f]+)\b/i;
/** `15000000: 00000001 00000002`, with an access class (`SD:`) and other separators of tools. */
const PLAIN_ROW = /^\s*(?:[a-z]+:)?(?:0x)?([0-9a-f]{6,16})(?:\s*[:|>]+\s*|\s+)(?=[0-9a-f])(.*)$/i;

class LineError extends Error {}

function wordAt(address: number, value: number): Word {
    if (!Number.isSafeInteger(address) || address % 4) {
        throw new LineError('the address is not a multiple of 4');
    }
    if (value > MAX_WORD) {
        throw new LineError('the value has more than 32 bits');
    }
    return [address, value];
}

/** Columns of a dump: words of 8 digits, or bytes. Text behind them ends the row. */
function columns(address: number, row: string): Word[] {
    const cells: string[] = [];
    let rest = row;
    for (;;) {
        const match = /^([0-9a-f]+)(\s+|$)/i.exec(rest);
        const width = cells[0]?.length ?? match?.[1].length;
        if (!match || match[1].length !== width) {
            break;
        }
        cells.push(match[1]);
        rest = rest.slice(match[0].length);
        // the characters of a dump stand apart from the numbers; bytes have a gap in the middle
        const last = width === 2 ? cells.length === 16 : /\s{3,}/.test(match[2]);
        if (last) {
            break;
        }
    }
    if (!cells.length) {
        return [];
    }
    const width = cells[0].length;
    if (width === 8) {
        return cells.map((c, i) => wordAt(address + 4 * i, parseInt(c, 16)));
    }
    if (width === 2 && cells.length % 4 === 0) {
        const words: Word[] = [];
        for (let i = 0; i < cells.length; i += 4) {
            const bytes = cells.slice(i, i + 4).reverse();
            words.push(wordAt(address + i, parseInt(bytes.join(''), 16)));
        }
        return words;
    }
    throw new LineError('expected 32 bit values (8 digits, or with 0x)');
}

function parseLine(line: string): Word[] {
    // comments, and symbols such as <name+0x10>
    const text = line.replace(/(\/\/|#).*$/, '').replace(/<[^>]*>/g, ' ');
    const numbers = [...text.matchAll(PREFIXED)];

    if (numbers.length >= 2) {
        const [address, first] = numbers;
        const values = numbers.slice(1);
        const start = first.index;
        const last = values[values.length - 1];
        const between = text.slice(start, last.index + last[0].length).replace(PREFIXED, '');
        if (!/[^\s,]/.test(between)) {
            return values.map((v, i) => wordAt(Number(address[0]) + 4 * i, Number(v[0])));
        }
        const labelled = LABELLED.exec(text.slice(address.index + address[0].length));
        if (labelled?.[1].toLowerCase().startsWith('0x')) {
            return [wordAt(Number(address[0]), Number(labelled[1]))];
        }
        throw new LineError('several numbers: cannot tell which one is the value');
    }

    const row = PLAIN_ROW.exec(text);
    if (row) {
        return columns(parseInt(row[1], 16), row[2]);
    }
    if (numbers.length === 1) {
        const [address] = numbers;
        const value = LABELLED.exec(text.slice(address.index + address[0].length))?.[1];
        if (value && (value.length === 8 || /[a-f]/i.test(value))) {
            return [wordAt(Number(address[0]), parseInt(value, 16))];
        }
        if (value) {
            // 10 may be ten or sixteen
            throw new LineError(`write the value ${value} with 0x in front`);
        }
    }
    return [];
}

/** Whole words out of single bytes. */
function wordsOf(bytes: Map<number, number>): ParsedText {
    const words: Word[] = [];
    let partial = 0;
    for (const start of new Set([...bytes.keys()].map((a) => a - (a % 4)))) {
        const cell = [3, 2, 1, 0].map((i) => bytes.get(start + i));
        if (cell.includes(undefined)) {
            partial++;
        } else {
            words.push([start, cell.reduce<number>((sum, b) => sum * 256 + b!, 0)]);
        }
    }
    const msg = `${partial} words are not complete and were left out`;
    return { words, problems: partial ? [{ line: 0, msg }] : [] };
}

function parseIntelHex(lines: string[]): ParsedText {
    const bytes = new Map<number, number>();
    const problems: TextProblem[] = [];
    let base = 0;
    for (const [i, raw] of lines.entries()) {
        const line = raw.trim();
        if (!line) {
            continue;
        }
        const pairs = /^:((?:[0-9a-f]{2}){5,})$/i.exec(line)?.[1].match(/../g);
        const record = pairs?.map((p) => parseInt(p, 16)) ?? [];
        const sum = record.reduce((a, b) => a + b, 0);
        if (!record.length || record.length !== record[0] + 5 || sum % 256) {
            problems.push({ line: i + 1, msg: 'not a correct Intel HEX record' });
            continue;
        }
        const [, high, low, type] = record;
        const data = record.slice(4, -1);
        if (type === 0) {
            data.forEach((b, k) => bytes.set(base + high * 256 + low + k, b));
        } else if (type === 1) {
            break;
        } else if (type === 2) {
            base = (data[0] * 256 + data[1]) * 16;
        } else if (type === 4) {
            base = (data[0] * 256 + data[1]) * 65536;
        }
    }
    const { words, problems: partial } = wordsOf(bytes);
    return { words, problems: [...problems, ...partial] };
}

/**
 * Address and value pairs in the order of the text. Lines without any are skipped; lines that
 * look like some but are not clear are reported, not guessed.
 */
export function parseMemoryText(text: string): ParsedText {
    const lines = text.split(/\r\n|\r|\n/);
    if (/^\s*:[0-9a-f]{10}/i.test(text)) {
        return parseIntelHex(lines);
    }
    const words: Word[] = [];
    const problems: TextProblem[] = [];
    lines.forEach((line, i) => {
        try {
            words.push(...parseLine(line));
        } catch (e) {
            if (!(e instanceof LineError)) {
                throw e;
            }
            problems.push({ line: i + 1, msg: e.message });
        }
    });
    return { words, problems };
}

/** The start address in a file name such as `dump_0x40001000.bin`. */
export function addressInName(name: string): number | undefined {
    const match = /0x([0-9a-f]{4,16})(?![0-9a-f])/i.exec(name);
    return match ? parseInt(match[1], 16) : undefined;
}

export const isBinary = (start: Uint8Array): boolean => start.includes(0);

/** Parts of a binary that was read from `base` on which hold clock registers in any address map. */
export function registerRanges(
    map: MemoryMap,
    base: number,
    size: number,
): { from: number; to: number }[] {
    const starts = new Map<number, number>();
    for (const block of map.blocks) {
        for (const start of block.bases) {
            starts.set(start, Math.max(block.size, starts.get(start) ?? 0));
        }
    }
    return [...starts]
        .map(([start, length]) => ({
            from: Math.max(start - base, 0),
            to: Math.min(start + length - base, size - (size % 4)),
        }))
        .filter(({ from, to }) => from < to);
}

export function wordsOfBinary(bytes: Uint8Array, address: number): Word[] {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const words: Word[] = [];
    for (let i = 0; i + 4 <= bytes.length; i += 4) {
        words.push([address + i, view.getUint32(i, true)]);
    }
    return words;
}

/* ---- export --------------------------------------------------------------------------------- */

/** The registers of one block at their addresses. */
export interface BlockImage {
    name: string;
    base: number;
    size: number;
    /** Offset and value of the registers; the rest is 0. */
    registers: Word[];
}

export interface MemoryFormat {
    id: string;
    label: string;
    extension: string;
    hint: string;
    text(blocks: BlockImage[]): string;
}

const sections = (blocks: BlockImage[], rows: (block: BlockImage) => string[]): string =>
    blocks.map((b) => [`# ${b.name} ${hex32(b.base)}`, ...rows(b)].join('\n')).join('\n\n') + '\n';

const digits = (value: number): string => hex32(value).slice(2).toLowerCase();

function dumpRows({ base, registers }: BlockImage): string[] {
    const values = new Map(registers);
    const rows = new Set(registers.map(([offset]) => offset - (offset % 16)));
    return [...rows]
        .sort((a, b) => a - b)
        .map((row) => {
            const cells = [0, 4, 8, 12].map((i) => digits(values.get(row + i) ?? 0));
            return `${digits(base + row)}: ${cells.join(' ')}`;
        });
}

function record(type: number, address: number, data: number[]): string {
    const bytes = [data.length, (address >> 8) & 255, address & 255, type, ...data];
    const sum = bytes.reduce((a, b) => a + b, 0);
    return (
        ':' +
        [...bytes, -sum & 255].map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join('')
    );
}

function intelHex(blocks: BlockImage[]): string {
    const lines: string[] = [];
    let high = -1;
    for (const { base, registers } of blocks) {
        for (let i = 0; i < registers.length;) {
            const start = base + registers[i][0];
            const data: number[] = [];
            // up to 16 bytes without a gap, not across a boundary of 16 bytes
            do {
                const value = registers[i][1];
                data.push(...[0, 8, 16, 24].map((shift) => (value >>> shift) & 255));
                i++;
            } while (
                i < registers.length &&
                base + registers[i][0] === start + data.length &&
                (start + data.length) % 16
            );
            const upper = Math.floor(start / 65536);
            if (upper !== high) {
                high = upper;
                lines.push(record(4, 0, [upper >> 8, upper & 255]));
            }
            lines.push(record(0, start % 65536, data));
        }
    }
    return [...lines, record(1, 0, [])].join('\n') + '\n';
}

export const MEMORY_FORMATS: MemoryFormat[] = [
    {
        id: 'pairs',
        label: 'Address, value',
        extension: 'txt',
        hint: 'One register per line.',
        text: (blocks) =>
            sections(blocks, (b) =>
                b.registers.map(([offset, value]) => `${hex32(b.base + offset)} ${hex32(value)}`),
            ),
    },
    {
        id: 'dump',
        label: 'Hex dump',
        extension: 'txt',
        hint: 'Rows of four words, as a debugger shows memory. Rows without registers are left out.',
        text: (blocks) => sections(blocks, dumpRows),
    },
    {
        id: 'ihex',
        label: 'Intel HEX',
        extension: 'hex',
        hint: 'One file with the addresses in it, for debuggers and objcopy.',
        text: intelHex,
    },
    {
        id: 'bin',
        label: 'Binary',
        extension: 'bin',
        hint: 'The whole block from its start address on, little endian. Unused words are 0.',
        text: (blocks) => sections(blocks, dumpRows),
    },
];

export function binaryOf({ size, registers }: BlockImage): Uint8Array<ArrayBuffer> {
    const bytes = new Uint8Array(size);
    const view = new DataView(bytes.buffer);
    registers.forEach(([offset, value]) => view.setUint32(offset, value, true));
    return bytes;
}
