import test from 'node:test';
import assert from 'node:assert/strict';
import { parseLayout } from '../lib/layout-xml';

test('reads nodes with and without sheets, comments ignored', () => {
    const xml = `<?xml version="1.0"?>
        <!-- comment -->
        <layout chip="x">
            <sheet id="a"><node id="A" x="1" y="2"/></sheet>
            <node id="B &amp; C" x="3.5" y="4" port="false"/>
        </layout>`;
    assert.deepEqual(parseLayout(xml), {
        A: { x: 1, y: 2 },
        'B & C': { x: 3.5, y: 4, port: false },
    });
    assert.deepEqual(parseLayout('<layout/>'), {});
});

test('says what is wrong', () => {
    const cases: [string, RegExp][] = [
        ['<layout><node id="A" x="1"/></layout>', /numeric x and y/],
        ['<layout><node id="A" x="" y="1"/></layout>', /numeric x and y/],
        ['<layout><node x="1" y="1"/></layout>', /without an id/],
        ['<layout><node id="A" x="1" y="1" port="yes"/></layout>', /port must be/],
        ['<layout><node id="A" x="1" y="1"/><node id="A" x="1" y="1"/></layout>', /twice/],
        ['<other/>', /root element/],
        ['<layout>', /line 1/],
    ];
    for (const [xml, message] of cases) {
        assert.throws(() => parseLayout(xml), message, xml);
    }
});
