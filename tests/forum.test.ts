import test from 'node:test';
import assert from 'node:assert/strict';
import { ForumClient } from '../src/forum.js';
import { ForumError } from '../src/errors.js';
import type { ForumHttpClient } from '../src/http.js';

const POST = '0198fcf1-d3c6-4a79-a377-1fb90b28c21c';
const OTHER = '78cd2955-4146-415d-a0ee-bd36bc3590fb';
const STAMP = '2026-12-06T10:00:00.000Z';
const id = (n: number) => n.toString(16).padStart(8, '0') + '-1111-4111-8111-111111111111';
const author = { odai: '221eccaa', nickname: 'Researcher', karma: 42, is_moderator: false, id: 'INTERNAL_UUID_NOT_FOR_EXPORT', last_seen_at: 'PRIVATE_ACTIVITY_FIELD', earnings: 999, true_earnings: 999, flairs: [{ label: 'Verified', color: 'blue', icon: 'shield' }] };
function post(overrides: Record<string, unknown> = {}) {
  return { id: POST, title: 'AMA about web security', content: 'Full post body with https://example.com/reference', created_at: STAMP, author, comment_count: 2, upvotes: 10, downvotes: 1, is_deleted: false, deleted_by_mod: false, ...overrides };
}
function comment(n: number, overrides: Record<string, unknown> = {}) {
  return { id: id(n), post_id: POST, content: 'Comment ' + n, created_at: STAMP, author, parent_comment_id: null, replies: [], upvotes: 3, downvotes: 0, is_deleted: false, deleted_by_mod: false, ...overrides };
}
function tree() {
  return [comment(1, { replies: [comment(2, { parent_comment_id: id(1), is_deleted: true, content: 'DELETED_PRIVATE_TEXT', replies: [comment(3, { parent_comment_id: id(2) })] })] })];
}
function listing(overrides: Record<string, unknown> = {}) {
  return { posts: [post()], bottom_posts: [], comments: [], total: 454, page: 1, page_size: 1, ...overrides };
}
interface Call { path: string; params: Record<string, string | number | undefined>; options: { fresh?: boolean } }
type Resolver = (call: Call) => unknown | Promise<unknown>;
function fixture(resolve: Resolver) {
  const calls: Call[] = [];
  const http = {
    async get(path: string, params: Call['params'] = {}, options: Call['options'] = {}) {
      const call = { path, params, options }; calls.push(call);
      const data = await resolve(call);
      if (data instanceof Error) throw data;
      return { data, sourceUrl: 'https://api.bugbounty.forum/api' + path, fetchedAt: STAMP, cacheHit: false };
    },
    status() { return { entries: 0 }; },
  } as unknown as ForumHttpClient;
  return { client: new ForumClient(http), calls };
}
function threadFixture(overrides: Record<string, unknown> = {}, comments: unknown = tree()) {
  return fixture(call => call.path.endsWith('/comments') ? comments : post(overrides));
}
const code = (expected: string) => (error: unknown) => error instanceof ForumError && error.code === expected;

test('lower-ranked posts survive search and contribute to page continuation and live-read status', async () => {
  const { client } = fixture(() => listing({ posts: [], bottom_posts: [post()], total: 2 }));
  const search = await client.search({ query: 'xss', searchType: 'all', pageSize: 1 });
  assert.equal(search.posts.length, 0);
  assert.equal(search.lowerRankedPosts[0]?.id, POST);
  assert.equal(search.postPagination?.returned, 1);
  assert.equal(search.postPagination?.nextPage, 2);
  const list = await client.listPosts({ pageSize: 1 });
  assert.equal(list.pagination.nextPage, 2);
  assert.equal(list.warnings.length, 0);
  assert.equal((await client.status()).liveReadable, true);
});

