import test from 'node:test';
import assert from 'node:assert/strict';
import { ForumError } from '../src/errors.js';
import { AuthorSchema, CommentSchema, PostSchema, TextBudget, flattenComments, normalizeAuthor, normalizeComment, normalizePost, parse, postId, safeHttpUrl, userId } from '../src/schema.js';

const POST = '0198fcf1-d3c6-4a79-a377-1fb90b28c21c';
const OTHER = '78cd2955-4146-415d-a0ee-bd36bc3590fb';
const ONE = '11111111-1111-4111-8111-111111111111';
const TWO = '22222222-2222-4222-8222-222222222222';
const STAMP = '2026-12-06T10:00:00Z';
const errorCode = (code: string) => (error: unknown) => error instanceof ForumError && error.code === code;
const rawComment = (overrides: Record<string, unknown> = {}) => ({ id: ONE, post_id: POST, content: 'text', author: null, created_at: STAMP, parent_comment_id: null, replies: [], ...overrides });

test('partial successful JSON is not accepted as a complete post or comment', () => {
  assert.equal(PostSchema.safeParse({ id: POST, created_at: STAMP }).success, false);
  assert.equal(PostSchema.safeParse({ id: POST, created_at: STAMP, title: '', content: '', author: null }).success, false);
  assert.equal(PostSchema.safeParse({ id: POST, created_at: STAMP, title: null, content: null, author: null, comment_count: 0, is_deleted: true }).success, true);
  assert.equal(CommentSchema.safeParse({ id: ONE, post_id: POST, created_at: STAMP }).success, false);
});

test('search comments do not imply known root relationships when parent metadata is absent', () => {
  const unknown = normalizeComment(parse(CommentSchema, rawComment({ parent_comment_id: undefined }), 'comment'), new TextBudget(100));
  assert.equal(unknown.parentRelationshipKnown, false);
  const rooted = normalizeComment(parse(CommentSchema, rawComment(), 'comment'), new TextBudget(100));
  assert.equal(rooted.parentRelationshipKnown, true);
});

test('post and user identifiers normalize canonical public URLs and deep comment URLs', () => {
  assert.equal(postId(POST.toUpperCase()), POST);
  assert.equal(postId('https://bugbounty.forum/post/' + POST + '#comment-' + ONE), POST);
  assert.equal(postId('https://bugbounty.forum/post/' + POST + '/comment/' + ONE), POST);
  assert.equal(userId('221ECCAA'), '221eccaa');
  assert.equal(userId('https://bugbounty.forum/u/221eccaa'), '221eccaa');
});

test('identifier normalization rejects lookalike origins, credentials and arbitrary routes', () => {
  for (const input of ['http://bugbounty.forum/post/' + POST, 'https://bugbounty.forum.evil.test/post/' + POST, 'https://user:password@bugbounty.forum/post/' + POST, 'https://bugbounty.forum:8443/post/' + POST, 'https://bugbounty.forum/api/posts/' + POST, '../' + POST, 'file:///etc/passwd']) {
    assert.throws(() => postId(input), errorCode('INVALID_POST'), input);
  }
  for (const input of ['https://evil.test/u/221eccaa', 'https://user:password@bugbounty.forum/u/221eccaa', 'http://bugbounty.forum/u/221eccaa', 'nickname', '221eccaa/../../posts']) {
    assert.throws(() => userId(input), errorCode('INVALID_USER'), input);
  }
});

test('safe HTTP references exclude active schemes and embedded credentials', () => {
  assert.equal(safeHttpUrl('https://example.com/a'), 'https://example.com/a');
  for (const input of ['javascript:alert(1)', 'data:text/html,evil', 'file:///C:/secret', 'https://user:secret@example.com/', '/relative', null, undefined]) assert.equal(safeHttpUrl(input), undefined);
});

test('schema errors retain only field paths and codes, not raw upstream content', () => {
  try { parse(PostSchema, { id: 'PRIVATE_BODY_VALUE', created_at: 5 }, 'post'); assert.fail('Expected schema failure'); }
  catch (error) {
    assert(error instanceof ForumError);
    assert.equal(error.code, 'SCHEMA_CHANGED');
    assert.doesNotMatch(JSON.stringify(error.details), /PRIVATE_BODY_VALUE/);
    assert.match(JSON.stringify(error.details), /id|created_at/);
  }
});

