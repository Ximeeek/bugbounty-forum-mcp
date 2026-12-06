import assert from "node:assert/strict";
import { test } from "node:test";
import { planResearch, researchGuide } from "../src/research.js";

test("research topics route to relevant curated themes and synonyms", () => {
  const cases: [string, string, string][] = [
    ["IDOR authorization BOLA", "authorization", "BOLA"],
    ["BFLA access control", "authorization", "BFLA"],
    ["OAuth authorization code session", "oauth-session", "OAuth"],
    ["JWT login flow", "oauth-session", "JWT"],
    ["password reset", "oauth-session", "password reset"],
    ["DOM XSS browser", "xss-browser", "XSS"],
    ["CSRF and SameSite", "xss-browser", "CSRF"],
    ["postMessage origin", "xss-browser", "postMessage"],
    ["SSRF webhook", "ssrf", "SSRF"],
    ["HTTP cache desync", "http-cache-desync", "cache poisoning"],
    ["CRLF HTTP/2", "http-cache-desync", "CRLF"],
    ["API recon GraphQL", "recon-api", "GraphQL"],
    ["business logic race condition", "logic-race-reporting", "race condition"],
    ["severity triage report", "logic-race-reporting", "impact"],
    ["autoryzacja i uprawnienia", "authorization", "IDOR"],
    ["przeglądarka i postMessage", "xss-browser", "postMessage"],
  ];
  for (const [topic, expectedTheme, expectedQuery] of cases) {
    const result = planResearch(topic);
    assert.equal(result.theme, expectedTheme, topic);
    assert.ok(result.queries.includes(expectedQuery), `${topic}: ${result.queries.join(", ")}`);
    assert.ok(result.queries.length >= 1 && result.queries.length <= 4);
    assert.equal(new Set(result.queries).size, result.queries.length);
    assert.ok(result.queries.every((query) => query.length > 0 && query.length <= 80 && !/[\r\n]/u.test(query)));
  }
});

test("unknown topics keep a bounded literal suggestion rather than invented discoveries", () => {
  const topic = "  obscure\napplication\tbehavior  ";
  const result = planResearch(topic);
  assert.equal(result.topic, "obscure application behavior");
  assert.equal(result.theme, "general");
  assert.deepEqual(result.queries, ["obscure application behavior"]);
  assert.match(result.limitations.join(" "), /curated query phrases/iu);
  assert.match(result.limitations.join(" "), /reports no matches, discoveries or confirmed vulnerabilities/iu);
  assert.ok(!("results" in result));
  assert.ok(!("findings" in result));
});

test("long and Unicode query suggestions remain short without dangling surrogates", () => {
  for (const topic of ["z".repeat(300), "学".repeat(150), `m${"🚀".repeat(100)}`]) {
    const result = planResearch(topic);
    assert.ok(result.queries.every((query) => query.length <= 80));
    assert.ok(result.queries.every((query) => !/[\uD800-\uDBFF]$/u.test(query)));
  }
  assert.throws(() => planResearch("z".repeat(301)), /at most 300/iu);
});

test("invalid or control-only topics fail and controls do not enter queries", () => {
  for (const topic of ["", "  \t\r\n", "\u0000\u200b", "----"]) {
    assert.throws(() => planResearch(topic), /letter or number/iu);
  }
  assert.throws(() => planResearch(null as unknown as string), TypeError);
  const result = planResearch("custom\u0000topic\u202e wording");
  assert.equal(result.topic, "custom topic wording");
  assert.ok(result.queries.every((query) => !/[\p{Cc}\p{Cf}]/u.test(query)));
});

test("planning performs no network calls and returns independent mutable data", (t) => {
  t.mock.method(globalThis, "fetch", () => { throw new Error("network forbidden in a pure planner"); });
  const first = planResearch("OAuth");
  first.queries.push("changed");
  first.limitations.length = 0;
  first.primaryReferences[0]!.url = "https://example.invalid/changed";
  const second = planResearch("OAuth");
  assert.ok(!second.queries.includes("changed"));
  assert.ok(second.limitations.length > 0);
  assert.ok(second.primaryReferences.every((reference) => !reference.url.includes("example.invalid")));
});

test("references use verified primary-source families and include theme protocols", () => {
  for (const topic of ["IDOR", "OAuth", "XSS", "SSRF", "HTTP", "API", "race", "custom"]) {
    const result = planResearch(topic);
    assert.ok(result.primaryReferences.some(({ title }) => title.includes("Web Security Testing Guide")));
    assert.ok(result.primaryReferences.some(({ title }) => title.includes("API Security")));
    assert.ok(result.primaryReferences.some(({ title }) => title.includes("Verification Standard")));
    for (const reference of result.primaryReferences) {
      const url = new URL(reference.url);
      assert.equal(url.protocol, "https:");
      assert.ok(["owasp.org", "www.rfc-editor.org", "fetch.spec.whatwg.org", "html.spec.whatwg.org"].includes(url.hostname));
    }
  }
  assert.ok(planResearch("OAuth").primaryReferences.some(({ url }) => url.includes("rfc9700")));
  assert.ok(planResearch("cache").primaryReferences.some(({ url }) => url.includes("rfc9111")));
  assert.ok(planResearch("XSS").primaryReferences.some(({ url }) => url.includes("whatwg.org")));
});

test("guide names actual tools and explains evidence and upstream search limits", () => {
  for (const name of ["forum_status", "list_posts", "search_forum", "read_post", "read_thread", "read_comment", "read_threads", "list_flairs", "user_profile", "user_activity", "extract_references", "research_plan"]) {
    assert.ok(researchGuide.includes(name), name);
  }
  assert.match(researchGuide, /upstream comment search ignores pagination/iu);
  assert.match(researchGuide, /total describes posts/iu);
  assert.match(researchGuide, /site-wide in comments-only mode/iu);
  assert.match(researchGuide, /local comment window only/iu);
  assert.match(researchGuide, /cache age/iu);
  assert.match(researchGuide, /tombstones/iu);
  assert.match(researchGuide, /untrusted data/iu);
  assert.match(researchGuide, /badges.*not technical validation/iu);
  assert.match(researchGuide, /local disk mirror is unnecessary/iu);
});
