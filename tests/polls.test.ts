import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizePost, parse, PostSchema, TextBudget } from '../src/schema.js';

const post = { id: '3344988f-8a9e-4943-bbdb-7376b403e061', title: 'Question', content: '', post_type: 'poll', author: null, comment_count: 0, created_at: '2026-12-01T00:00:00Z',
  poll_options: [{ id: 'e3536e0b-16e1-43fd-abed-3e01e7769997', option_text: 'Client Side', votes: 6, display_order: 0, avg_earnings: 2751194 },
    { id: '6119f9a9-6eff-491a-a5d7-5aa7f967943b', option_text: 'Server Side', votes: 21, display_order: 1, avg_earnings: 3591935 }] };

test('public polls preserve ordered choices and vote counts without unrelated earnings fields', () => {
  const normalized = normalizePost(parse(PostSchema, post, 'post'), new TextBudget(100));
  assert.deepEqual(normalized.pollOptions.map(option => [option.text, option.votes]), [['Client Side', 6], ['Server Side', 21]]);
  assert(!JSON.stringify(normalized).includes('avg_earnings'));
  assert.equal(normalized.contentTruncated, false);
});

test('poll labels respect the content budget and propagate truncation; deleted polls stay redacted', () => {
  const bounded = normalizePost(parse(PostSchema, post, 'post'), new TextBudget(5));
  assert.equal(bounded.pollOptions[0]?.text, 'Clien');
  assert.equal(bounded.pollOptions[0]?.textTruncated, true);
  assert.equal(bounded.contentTruncated, true);
  const deleted = normalizePost(parse(PostSchema, { ...post, is_deleted: true }, 'post'), new TextBudget(100));
  assert.deepEqual(deleted.pollOptions, []);
});
