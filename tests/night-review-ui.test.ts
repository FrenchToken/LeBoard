import test from 'node:test';
import assert from 'node:assert/strict';
import { nightCause } from '../src/lib/nightReview';
import { todayPageEn } from '../src/i18n/todayPage.en';
import { todayPageFr } from '../src/i18n/todayPage.fr';

test('Today names a past night by its date and tonight by its time, with the cause in plain words', () => {
  assert.equal(todayPageEn.lastNight('14 Nov', nightCause(todayPageEn, 'NIGHT_BLOCK_NOT_WRITTEN')), 'Last night (14 Nov): the Tutor did not write the review block.');
  assert.equal(todayPageEn.tonightAt('23:00'), 'Tonight at 23:00');
  assert.equal(todayPageFr.lastNight('14 nov.', nightCause(todayPageFr, 'NIGHT_BLOCK_NOT_WRITTEN')), 'Hier soir (14 nov.) : le Tutor n’a pas écrit le bloc de révision.');
  assert.equal(nightCause(todayPageEn, 'SOMETHING_NEW'), 'the review could not be prepared', 'an unknown code is never shown raw');
  assert.equal(nightCause(todayPageEn, null), 'the review could not be prepared');
  for (const code of Object.keys(todayPageEn.nightCauses)) assert.ok(todayPageFr.nightCauses[code], code);
});