test('author normalization returns only pseudonymous citation metadata', () => {
  const raw = parse(AuthorSchema, { odai: '221ECCAA', nickname: 'Example', id: 'INTERNAL_UUID', last_seen_at: 'LAST_SEEN', avatar: 'PRIVATE_AVATAR', true_earnings: 500, karma: 7, is_moderator: true, flairs: [{ label: 'Researcher', icon: 'badge', color: 'red' }] }, 'author');
  const result = normalizeAuthor(raw);
  assert.deepEqual(result, { id: '221eccaa', nickname: 'Example', url: 'https://bugbounty.forum/u/221eccaa', karma: 7, moderator: true, badges: [{ label: 'Researcher' }] });
  assert.equal(normalizeAuthor(null), null);
  assert.equal(normalizeAuthor({ odai: 'not-a-public-id', nickname: 'Example' })?.url, null);
});

test('text budgets identify per-item clipping and enforce aggregate limits exactly', () => {
  const budget = new TextBudget(5, 8);
  assert.deepEqual(budget.take('abcdefghij'), { content: 'abcde', contentLength: 10, contentTruncated: true });
  assert.deepEqual(budget.take('12345'), { content: '123', contentLength: 5, contentTruncated: true });
  assert.deepEqual(budget.take('extra'), { content: '', contentLength: 5, contentTruncated: true });
  assert.equal(budget.remaining, 0);
});

test('media normalization is metadata-only and drops credentials, unsafe schemes and duplicates', () => {
  const post = parse(PostSchema, { id: POST, content: 'body', title: 'title', author: null, comment_count: 0, created_at: STAMP, image_url: 'https://example.com/image.png', video_url: 'javascript:alert(1)', media_urls: ['https://example.com/image.png', 'https://user:password@example.com/file', 'https://example.com/video.mp4'] }, 'post');
  assert.deepEqual(normalizePost(post, new TextBudget(100)).mediaUrls, ['https://example.com/image.png', 'https://example.com/video.mp4']);
});

test('moderator-deleted text and author are redacted in posts and comments', () => {
  const post = parse(PostSchema, { id: POST, title: 'REMOVED_TITLE', content: 'REMOVED_BODY', comment_count: 0, created_at: STAMP, deleted_by_mod: true, author: { odai: '221eccaa', nickname: 'REMOVED_AUTHOR' }, image_url: 'https://example.com/removed.png' }, 'post');
  const normalized = normalizePost(post, new TextBudget(100));
  assert.equal(normalized.deleted, true);
  assert.equal(normalized.author, null);
  assert.deepEqual(normalized.mediaUrls, []);
  assert.doesNotMatch(JSON.stringify(normalized), /REMOVED_/);
  const comment = parse(CommentSchema, rawComment({ content: 'REMOVED_COMMENT', deleted_by_mod: true, author: { nickname: 'REMOVED_AUTHOR' } }), 'comment');
  const node = normalizeComment(comment, new TextBudget(100));
  assert.equal(node.content, '[deleted]');
  assert.equal(node.author, null);
  assert.doesNotMatch(JSON.stringify(node), /REMOVED_/);
});

test('flattening supports missing optional parent fields on nested replies', () => {
  const result = flattenComments([rawComment({ replies: [rawComment({ id: TWO, parent_comment_id: undefined })] })], POST);
  assert.equal(result.comments[1]?.parent, ONE);
  assert.equal(result.comments[1]?.depth, 1);
  assert.equal(result.visibleCount, 2);
});

test('flattening rejects duplicate identities, wrong thread IDs and inconsistent nested parents', () => {
  assert.throws(() => flattenComments([rawComment(), rawComment()], POST), errorCode('SCHEMA_CHANGED'));
  assert.throws(() => flattenComments([rawComment({ post_id: OTHER })], POST), errorCode('SCHEMA_CHANGED'));
  assert.throws(() => flattenComments([rawComment({ replies: [rawComment({ id: TWO, parent_comment_id: OTHER })] })], POST), errorCode('SCHEMA_CHANGED'));
  assert.throws(() => flattenComments({ html: 'not an array' }, POST), errorCode('SCHEMA_CHANGED'));
});

test('orphan relationships are reported and self-parenting is rejected', () => {
  const tree = flattenComments([rawComment({ parent_comment_id: TWO })], POST);
  assert.equal(tree.graphComplete, false);
  assert.deepEqual(tree.missingParentIds, [TWO]);
  assert.equal(tree.rootsWithParents, 1);
  assert.throws(() => flattenComments([rawComment({ parent_comment_id: ONE })], POST), errorCode('SCHEMA_CHANGED'));
});

test('iterative traversal rejects excessive depth without recursive stack failure', () => {
  let child: Record<string, unknown> = rawComment({ id: '00000000-1111-4111-8111-111111111111' });
  for (let n = 1; n <= 102; n++) child = rawComment({ id: n.toString(16).padStart(8, '0') + '-1111-4111-8111-111111111111', replies: [child] });
  assert.throws(() => flattenComments([child], POST), errorCode('RESPONSE_TOO_LARGE'));
});
