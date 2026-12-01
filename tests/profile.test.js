import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanName, greeting, nameInitials, nextGreetingBoundary, profileName, profileOfferKey, signupProfile } from '../profile.js';

test('signup validates the full name and confirmation before creating metadata', () => {
  assert.throws(() => signupProfile(' ', 'password', 'password'), /full name/);
  assert.throws(() => signupProfile('Ada Lovelace', 'short', 'short'), /eight/);
  assert.throws(() => signupProfile('Ada Lovelace', 'password', 'different'), /do not match/);
  assert.deepEqual(signupProfile('  Ada   Lovelace  ', 'password', 'password'), { full_name: 'Ada Lovelace' });
});

test('edited names take precedence with Google name as a fallback', () => {
  assert.equal(profileName({ user_metadata: { name: 'Google User' } }), 'Google User');
  assert.equal(profileName({ user_metadata: { name: 'Google User', full_name: 'Edited Name' } }), 'Edited Name');
  assert.equal(profileName(null), '');
  assert.equal(cleanName({ full_name: 'Wrong type' }), '');
  assert.equal(cleanName('a'.repeat(81)), '');
  assert.equal(cleanName('Name\u202e'), '');
});

test('greetings use local time boundaries and remain generic for guests', () => {
  assert.equal(greeting('', new Date(2026, 10, 26, 8)), 'Welcome to PocketPilot');
  for (const [hour, minute, second, ms, period] of [
    [0, 0, 0, 0, 'evening'],
    [4, 59, 59, 999, 'evening'],
    [5, 0, 0, 0, 'morning'],
    [11, 59, 59, 999, 'morning'],
    [12, 0, 0, 0, 'afternoon'],
    [16, 59, 59, 999, 'afternoon'],
    [17, 0, 0, 0, 'evening'],
    [23, 59, 59, 999, 'evening'],
  ]) {
    assert.equal(greeting('Ada Lovelace', new Date(2026, 10, 26, hour, minute, second, ms)), `Good ${period}, Ada`);
  }
});

test('next greeting boundary follows local calendar time without a midnight switch', () => {
  const local = (day, hour, minute = 0) => new Date(2026, 10, day, hour, minute);
  assert.deepEqual(nextGreetingBoundary(local(26, 0)), local(26, 5));
  assert.deepEqual(nextGreetingBoundary(local(26, 5)), local(26, 12));
  assert.deepEqual(nextGreetingBoundary(local(26, 12)), local(26, 17));
  assert.deepEqual(nextGreetingBoundary(local(26, 17)), local(27, 5));
  assert.deepEqual(nextGreetingBoundary(local(26, 23, 59)), local(27, 5));
});

test('initials handle one or more words and offer markers are per account', () => {
  assert.equal(nameInitials('Émilie du Châtelet'), 'ÉC');
  assert.equal(nameInitials('星'), '星');
  assert.equal(nameInitials(''), '');
  assert.notEqual(profileOfferKey('one'), profileOfferKey('two'));
});
