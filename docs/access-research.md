# Live access evidence — bugbounty.forum

Verified 2026-12-06, anonymous HTTP GET only. No account, cookie, API key, browser, mutations, credential discovery, or challenge bypass was needed. This describes the public web application’s current read backend, not an officially versioned integration contract.

## Discovery and upstream surface

The homepage https://bugbounty.forum/ is a JavaScript shell. Its referenced public bundle `/assets/index-MkaiP1H0.js` declares `https://api.bugbounty.forum/api` as the API base. Only public read functions were inspected. Headers used a descriptive research User-Agent and `Accept: application/json`.

| Public application function | Verified endpoint | Response |
|---|---|---|
| Browse/search posts | GET https://api.bugbounty.forum/api/posts?sort=new&page=1&page_size=5 | `{posts,bottom_posts,comments,total,page,page_size}` |
| Full post | GET https://api.bugbounty.forum/api/posts/0198fcf1-d3c6-4a79-a377-1fb90b28c21c | Plain post object |
| Complete nested comments | GET https://api.bugbounty.forum/api/posts/0198fcf1-d3c6-4a79-a377-1fb90b28c21c/comments | Root comment array, recursive `replies` arrays |
| Flairs | GET https://api.bugbounty.forum/api/flairs | Array of 20 flair definitions |
| Profile | GET https://api.bugbounty.forum/api/users/221eccaa | Plain author/profile object |
| Profile posts | GET https://api.bugbounty.forum/api/users/221eccaa/posts?page=1&page_size=2 | Raw post array |
| Profile comments | GET https://api.bugbounty.forum/api/users/221eccaa/comments?page=1&page_size=2 | Raw comment array |
| RSS | GET https://api.bugbounty.forum/api/feeds/posts | RSS XML; do not assume returned item order means newest first |

The frontend list function accepts `sort=hot|new|rising|top|best|controversial`, `page`, `page_size`, optional trimmed `search`, `search_type=all|posts|comments`, and `exclude_flair_ids` as comma-separated UUIDs. Native post identifiers are UUIDs. Public profile identifiers are eight hexadecimal characters (`odai`). Canonical profile URL is https://bugbounty.forum/u/221eccaa. Canonical post URL uses `/post/{uuid}` and comment URLs use `/post/{uuid}#comment-{comment_uuid}`. The frontend also has `/post/{postId}/comment/{commentId}` for deep-thread views; the API comment tree already contains nested replies.

## Successful live content and completeness

- `sort=new&page=1&page_size=5` returned 5 populated post objects and `total=454`. The newest observed record was `f52ae07f-fb40-42fb-a2f6-533bcb9ab374`, created 2026-11-19. These are observation-time values, not fixtures or future guarantees.
- `sort=top` also returned real populated posts. `sort=hot` returned an empty array and `total=0`; an empty hot feed does not prove the forum is empty. Use `new` as a robust discovery default and surface the requested/effective sort explicitly if implementing fallback.
- https://bugbounty.forum/post/0198fcf1-d3c6-4a79-a377-1fb90b28c21c returned the full `[AMA] Critical Thinking - Bug Bounty Podcast` post. Its `comment_count=40`. Its comment endpoint returned 28 roots and **41 distinct nodes recursively: 40 non-deleted comments plus one deleted tombstone**, 13 replies, maximum depth 5. All non-null parent IDs pointed to returned nodes. This is positive complete-thread evidence when deletion markers are counted separately.
- https://bugbounty.forum/post/78cd2955-4146-415d-a0ee-bd36bc3590fb (`Bug report & feedback`) comment endpoint returned 53 roots, **128 recursive nodes including one deleted node**; post metadata had `comment_count=127`. Again, count mismatch disappears when distinguishing live comments and tombstones.
- https://bugbounty.forum/post/dc61cf06-5458-495e-94d5-4afaf4979c92 returned `Coming back after 9 months: Shifting from recon to manual`, complete content, author odai `bfa3217e`, created 2026-05-25, reported zero comments.
- Historical UUID `8199d0df-b2df-481e-8f18-72b09ffcecc0` returned a genuine JSON 404 `Post not found`; do not replace this with an invented empty successful thread.

## Search behavior — important upstream quirks

