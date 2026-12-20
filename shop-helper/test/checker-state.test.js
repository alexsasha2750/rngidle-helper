import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeJarState, normalizeNumberState, normalizeRollsState } from '../checker-state.js';

test('Number checker state keeps the typed value and full result, including long octonions', () => {
  const oct = '1+2e_1+3e_2+4e_3+5e_4+6e_5+7e_6+8e_7';
  const saved = normalizeNumberState({
    input: oct,
    result: {
      number: oct,
      totalScore: 42000,
      rarity: { tier: 'rare', label: 'Rare' },
      badges: [{ id: 'A', label: 'Alpha', emoji: '🅰️', score: 42000, isScoring: true, multiplier: 2 }],
    },
  });
  assert.equal(saved.input, oct);
  assert.equal(saved.result.number, oct);
  assert.equal(saved.result.totalScore, 42000);
  assert.equal(saved.result.badges.length, 1);
  assert.deepEqual(normalizeNumberState(null), { input: '', result: null });
  assert.equal(normalizeNumberState({ input: '12', result: { number: '12', totalScore: 'nope' } }).result, null);
});

test('Jar and Best jar state preserves inputs, chosen badge, higher hypercomplex level and results', () => {
  const chosen = {
    id: 'IMAGINARY_BASE_{n}_PRIME',
    label: 'Imaginary Prime · {n}',
    emoji: '🧿',
    ep: 5000,
    family: '',
    group: 'imaginary',
    negative: true,
    params: [{ key: 'n', min: 1, max: 20, value: 4 }],
  };
  const saved = normalizeJarState({
    number: '12+2e_1+3e_2+4e_3+5e_4+6e_5+7e_6+8e_7',
    search: 'prime',
    group: 'imaginary',
    chosen,
    values: { n: 7 },
    negative: true,
    type: 'higher',
    level: 9,
    part: 300,
    result: {
      number: '12+2e_1',
      ep: 1000,
      rarity: { tier: 'common', label: 'Common' },
      reason: '',
      rule: { text: 'Rule', sure: true, random: false },
      after: { number: '99+2e_1', ep: 5000, rarity: { tier: 'rare', label: 'Rare' }, edits: 2, random: false },
      badge: { id: 'DOUBLE_NINE', label: 'Double Nine', emoji: '🔹', ep: 1000, family: '', group: 'other' },
    },
    bestResult: {
      number: '12+2e_1',
      ep: 1000,
      rarity: null,
      looked: 10,
      rows: [{
        number: '99+2e_1',
        ep: 5000,
        gain: 4000,
        edits: 2,
        random: false,
        rarity: null,
        more: 0,
        badges: [{ id: 'DOUBLE_NINE', label: 'Double Nine', emoji: '🔹', ep: 1000, family: '', group: 'other', edits: 2, guess: false, count: 1 }],
      }],
    },
  });
  assert.equal(saved.type, 'higher');
  assert.equal(saved.level, 9);
  assert.equal(saved.part, 300);
  assert.deepEqual(saved.values, { n: 7 });
  assert.equal(saved.chosen.id, chosen.id);
  assert.equal(saved.result.after.number, '99+2e_1');
  assert.equal(saved.bestResult.rows[0].number, '99+2e_1');
  assert.equal(normalizeJarState({ type: 'unknown', level: 999 }).type, 'complex');
  assert.equal(normalizeJarState({ level: 999 }).level, 16);
});

test('Find in rolls state preserves query, hits and completion status', () => {
  const saved = normalizeRollsState({
    query: '4e_15',
    result: {
      items: [{ index: 12, number: '1+2e_1+4e_15' }],
      scanned: 500,
      total: 1000,
      count: 1,
      done: false,
    },
  });
  assert.equal(saved.query, '4e_15');
  assert.deepEqual(saved.result.items, [{ index: 12, number: '1+2e_1+4e_15' }]);
  assert.equal(saved.result.done, false);
  assert.equal(normalizeRollsState({ query: '4e_1', result: { total: 0 } }).result, null);
});
