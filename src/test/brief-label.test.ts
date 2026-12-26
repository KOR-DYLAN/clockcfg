import test from 'node:test';
import assert from 'node:assert/strict';
import { fittingSize, twoLines } from '../shared/brief-label';

test('a long name is divided between its words', () => {
    assert.deepEqual(twoLines('uart0'), ['uart0']);
    assert.deepEqual(twoLines('System Clock Mux'), ['System', 'Clock Mux']);
    assert.deepEqual(twoLines('bus_clock_of_uart0'), ['bus_clock_', 'of_uart0']);
    assert.deepEqual(twoLines('bus_externalin_clk'), ['bus_', 'externalin_clk']);
    // no word ends near the middle
    assert.deepEqual(twoLines('a_verylongsinglename'), ['a_verylong', 'singlename']);
    assert.deepEqual(twoLines('verylongsinglename'), ['verylongs', 'inglename']);
});

test('the font is as large as the width allows', () => {
    assert.equal(fittingSize('uart0', 160, 22), 22);
    const size = fittingSize('24 MHz (bypass)', 160, 22);
    assert.ok(size < 22 && size > 16, String(size));
    assert.ok(fittingSize('mmmmmmmm', 160, 22) < fittingSize('iiiiiiii', 160, 22));
    assert.equal(fittingSize('', 160, 22), 22);
});
