import test from 'node:test';
import assert from 'node:assert/strict';
import { ForumClient } from '../src/forum.js';
import type { ForumHttpClient } from '../src/http.js';
import { ForumError } from '../src/errors.js';
import { CommentSchema, PostSchema, TextBudget, flattenComments, normalizeComment, normalizePost, parse } from '../src/schema.js';

const POST = '0198fcf1-d3c6-4a79-a377-1fb90b28c21c';
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const STAMP = '2026-12-06T12:00:00.000Z';
const author = { odai: '221ECCAA', nickname: 'Researcher' };
const comment = (id: string, extra: Record<string, unknown> = {}) => ({
  id, post_id: POST, content: 'Contribution', author, created_at: STAMP, parent_comment_id: null, replies: [], ...extra,
});
const post = (extra: Record<string, unknown> = {}) => ({ id: POST, title: 'Thread', content: 'Opening post', author, created_at: STAMP, comment_count: 2, ...extra });
const schemaChanged = (error: unknown) => error instanceof ForumError && error.code === 'SCHEMA_CHANGED';

function clientFor(comments: unknown, postData: unknown = post()) {
  return new ForumClient({
    async get(path: string) {
      return { data: path.endsWith('/comments') ? comments : postData, sourceUrl: 'https://api.bugbounty.forum/api' + path, fetchedAt: STAMP, cacheHit: false };
    },
  } as unknown as ForumHttpClient);
}

test('upstream UUID fields canonicalize once while preserving contribution content and provenance', () => {
  const rawPost = parse(PostSchema, post({ id: POST.toUpperCase(), flair: { id: A.toUpperCase(), label: 'Question' }, poll_options: [{ id: B.toUpperCase(), option_text: 'Choice', votes: 1 }] }), 'post');
  const normalizedPost = normalizePost(rawPost, new TextBudget(100));
  assert.equal(rawPost.id, POST);
  assert.equal(normalizedPost.id, POST);
  assert.equal(normalizedPost.url, 'https://bugbounty.forum/post/' + POST);
  assert.equal(normalizedPost.flair?.id, A);
  assert.equal(normalizedPost.pollOptions[0]?.id, B);

  const normalized = normalizeComment(parse(CommentSchema, comment(B.toUpperCase(), { post_id: POST.toUpperCase(), parent_comment_id: A.toUpperCase() }), 'comment'), new TextBudget(100));
  assert.equal(normalized.id, B);
  assert.equal(normalized.postId, POST);
  assert.equal(normalized.parentCommentId, A);
  assert.equal(normalized.url, 'https://bugbounty.forum/post/' + POST + '#comment-' + B);
  assert.equal(normalized.content, 'Contribution');
  assert.equal(normalized.createdAt, STAMP);
  assert.equal(normalized.author?.nickname, 'Researcher');
  assert.equal(normalized.author?.id, '221eccaa');
});

test('canonical duplicates and self-parenting are rejected for flat and nested case variants', () => {
  for (const first of [A, A.toUpperCase()]) {
    for (const second of [A, A.toUpperCase()]) {
      assert.throws(() => flattenComments([comment(first), comment(second)], POST), schemaChanged);
      assert.throws(() => flattenComments([comment(first, { replies: [comment(second)] })], POST), schemaChanged);
      assert.throws(() => flattenComments([comment(first, { parent_comment_id: second })], POST), schemaChanged);
    }
  }
});