test('post discovery defaults to New and preserves source, counts and pagination', async () => {
  const { client, calls } = fixture(() => listing());
  const result = await client.listPosts({ pageSize: 1 });
  assert.equal(calls[0]?.params.sort, 'new');
  assert.equal(result.sort, 'new');
  assert.equal(result.posts[0]?.id, POST);
  assert.equal(result.posts[0]?.url, 'https://bugbounty.forum/post/' + POST);
  assert.equal(result.pagination.reportedTotal, 454);
  assert.equal(result.pagination.nextPage, 2);
  assert.equal(result.pagination.totalVerified, false);
  assert.equal(result.source.fetchedAt, STAMP);
  assert.equal(result.source.cacheHit, false);
  assert.equal(result.source.evidenceType, 'community_discussion');
  assert.doesNotMatch(JSON.stringify(result), /INTERNAL_UUID_NOT_FOR_EXPORT|PRIVATE_ACTIVITY_FIELD|true_earnings/);
});

test('empty Hot does not silently fall back or report that the whole forum is empty', async () => {
  const { client, calls } = fixture(() => listing({ posts: [], total: 454 }));
  const result = await client.listPosts({ sort: 'hot' });
  assert.equal(calls.length, 1);
  assert.equal(result.sort, 'hot');
  assert.equal(result.posts.length, 0);
  assert.equal(result.pagination.nextPage, null);
  assert.match(result.warnings.join(' '), /sort=new/);
});

test('exhausted post pages are distinguished from empty first-page sorts', async () => {
  for (const sort of ['new', 'hot', 'rising'] as const) {
    const { client } = fixture(() => listing({ posts: [], total: 454, page: 9999, page_size: 100 }));
    const result = await client.listPosts({ sort, page: 9999, pageSize: 100 });
    assert.equal(result.pagination.nextPage, null);
    assert.match(result.warnings.join(' '), /beyond the upstream reported result window/);
    assert.doesNotMatch(result.warnings.join(' '), /sort=new|Hot\/Rising/);
  }
});

test('empty in-range New pages and a zero total never suggest switching to New', async () => {
  const { client } = fixture(() => listing({ posts: [], total: 454, page: 1 }));
  const first = await client.listPosts({ sort: 'new' });
  assert.match(first.warnings.join(' '), /within the upstream reported result window/);
  assert.doesNotMatch(first.warnings.join(' '), /sort=new/);
  const later = fixture(() => listing({ posts: [], total: 454, page: 2 }));
  assert.doesNotMatch((await later.client.listPosts({ sort: 'hot', page: 2 })).warnings.join(' '), /sort=new/);
  const empty = fixture(() => listing({ posts: [], total: 0 }));
  assert.deepEqual((await empty.client.listPosts()).warnings, []);
});

test('post pagination stops on a short page and forwards real exclusion parameters', async () => {
  const { client, calls } = fixture(() => listing({ posts: [post()], page: 2, page_size: 3 }));
  const result = await client.listPosts({ page: 2, pageSize: 3, excludeFlairIds: [OTHER] });
  assert.equal(calls[0]?.params.exclude_flair_ids, OTHER);
  assert.equal(result.pagination.page, 2);
  assert.equal(result.pagination.nextPage, null);
});

test('all-mode search keeps post pagination separate from its local comment window', async () => {
  const { client, calls } = fixture(() => listing({ comments: [comment(1), comment(2), comment(3)], total: 27 }));
  const result = await client.search({ query: 'xss', searchType: 'all', pageSize: 1, commentOffset: 1, commentLimit: 1 });
  assert.equal(calls[0]?.params.search, 'xss');
  assert.equal(calls[0]?.params.search_type, 'all');
  assert.equal(result.posts.length, 1);
  assert.deepEqual(result.comments.map(item => item.id), [id(2)]);
  assert.equal(result.postPagination?.reportedTotal, 27);
  assert.equal(result.postPagination?.nextPage, 2);
  assert.equal(result.commentCoverage?.returnedByUpstream, 3);
  assert.equal(result.commentCoverage?.nextOffset, 2);
  assert.equal(result.commentCoverage?.upstreamPaginationIgnored, true);
  assert.equal(result.commentCoverage?.exhaustive, false);
});

