import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveAppearance } from '../src/lib/appearance.ts';

test('appearance defaults to the existing look for missing and unsupported values', () => {
  assert.equal(resolveAppearance(undefined), 'default');
  assert.equal(resolveAppearance(''), 'default');
  assert.equal(resolveAppearance('unknown'), 'default');
});

test('appearance accepts supported presets regardless of case or surrounding whitespace', () => {
  assert.equal(resolveAppearance('default'), 'default');
  assert.equal(resolveAppearance(' SOFT '), 'soft');
  assert.equal(resolveAppearance('SLATE'), 'slate');
  assert.equal(resolveAppearance(' linen '), 'linen');
  assert.equal(resolveAppearance('HARBOR'), 'harbor');
  assert.equal(resolveAppearance(' writer '), 'writer');
  assert.equal(resolveAppearance('grove'), 'default');
});
