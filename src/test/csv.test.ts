import test from 'node:test';
import assert from 'node:assert/strict';
import { fileNamePart, toCsv } from '../shared/csv';

test('cells are quoted only where they have to be', () => {
    const rows = [
        ['name', 'a, b', 'say "x"'],
        ['', ' x', 'two\nlines'],
    ];
    assert.equal(toCsv(rows), '\ufeffname,"a, b","say ""x"""\r\n," x","two\nlines"\r\n');
});

test('labels become parts of a file name', () => {
    assert.equal(fileNamePart('board A (as saved)'), 'board_A_as_saved');
    assert.equal(fileNamePart('../a/b:c*?'), 'a_b_c');
    assert.equal(fileNamePart('보드 1'), '보드_1');
    assert.equal(fileNamePart('x'.repeat(200)).length, 60);
});
