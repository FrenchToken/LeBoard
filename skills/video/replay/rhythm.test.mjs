import test from 'node:test';
import assert from 'node:assert/strict';
import { rhythmWarnings } from './rhythm.mjs';

test('160 wpm boundary and silent reveal hold are independent', () => {
  const beat = { id: 'reveal', start: 0, end: 12, speech_end: 10.8, words: 32 };
  assert.deepEqual(rhythmWarnings({ beats: [beat] }), []);
  assert.match(rhythmWarnings({ beats: [{ ...beat, words: 33 }] })[0], /exceeds 160/);
  assert.match(rhythmWarnings({ beats: [{ ...beat, speech_end: 11.9 }] })[0], /no 1/);
});
test('a prediction pauses at least 3 s before the answer; a signpost needs no hold', () => {
  const beat = { id: 'guess', start: 0, end: 12, speech_end: 8.5, words: 20, kind: 'predict', reveal: false };
  assert.deepEqual(rhythmWarnings({ beats: [beat] }), []);
  assert.match(rhythmWarnings({ beats: [{ ...beat, speech_end: 9.5 }] })[0], /3 s pause/);
  assert.deepEqual(rhythmWarnings({ beats: [{ ...beat, kind: 'signpost', speech_end: 11.95 }] }), []);
});
test('named parts require a signpost each; the video has exactly one recap', () => {
  const b = { id: 'recap', start: 0, end: 10, speech_end: 10, words: 23, kind: 'recap', part: 'part1' };
  assert.deepEqual(rhythmWarnings({ beats: [b] }), ['part1: missing signpost']);
  const intro = { ...b, id: 'intro', kind: 'signpost' };
  assert.deepEqual(rhythmWarnings({ beats: [intro, b] }), []);
  const intro2 = { ...intro, id: 'intro2', part: 'part2' }, show = { ...b, id: 'show', kind: 'reveal', part: 'part2', speech_end: 8.5 };
  assert.deepEqual(rhythmWarnings({ beats: [intro, b, intro2, show] }), []);
  assert.deepEqual(rhythmWarnings({ beats: [intro, b, intro2, { ...b, id: 'recap2', part: 'part2' }] }), ['2 recaps: use one recap per video']);
  assert.deepEqual(rhythmWarnings({ beats: [intro, intro2, show] }), ['missing recap: use one recap per video']);
});
test('legacy timing counts spoken script words, strips cues and accepts object lines', () => {
  const timing = { beats: [{ id: 'a', start: 0, end: 1, speech_end: .9 }] };
  const narration = { beats: [{ id: 'a', kind: 'signpost', lines: [{ text: '{cue}one two three' }] }] };
  assert.deepEqual(rhythmWarnings(timing, narration), ['a: 180 words/min exceeds 160 (aim for 140–150)']);
});