test('mixed-case nested relationships preserve tombstones, ancestors, direct replies and completeness', async () => {
  const client = clientFor([comment(A.toUpperCase(), {
    is_deleted: true, content: 'Removed content', replies: [comment(B, {
      post_id: POST.toUpperCase(), parent_comment_id: A, replies: [comment(C.toUpperCase(), { parent_comment_id: B.toUpperCase() })],
    })],
  })], post({ id: POST.toUpperCase() }));
  const thread = await client.readThread({ post: POST.toUpperCase() });
  assert.deepEqual(thread.comments.map(item => item.id), [A, B, C]);
  assert.deepEqual(thread.comments.map(item => item.parentCommentId), [null, A, B]);
  assert.equal(thread.coverage.graphComplete, true);
  assert.equal(thread.coverage.completeAgainstReportedCount, true);
  assert.deepEqual(thread.coverage.missingParentIds, []);
  assert.equal(thread.comments[0]?.content, '[deleted]');

  const middle = await client.readComment(POST.toUpperCase(), B.toUpperCase());
  assert.equal(middle.comment.id, B);
  assert.deepEqual(middle.ancestors.map(item => item.id), [A]);
  assert.equal(middle.ancestors[0]?.deleted, true);
  assert.deepEqual(middle.directReplyIds, [C]);
  assert.equal(middle.coverage.graphComplete, true);
  assert.equal(middle.source.fetchedAt, STAMP);
  const leaf = await client.readComment(POST, C);
  assert.deepEqual(leaf.ancestors.map(item => item.id), [A, B]);
  assert.deepEqual(leaf.directReplyIds, []);
});

test('flat mixed-case parent references resolve context without inventing nesting coverage', async () => {
  const rows = [comment(A.toUpperCase()), comment(B, { parent_comment_id: A }), comment(C.toUpperCase(), { parent_comment_id: B.toUpperCase() })];
  const tree = flattenComments(rows, POST.toUpperCase());
  assert.deepEqual(tree.missingParentIds, []);
  assert.equal(tree.rootsWithParents, 2);
  assert.equal(tree.graphComplete, false);
  const client = clientFor(rows, post({ comment_count: 3 }));
  const middle = await client.readComment(POST, B.toUpperCase());
  assert.deepEqual(middle.ancestors.map(item => item.id), [A]);
  assert.deepEqual(middle.directReplyIds, [C]);
  assert.deepEqual((await client.readComment(POST, C)).ancestors.map(item => item.id), [A, B]);
  assert.equal((await client.readThread({ post: POST })).coverage.completeAgainstReportedCount, false);
});

test('missing parents deduplicate by canonical identity and inconsistent nesting remains rejected', () => {
  const tree = flattenComments([comment(B, { parent_comment_id: A.toUpperCase() }), comment(C, { parent_comment_id: A })], POST);
  assert.deepEqual(tree.missingParentIds, [A]);
  assert.throws(() => flattenComments([comment(A, { replies: [comment(B, { parent_comment_id: C.toUpperCase() })] })], POST), schemaChanged);
});

test('case-equivalent upstream duplicate nodes cannot produce a false complete-thread assertion', async () => {
  const client = clientFor([comment(A), comment(A.toUpperCase())]);
  const thread = await client.readThread({ post: POST });
  assert.equal(thread.coverage.completeAgainstReportedCount, false);
  assert.equal(thread.coverage.graphComplete, false);
  assert.equal(thread.coverage.totalReturnedByUpstream, null);
  assert.deepEqual(thread.comments, []);
  assert.equal(thread.coverage.error?.code, 'SCHEMA_CHANGED');
  await assert.rejects(client.readComment(POST, A), schemaChanged);
});

test('all uppercase and lowercase request/upstream controls select the same post and comment identity', async () => {
  for (const stored of [A, A.toUpperCase()]) {
    for (const requested of [A, A.toUpperCase()]) {
      const client = clientFor([comment(stored, { post_id: POST.toUpperCase() })], post({ id: POST.toUpperCase(), comment_count: 1 }));
      assert.equal((await client.readComment(POST.toUpperCase(), requested)).comment.id, A);
      assert.equal((await client.readPost('https://bugbounty.forum/post/' + POST.toUpperCase())).post.id, POST);
    }
  }
});

test('list and search pagination deduplicate case-equivalent post IDs across both result groups', async () => {
  const listing = { posts: [post()], bottom_posts: [post({ id: POST.toUpperCase() })], comments: [], total: 2, page: 1, page_size: 2 };
  const client = clientFor([], listing);
  assert.equal((await client.listPosts({ pageSize: 2 })).pagination.returned, 1);
  assert.equal((await client.listPosts({ pageSize: 2 })).pagination.nextPage, null);
  const search = await client.search({ query: 'example', pageSize: 2 });
  assert.equal(search.postPagination?.returned, 1);
  assert.equal(search.postPagination?.nextPage, null);
  assert.equal(search.posts[0]?.id, search.lowerRankedPosts[0]?.id);
});
