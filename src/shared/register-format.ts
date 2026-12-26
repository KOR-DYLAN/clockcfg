/*
 * A register sequence as text for different tools. No DOM, no chipset knowledge.
 */
import type { RegisterStep } from './types';

export interface SequenceFormat {
    id: string;
    label: string;
    /** What to know before pasting the text. */
    hint: string;
    comment: string;
    /** Commands and keywords, for colouring. */
    words: string[];
    /** Lines before the first write. */
    head?: string[];
    write(address: string, value: string): string;
    /** Change only the bits outside `keep`. */
    modify(address: string, keep: string, value: string): string;
    wait(us: number): string | undefined;
}

export const hex32 = (value: number): string =>
    '0x' + (value >>> 0).toString(16).toUpperCase().padStart(8, '0');

/** The command line tools count in ms; a wait of a few us passes between two commands anyway. */
const SHORT_US = 10;
const milliseconds = (us: number): number | undefined =>
    us < SHORT_US ? undefined : Math.ceil(us / 1000);

const inMs =
    (text: (ms: number) => string) =>
    (us: number): string | undefined => {
        const ms = milliseconds(us);
        return ms === undefined ? undefined : text(ms);
    };

export const SEQUENCE_FORMATS: SequenceFormat[] = [
    {
        id: 'text',
        label: 'Plain text',
        hint: 'For documents and reviews.',
        words: ['wait'],
        comment: '#',
        write: (a, v) => `[${a}] = ${v}`,
        modify: (a, keep, v) => `[${a}] = ([${a}] & ${keep}) | ${v}`,
        wait: (us) => `wait ${us} us`,
    },
    {
        id: 'c',
        label: 'C',
        hint: 'Physical addresses: map them first if the MMU is on. udelay() comes from your platform.',
        words: ['#define', 'volatile', 'uint32_t', 'uintptr_t', 'REG32', 'udelay'],
        comment: '//',
        head: ['#define REG32(addr) (*(volatile uint32_t *)(uintptr_t)(addr))', ''],
        write: (a, v) => `REG32(${a}) = ${v}U;`,
        modify: (a, keep, v) => `REG32(${a}) = (REG32(${a}) & ${keep}U) | ${v}U;`,
        wait: (us) => `udelay(${us});`,
    },
    {
        id: 'uboot',
        label: 'U-Boot',
        hint: 'Shared registers need the setexpr command (CONFIG_CMD_SETEXPR).',
        words: ['mw.l', 'setexpr.l', 'sleep'],
        comment: '#',
        write: (a, v) => `mw.l ${a} ${v} 1`,
        modify: (a, keep, v) =>
            [
                `setexpr.l regval *${a} \\& ${keep}`,
                `setexpr.l regval \${regval} \\| ${v}`,
                `mw.l ${a} \${regval} 1`,
            ].join('\n'),
        wait: inMs((ms) => `sleep ${ms / 1000}`),
    },
    {
        id: 't32',
        label: 'TRACE32',
        hint: 'PRACTICE script (.cmm). "A:" is the physical access class; change it if your core needs another one.',
        words: ['Data.Set', 'Data.Long', '%Long', 'WAIT'],
        comment: ';',
        write: (a, v) => `Data.Set A:${a} %Long ${v}`,
        modify: (a, keep, v) => `Data.Set A:${a} %Long (Data.Long(A:${a})&${keep})|${v}`,
        wait: inMs((ms) => `WAIT ${ms}.ms`),
    },
    {
        id: 'devmem',
        label: 'devmem',
        hint: 'Shell script for Linux on the target. Needs root and access to /dev/mem.',
        words: ['devmem', 'sleep', 'set'],
        comment: '#',
        head: ['#!/bin/sh', 'set -e', ''],
        write: (a, v) => `devmem ${a} 32 ${v}`,
        modify: (a, keep, v) => `devmem ${a} 32 $(( ($(devmem ${a} 32) & ${keep}) | ${v} ))`,
        // not every busybox knows fractions
        wait: inMs((ms) => `sleep ${ms / 1000} 2>/dev/null || sleep ${Math.ceil(ms / 1000)}`),
    },
    {
        id: 'openocd',
        label: 'OpenOCD',
        hint: 'Tcl. Add "phys" after mww and at the end of read_memory if the MMU is on.',
        words: ['mww', 'read_memory', 'expr', 'sleep'],
        comment: '#',
        write: (a, v) => `mww ${a} ${v}`,
        modify: (a, keep, v) => `mww ${a} [expr {([read_memory ${a} 32 1] & ${keep}) | ${v}}]`,
        wait: inMs((ms) => `sleep ${ms}`),
    },
];

/** The steps as text; `title` becomes the first comment lines. */
export function formatSequence(
    format: SequenceFormat,
    steps: RegisterStep[],
    title: string[],
): string {
    const remark = (text: string): string => `${format.comment} ${text}`;
    // an interpreter line has to stay the first one
    const head = format.head ?? [];
    const first = head.filter((l) => l.startsWith('#!'));
    const lines = [...first, ...title.map(remark), ...head.slice(first.length)];

    steps.forEach((step, i) => {
        if (step.clock !== steps[i - 1]?.clock) {
            lines.push('', remark(`--- ${step.clock}${step.change ? `: ${step.change}` : ''} ---`));
        }
        const name = step.register === step.clock ? '' : step.register + ' ';
        lines.push(
            remark(`${name}(${step.block} + 0x${step.offset.toString(16)}): ${step.detail}`),
        );

        const address = hex32(step.address);
        if (step.mask === undefined) {
            lines.push(format.write(address, hex32(step.value)));
        } else {
            const value = step.value & step.mask;
            lines.push(format.modify(address, hex32(~step.mask), hex32(value)));
        }
        const wait = step.wait && i < steps.length - 1 ? format.wait(step.wait) : undefined;
        if (wait) {
            lines.push(wait);
        }
    });
    return lines.join('\n').replace(/\n{3,}/g, '\n\n') + '\n';
}

export type TokenKind = 'comment' | 'section' | 'command' | 'address' | 'number' | 'variable';

export interface Token {
    text: string;
    /** Undefined for plain text. */
    kind?: TokenKind;
}

const TOKEN = /\d[\w.]*|\$\{\w+\}|[%#]?[A-Za-z_][\w.]*/g;

/**
 * Split a formatted sequence for colouring; the texts of all tokens together are `text` again.
 * `steps` tells register addresses from other numbers.
 */
export function tokenize(format: SequenceFormat, text: string, steps: RegisterStep[]): Token[] {
    const addresses = new Set(steps.map((s) => hex32(s.address)));
    const kindOf = (word: string): TokenKind | undefined => {
        if (/^\d/.test(word)) {
            return addresses.has(word) ? 'address' : 'number';
        }
        if (format.words.includes(word)) {
            return 'command';
        }
        return word === 'regval' || word.startsWith('$') ? 'variable' : undefined;
    };

    const tokens: Token[] = [];
    for (const line of text.split(/(?<=\n)/)) {
        if (line.startsWith(format.comment)) {
            const section = line.startsWith(format.comment + ' --- ');
            tokens.push({ text: line, kind: section ? 'section' : 'comment' });
            continue;
        }
        let end = 0;
        for (const match of line.matchAll(TOKEN)) {
            const kind = kindOf(match[0]);
            if (kind) {
                if (match.index > end) {
                    tokens.push({ text: line.slice(end, match.index) });
                }
                tokens.push({ text: match[0], kind });
                end = match.index + match[0].length;
            }
        }
        if (end < line.length) {
            tokens.push({ text: line.slice(end) });
        }
    }
    return tokens;
}