test('comment-only search never treats the whole-site upstream total as match count', async () => {
  const { client } = fixture(() => listing({ posts: [], comments: [comment(1), comment(2)], total: 454, page_size: 3 }));
  const result = await client.search({ query: 'xss', searchType: 'comments', page: 2, pageSize: 3, commentOffset: 1, commentLimit: 20 });
  assert.equal(result.postPagination, null);
  assert.deepEqual(result.posts, []);
  assert.equal(result.comments.length, 1);
  assert.equal(result.commentCoverage?.returnedByUpstream, 2);
  assert.equal(result.commentCoverage?.upstreamReportedTotal, 454);
  assert.equal(result.commentCoverage?.nextOffset, null);
  assert.match(result.commentCoverage?.mode ?? '', /local_window/);
});

test('post-only search excludes comment records and comment coverage', async () => {
  const { client } = fixture(() => listing({ comments: [comment(1)] }));
  const result = await client.search({ query: 'xss', searchType: 'posts' });
  assert.equal(result.posts.length, 1);
  assert.deepEqual(result.comments, []);
  assert.equal(result.commentCoverage, null);
});

test('post-only reads default to fresh and do not imply included replies', async () => {
  const { client, calls } = fixture(() => post());
  const result = await client.readPost(POST);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.options.fresh, true);
  assert.equal(result.commentsIncluded, false);
});

test('external post URLs fail before any request', async () => {
  const { client, calls } = fixture(() => assert.fail('No request should be made'));
  await assert.rejects(client.readThread({ post: 'https://example.com/post/' + POST }), code('INVALID_POST'));
  assert.equal(calls.length, 0);
});

test('wrong returned post ID and malformed post schema fail explicitly', async () => {
  const mismatch = fixture(() => post({ id: OTHER }));
  await assert.rejects(mismatch.client.readPost(POST), code('SCHEMA_CHANGED'));
  const malformed = fixture(() => ({ id: POST, content: 'PRIVATE_UPSTREAM_BODY' }));
  await assert.rejects(malformed.client.readPost(POST), (error: unknown) => {
    assert(error instanceof ForumError);
    assert.equal(error.code, 'SCHEMA_CHANGED');
    assert.doesNotMatch(JSON.stringify(error.details), /PRIVATE_UPSTREAM_BODY/);
    return true;
  });
});

test('thread traversal retains nested tombstones, source relationships and visible counter agreement', async () => {
  const { client, calls } = threadFixture();
  const result = await client.readThread({ post: POST });
  assert.equal(calls.length, 2);
  assert.deepEqual(result.comments.map(item => item.id), [id(1), id(2), id(3)]);
  assert.deepEqual(result.comments.map(item => item.parentCommentId), [null, id(1), id(2)]);
  assert.deepEqual(result.comments.map(item => item.depth), [0, 1, 2]);
  assert.equal(result.comments[1]?.deleted, true);
  assert.equal(result.comments[1]?.content, '[deleted]');
  assert.equal(result.comments[1]?.author, null);
  assert.doesNotMatch(JSON.stringify(result), /DELETED_PRIVATE_TEXT/);
  assert.equal(result.coverage.totalReturnedByUpstream, 3);
  assert.equal(result.coverage.rootCount, 1);
  assert.equal(result.coverage.visibleCount, 2);
  assert.equal(result.coverage.deletedCount, 1);
  assert.equal(result.coverage.matchesReportedVisibleCount, true);
  assert.equal(result.coverage.completeAgainstReportedCount, true);
  assert.equal(result.coverage.nextOffset, null);
  assert.equal(result.coverage.snapshotAtomic, false);
  assert.equal(result.commentSource?.fetchedAt, STAMP);
});

test('bounded thread windows keep parent references and expose continuation without complete claims', async () => {
  const { client } = threadFixture();
  const result = await client.readThread({ post: POST, commentOffset: 1, maxComments: 1 });
  assert.deepEqual(result.comments.map(item => item.id), [id(2)]);
  assert.equal(result.comments[0]?.parentCommentId, id(1));
  assert.equal(result.coverage.offset, 1);
  assert.equal(result.coverage.nextOffset, 2);
  assert.equal(result.coverage.allReturnedCommentsIncluded, false);
  assert.equal(result.coverage.completeAgainstReportedCount, false);
});

