import test from 'node:test';
import assert from 'node:assert/strict';
import { rollSearchInPage } from '../game-page.js';

function session(numbers, phase = 'paused') {
  const node = { clientWidth: 600, clientHeight: 300, scrollHeight: 9000, scrollTop: 1, querySelector: () => null };
  node.__reactFiber$x = { memoizedProps: { bulk: { phase, grid: numbers.map(number => ({ number })) } }, return: null };
  globalThis.window = {};
  globalThis.document = { querySelector: selector => (selector === '.batch-grid-scroll' ? node : null) };
  return node;
}
const search = async query => {
  assert.equal(rollSearchInPage('start', { query }).ok, true);
  await new Promise(resolve => setTimeout(resolve, 5));
  return rollSearchInPage('status', {});
};
const OCTONION = '12+314e_1+5e_2-6e_3+7e_4+8e_5+9e_6+10e_7';
const SEDENION = '77+100001e_1+200002e_2+300003e_3+400004e_4+500005e_5+600006e_6+700007e_7+800008e_8+4e_12-7e_15';
const SUBSCRIPT = '44+4e₁+9e₂';
const NUMBERS = ['753291.314', '197342.3148690', '4.5', '12+314i', '-9.2+4j+5k', '3145', '99.0314', OCTONION, SEDENION, SUBSCRIPT];

test('whole numbers match the whole part only, including on octonions and higher', async () => {
  session(NUMBERS);
  const found = await search('314');
  assert.deepEqual(found.items.map(item => item.number), ['3145']);
  assert.equal(found.done, true);
});

test('exact decimals start the decimal part', async () => {
  session(NUMBERS);
  assert.deepEqual((await search('.314')).items.map(item => item.number), ['753291.314', '197342.3148690']);
});

test('imaginary parts are searched on their own side, including e_1, e_2 and higher', async () => {
  session(NUMBERS);
  assert.deepEqual((await search('314i')).items.map(item => item.number), ['12+314i']);
  assert.deepEqual((await search('4j')).items.map(item => item.number), ['-9.2+4j+5k']);
  assert.deepEqual((await search('314e_1')).items.map(item => item.number), [OCTONION]);
  assert.deepEqual((await search('-7e_15')).items.map(item => item.number), [SEDENION], 'long sedenions are not truncated at 80 chars');
  assert.deepEqual((await search('4e_1')).items.map(item => item.number), [OCTONION, SUBSCRIPT], '4e_1 matches 314e_1 and Unicode 4e₁, but does not match 4e_12');
  assert.deepEqual((await search('4e_12')).items.map(item => item.number), [SEDENION]);
  assert.deepEqual((await search('12+314e_1')).items.map(item => item.number), [OCTONION], 'combined real + e_k queries match across the whole number');
});

test('a bad query, no session, and a grid that is still unfolding are told apart', () => {
  session(NUMBERS);
  assert.equal(rollSearchInPage('start', { query: 'abc' }).error, 'badQuery');
  assert.equal(rollSearchInPage('start', { query: '4e' }).error, 'badQuery');
  globalThis.document = { querySelector: () => null };
  assert.equal(rollSearchInPage('start', { query: '314' }).error, 'noRolls');
  session(NUMBERS, 'grid');
  rollSearchInPage('start', { query: '314' });
  assert.equal(rollSearchInPage('go', { index: 0 }).error, 'notPaused');
});

test('jumping scrolls the paused grid even after window search state is gone', async () => {
  const node = session(NUMBERS);
  await search('.314');
  globalThis.window = {};
  assert.equal(rollSearchInPage('go', { index: 1 }).ok, true);
  assert.ok(node.scrollTop <= 0);
});
