import test from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isPageOf } from '../lib/page-url';

const page = path.resolve('some where', '클럭 #1', 'index.html');

test('only the page of the application is accepted', () => {
    const url = pathToFileURL(page).href;
    assert.equal(isPageOf(url, page), true);
    assert.equal(isPageOf(url.replace('index', 'other'), page), false);
    assert.equal(isPageOf(url.replace('index.html', 'sub/index.html'), page), false);
    for (const other of [
        undefined,
        '',
        'about:blank',
        'file:',
        'file:///%zz',
        'https://a/index.html',
    ]) {
        assert.equal(isPageOf(other, page), false, other);
    }
});

test(
    'the case of the drive letter does not matter',
    { skip: process.platform !== 'win32' && 'only Windows has drives' },
    () => {
        const upper = 'C:\\apps\\clockcfg\\index.html';
        const lower = 'c:\\apps\\clockcfg\\index.html';
        assert.equal(isPageOf('file:///C:/apps/clockcfg/index.html', lower), true);
        assert.equal(isPageOf('file:///c:/apps/clockcfg/index.html', upper), true);
        assert.equal(isPageOf('file:///D:/apps/clockcfg/index.html', lower), false);
        assert.equal(isPageOf('file://server/apps/clockcfg/index.html', lower), false);
    },
);