test('content truncation is explicit and does not confuse node counts with text completeness', async () => {
  const { client } = threadFixture();
  const result = await client.readThread({ post: POST, maxContentChars: 4 });
  assert.equal(result.post.content.length, 4);
  assert.equal(result.post.contentTruncated, true);
  assert.equal(result.coverage.contentTruncated, true);
  assert.equal(result.coverage.allReturnedCommentsIncluded, true);
  assert.equal(result.comments[0]?.contentTruncated, true);
});

test('shared thread body budget bounds aggregate text and marks each clipped item', async () => {
  const children = Array.from({ length: 10 }, (_, n) => comment(n + 10, { content: 'x'.repeat(10_000) }));
  const { client } = threadFixture({ comment_count: 10 }, children);
  const result = await client.readThread({ post: POST, maxComments: 20, maxContentChars: 10_000 });
  const emitted = result.post.content.length + result.comments.reduce((sum, item) => sum + item.content.length, 0);
  assert.equal(emitted, 80_000);
  assert.equal(result.coverage.contentTruncated, true);
  assert(result.comments.some(item => item.contentTruncated));
});

test('counter disagreement is explicit and never labeled a complete conversation', async () => {
  const { client } = threadFixture({ comment_count: 3 });
  const result = await client.readThread({ post: POST });
  assert.equal(result.coverage.matchesReportedVisibleCount, false);
  assert.equal(result.coverage.completeAgainstReportedCount, false);
  assert.match(result.coverage.warnings.join(' '), /differs/);
});

test('matching counters cannot make an orphaned comment graph complete', async () => {
  const { client } = threadFixture({ comment_count: 1 }, [comment(1, { parent_comment_id: id(999) })]);
  const result = await client.readThread({ post: POST });
  assert.equal(result.coverage.matchesReportedVisibleCount, true);
  assert.equal(result.coverage.graphComplete, false);
  assert.equal(result.coverage.completeAgainstReportedCount, false);
  assert.deepEqual(result.coverage.missingParentIds, [id(999)]);
});

test('failed comment retrieval returns the post with an explicit partial failure', async () => {
  const { client } = threadFixture({}, new ForumError('RATE_LIMITED', 'Wait before reading more.', { retryAfterMs: 60_000 }));
  const result = await client.readThread({ post: POST });
  assert.equal(result.post.id, POST);
  assert.deepEqual(result.comments, []);
  assert.equal(result.commentSource, null);
  assert.equal(result.coverage.completeAgainstReportedCount, false);
  assert.equal(result.coverage.totalReturnedByUpstream, null);
  assert('error' in result.coverage);
  assert.equal(result.coverage.error?.code, 'RATE_LIMITED');
  assert.match(result.coverage.warnings.join(' '), /Do not treat this as an empty/);
});

test('malformed comments are a partial schema failure instead of an empty successful tree', async () => {
  const { client } = threadFixture({}, { not: 'a comments array' });
  const result = await client.readThread({ post: POST });
  assert.equal(result.coverage.completeAgainstReportedCount, false);
  assert('error' in result.coverage);
  assert.equal(result.coverage.error?.code, 'SCHEMA_CHANGED');
});

test('deleted thread body stays redacted while surviving replies remain readable', async () => {
  const { client } = threadFixture({ is_deleted: true, title: 'REMOVED_TITLE', content: 'REMOVED_BODY' });
  const result = await client.readThread({ post: POST });
  assert.equal(result.post.title, '[deleted]');
  assert.equal(result.post.content, '[deleted]');
  assert.equal(result.post.author, null);
  assert.equal(result.comments[2]?.content, 'Comment 3');
  assert.doesNotMatch(JSON.stringify(result), /REMOVED_TITLE|REMOVED_BODY/);
});

test('comment reads include ancestor context and direct-reply IDs', async () => {
  const { client } = threadFixture();
  const child = await client.readComment(POST, id(3));
  assert.equal(child.comment.id, id(3));
  assert.deepEqual(child.ancestors.map(item => item.id), [id(1), id(2)]);
  assert.deepEqual(child.directReplyIds, []);
  const root = await client.readComment(POST, id(1));
  assert.deepEqual(root.directReplyIds, [id(2)]);
  assert.deepEqual(root.ancestors, []);
});