`GET /posts?sort=new&page=1&page_size=3&search=xss&search_type=posts` returned 3 posts and `total=27`. Native post search covers content as well as titles; the first result was `Thoughts on the Current State of Intigriti Triage`, which mentions XSS in the body.

`GET /posts?sort=new&page=1&page_size=3&search=xss&search_type=comments` returned **49 matching comments**, not three. Changing to `page=2&page_size=3` returned the same comment IDs in the same order. Therefore the upstream comment search ignores post pagination arguments. Its `total=454` was the whole-site post total, **not a valid comment-match count**.

`search_type=all` returned the three post hits **and the same 49 comments**, with `total=27` corresponding to matching posts only. Do not combine this into a single trusted total. Fetch once per query/sort as needed, split and paginate comment matches locally with explicit scope/completeness, deduplicate by ID, and avoid repeatedly requesting successive upstream pages to retrieve the same comments. A returned set may still be subject to an unknown server-side cap; never promise exhaustive global comment search solely from the returned array.

Search-comment objects have `id,post_id,post_title,content,author,upvotes,downvotes,created_at`; they do not include the full parent/replies metadata. Retrieve the containing thread to establish context before interpreting a search hit as an answer.

## Profile pagination and counters

Profile `GET /users/221eccaa` returned a plain object with public author fields and concrete `post_count=2`, `comment_count=13`, `followers_count=74`; embedded authors often contain null counters. The backend public `earnings` field has no confirmed currency/unit meaning in this inspection and should not be used as a quality guarantee.

`GET /users/221eccaa/posts?page=2&page_size=1` returned deleted post `7c69dcf2-d1cb-4a84-8fc0-30ae995acad0` with title `[deleted]`. Native profile pagination changes records, but the profile live-post count can exclude tombstones, so it is unsafe as the definitive total for all returned profile-post records.

`GET /users/221eccaa/comments?page=2&page_size=2` returned two distinct later-page records `b5e428bd-bd09-4262-8549-27a0ca92a912` and `51ed9d3d-32ef-4e00-8b79-42f4ec023d0b`. Profile list endpoints have no response wrapper or total. A full page means another page is possible, not proven. A short page is a useful observed-end signal; exact has-more requires a bounded lookahead.

## Useful response fields

Post: `title,content,post_type,flair_id,image_url,media_urls,video_url,id,author,flair,poll_options,upvotes,downvotes,comment_count,created_at,updated_at,user_vote,user_poll_vote,is_deleted,deleted_by_mod,is_pinned,pinned_at,is_subscribed`. Null content must be handled for tombstones.

Comment: `content,id,post_id,author,parent_comment_id,upvotes,downvotes,depth,path,created_at,updated_at,replies,user_vote,is_deleted,deleted_by_mod`. Preserve tree relationships and deletion markers, then flatten only for bounded presentation. The frontend fetches the whole nested tree without comment-page or sort query parameters; no native comment sort was discovered. Any sorting in MCP should be explicitly local.

Flair: `id,label,color,description,created_at`. Available labels include AMA, Access Control, Auth Bypass, Business Logic, CSRF, Discussion, Guide, IDOR, Info Disclosure, Meme, Misc, News, Program, Question, RCE, Rant, SQLi, SSRF, Tool, XSS.

Public author normalization should keep the pseudonymous public `odai,nickname,karma,is_moderator,flairs` needed for citation/research. Internal UUID, avatar filename, and last-seen timestamp are not needed to establish an argument’s correctness. Author badges/earnings are source claims, not independent verification of advice.

## Errors, limits, and implementation consequences

One bounded validation call with `page_size=101` returned 422 and a structured validation error specifying maximum **100**. Validate bounds before requesting. No numeric read rate quota was published or measured. This research did not stress-test the service or intentionally induce 429. Successful responses did not expose a usable rate-quota header. The public frontend handles HTTP 429 with JSON `detail.message`, `detail.retry_after`, and `detail.action`, so honor both Retry-After headers and compatible JSON delay fields when present.

Recommended integration: anonymous read-only JSON client, strict origin and identifier validation, bounded timeouts/body sizes/retries, conservative serialized requests, short-lived memory cache optional, explicit fresh timestamps, full provenance, separate live/deleted comment counts, honest pagination/coverage, and protocol tests over actual stdio. No browser automation or disk mirror is required for the demonstrated public reads. This backend is application-internal and can change; fail with a meaningful upstream/schema error instead of silently inventing success.
