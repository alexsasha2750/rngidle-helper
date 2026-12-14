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
const NUMBERS = ['753291.314', '197342.3148690', '4.5', '12+314i', '-9.2+4j+5k', '3145', '99.0314'];

test('whole numbers match the whole part only', async () => {
  session(NUMBERS);
  const found = await search('314');
  assert.deepEqual(found.items.map(item => item.number), ['3145']);
  assert.equal(found.done, true);
});

test('exact decimals start the decimal part', async () => {
  session(NUMBERS);
  assert.deepEqual((await search('.314')).items.map(item => item.number), ['753291.314', '197342.3148690']);
});

test('imaginary parts are searched on their own side', async () => {
  session(NUMBERS);
  assert.deepEqual((await search('314i')).items.map(item => item.number), ['12+314i']);
  assert.deepEqual((await search('4j')).items.map(item => item.number), ['-9.2+4j+5k']);
});

test('a bad query, no session, and a grid that is still unfolding are told apart', () => {
  session(NUMBERS);
  assert.equal(rollSearchInPage('start', { query: 'abc' }).error, 'badQuery');
  globalThis.document = { querySelector: () => null };
  assert.equal(rollSearchInPage('start', { query: '314' }).error, 'noRolls');
  session(NUMBERS, 'grid');
  rollSearchInPage('start', { query: '314' });
  assert.equal(rollSearchInPage('go', { index: 0 }).error, 'notPaused');
});

test('jumping scrolls the paused grid to the row of the number', async () => {
  const node = session(NUMBERS);
  await search('.314');
  assert.equal(rollSearchInPage('go', { index: 1 }).ok, true);
  assert.ok(node.scrollTop <= 0);
});