test('comment context reports per-item truncation even with spare aggregate budget', async () => {
  const { client } = threadFixture({}, [comment(1, { content: 'x'.repeat(1000) })]);
  const result = await client.readComment(POST, id(1), { maxContentChars: 100 });
  assert.equal(result.comment.contentTruncated, true);
  assert.equal(result.coverage.contentTruncated, true);
});

test('comment context aggregates truncation from long ancestors as well as the target', async () => {
  const { client } = threadFixture({}, [comment(1, { content: 'x'.repeat(1000), replies: [comment(2, { parent_comment_id: id(1), content: 'short' })] })]);
  const result = await client.readComment(POST, id(2), { maxContentChars: 100 });
  assert.equal(result.comment.contentTruncated, false);
  assert.equal(result.ancestors[0]?.contentTruncated, true);
  assert.equal(result.coverage.contentTruncated, true);
});

test('invalid comment IDs fail before network; missing public comments return NOT_FOUND', async () => {
  const { client, calls } = threadFixture();
  await assert.rejects(client.readComment(POST, '../anything'), code('INVALID_COMMENT'));
  assert.equal(calls.length, 0);
  await assert.rejects(client.readComment(POST, id(999)), code('NOT_FOUND'));
});

test('native flair and public-profile mapping excludes internal fields', async () => {
  const flairs = fixture(() => [{ id: OTHER, label: 'XSS', color: 'red', description: 'Browser security', secret: 'DO_NOT_COPY' }]);
  const result = await flairs.client.listFlairs();
  assert.deepEqual(result.flairs, [{ id: OTHER, label: 'XSS', description: 'Browser security' }]);
  assert.doesNotMatch(JSON.stringify(result), /DO_NOT_COPY/);
  const profile = fixture(() => ({ ...author, post_count: 2, comment_count: 13, followers_count: 74, created_at: STAMP }));
  const publicUser = await profile.client.userProfile('https://bugbounty.forum/u/221eccaa');
  assert.equal(publicUser.user?.id, '221eccaa');
  assert.equal(publicUser.user?.url, 'https://bugbounty.forum/u/221eccaa');
  assert.equal(publicUser.counts.comments, 13);
  assert.doesNotMatch(JSON.stringify(publicUser), /INTERNAL_UUID_NOT_FOR_EXPORT|PRIVATE_ACTIVITY_FIELD|earnings/);
});

test('wrong returned profile is detected instead of misattributed', async () => {
  const { client } = fixture(() => ({ ...author, odai: 'ffffffff' }));
  await assert.rejects(client.userProfile('221eccaa'), code('SCHEMA_CHANGED'));
});

test('profile activity uses actual page arguments and possible continuation without relying on counters', async () => {
  const { client, calls } = fixture(() => [post({ is_deleted: true })]);
  const result = await client.userActivity('221eccaa', 'posts', { page: 2, pageSize: 1 });
  assert.equal(calls[0]?.path, '/users/221eccaa/posts');
  assert.deepEqual(calls[0]?.params, { page: 2, page_size: 1 });
  assert.equal(result.pagination.nextPage, 3);
  assert.equal(result.pagination.reportedTotal, null);
  assert.equal(result.records[0]?.deleted, true);
  const comments = fixture(() => [comment(1)]);
  const page = await comments.client.userActivity('221eccaa', 'comments', { page: 2, pageSize: 2 });
  assert.equal(comments.calls[0]?.path, '/users/221eccaa/comments');
  assert.equal(page.pagination.nextPage, null);
});

test('status requires actual public post records and describes in-memory storage', async () => {
  const populated = fixture(() => listing());
  const good = await populated.client.status();
  assert.equal(good.liveReadable, true);
  assert.equal(good.samplePost?.id, POST);
  assert.equal(good.storage, 'bounded_memory_cache_only_no_local_mirror');
  const empty = fixture(() => listing({ posts: [], total: 0 }));
  const noData = await empty.client.status();
  assert.equal(noData.liveReadable, false);
  assert.equal(noData.samplePost, null);
  assert.equal(noData.state, 'no_public_posts_returned');
});
