const test = require("node:test");
const assert = require("node:assert/strict");
const { client } = require("../gui/api");
const context = require("../gui/context");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
function readModule(name) {
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "gui", `${name}.js`), "utf8"), {
    module,
    require: (id) => {
      assert.equal(id, "@opencode/ui");
      return {};
    },
  });
  return module.exports;
}
const { payload, fileUri } = readModule("composer");
const { buildRows, usage } = readModule("timeline");
const main = {
  id: "ses_main",
  projectID: "demo",
  location: { directory: "/fixture" },
  agent: "build",
  permissions: [
    { action: "*", resource: "*", effect: "ask" },
    { action: "edit", resource: "*", effect: "deny" },
  ],
};
const side = {
  ...main,
  id: "ses_side",
  metadata: { desktopSideChatParent: main.id, desktopSideChatID: "tab1" },
};
const child = { ...side, id: "ses_worker", parentID: side.id };
const nested = { ...child, id: "ses_nested", parentID: child.id };
const cases = [
  { id: main.id },
  { agent: "plan" },
  { parentID: "other" },
  { fork: {} },
  { metadata: {} },
  { permissions: [] },
  { permissions: main.permissions.toReversed() },
  { permissions: [main.permissions[0], { ...main.permissions[1], effect: "allow" }] },
  { projectID: "another" },
  { location: { directory: "/elsewhere" } },
];
test("ordered permissions, parent, project, location and tab must match", () => {
  context.checkLink(main, side, "tab1");
  for (const patch of cases)
    assert.throws(() => context.checkLink(main, { ...side, ...patch }, "tab1"));
  assert.throws(() => context.checkLink(main, side, "tab2"));
});
test("snapshot, changed records, compaction, no raw tool data in share/context", async () => {
  const m = [
    {
      id: "u",
      type: "user",
      text: "request data:foo;base64,PRIVATE",
      files: [{ name: "fixture.jpg", data: "PRIVATE" }],
    },
    {
      id: "a",
      type: "assistant",
      content: [
        { type: "text", text: "reply" },
        { type: "reasoning", text: "PRIVATE" },
        {
          type: "tool",
          name: "read",
          id: "id",
          state: { status: "completed", input: "PRIVATE", content: "PRIVATE" },
        },
      ],
    },
    { type: "shell", command: "PRIVATE" },
  ];
  const api = { messages: async () => m, all: async () => [], encode: encodeURIComponent };
  const snapshot = await context.overview(api, main);
  assert.match(JSON.stringify(snapshot.context), /fixture\.jpg/);
  assert.doesNotMatch(JSON.stringify(snapshot), /PRIVATE/);
  assert.doesNotMatch(context.share(m), /PRIVATE|Tool: read/);
  const delta = await context.overview(api, main, snapshot.cursor);
  assert.equal(delta.context.main.length, 0);
  m[1].content[0].text = "edited";
  assert.equal((await context.overview(api, main, delta.cursor)).context.main.length, 1);
  m.push({ id: "summary", type: "compaction", status: "completed", summary: "summary" });
  assert.equal((await context.overview(api, main, delta.cursor)).reset, true);
});
test("attachment names, escaped paths, prompt mention spans after Unicode, no traversal", () => {
  const body = payload(
    "Сверь 📎",
    [
      { type: "quote", text: "one\ntwo", comment: "Test" },
      { type: "file", value: "a #1.md", label: "файл" },
      { type: "agent", value: "explore", label: "explore" },
      { type: "skill", value: "test", label: "test" },
      { type: "session", value: "ses_other" },
      { type: "upload", value: "/folder/a ?.png", label: "a ?.png" },
    ],
    "/fixture",
    encodeURIComponent,
  );
  assert.match(body.text, /> one\n> two\nTest/);
  assert.match(body.text, /@session:ses_other/);
  assert.equal(body.files[0].uri, "file:///fixture/a%20%231.md");
  assert.equal(body.files[1].uri, "file:///folder/a%20%3F.png");
  for (const { mention } of [body.files[0], ...body.agents, ...body.skills])
    assert.equal(body.text.slice(mention.start, mention.end), mention.text);
  assert.throws(() => fileUri("../outside", "/demo", encodeURIComponent));
});
function make(handler) {
  const calls = [];
  const state = {
    parent: main.id,
    chat: { key: "tab1", id: side.id },
    server: "local",
    directory: "/fixture",
    live: true,
  };
  const server = {
    EncodeUri: encodeURIComponent,
    CanWrite: () => true,
    IsLive: () => true,
    RequestAsync: async (method, url, body, options) => {
      assert.equal(options.server, "local");
      calls.push({ method, url, body });
      const result = handler(method, url, state);
      const data =
        result || [main, side, child, nested].find((s) => "/api/session/" + s.id === url);
      return { ok: true, json: data?.cursor ? data : { data } };
    },
  };
  return { api: client(server, state, (s) => s.live), calls };
}
test("stop traverses workers bottom-up, excludes unrelated sessions, no resume", async () => {
  const { api, calls } = make((method, url) => {
    if (url.includes("?parentID="))
      return [child, nested, main]
        .filter((w) => url.includes(`parentID=${w.parentID}`))
        .concat([main]);
    if (url === "/api/session/active") return {};
  });
  await api.stop(side.id);
  const writes = calls.filter((c) => c.method === "POST");
  assert.deepEqual(
    writes.filter((c) => c.url.endsWith("/wait")).map((c) => c.url.split("/")[4]),
    [nested.id, child.id, side.id],
  );
  assert(!writes.some((c) => c.url.includes(main.id)));
  assert(
    writes.filter((c) => c.url.includes("/interrupt")).every((c) => c.url.endsWith("resume=false")),
  );
});
test("a worker moved under another root cannot be targeted", async () => {
  const { api, calls } = make((method, url) =>
    url.endsWith(child.id) ? { ...child, parentID: main.id } : null,
  );
  await assert.rejects(api.stop(child.id), /no longer linked/);
  assert(!calls.some((c) => c.method === "POST"));
});
test("route change while verifying prevents an action on either chat", async () => {
  const { api, calls } = make((method, url, state) => {
    state.live = false;
  });
  await assert.rejects(api.target(side.id), /unavailable/);
  assert.equal(calls.length, 1);
});
test("full transcript crosses pages, in order, and excludes no older visible text", async () => {
  const { api } = make((method, url) => {
    const page = Number(new URL("http://fixture" + url).searchParams.get("cursor") || 0);
    return {
      data: Array.from({ length: 100 }, (_, i) => ({
        id: 300 - 100 * page - i,
        type: "user",
        text: "row" + (300 - 100 * page - i),
      })),
      cursor: { next: page < 2 ? String(page + 1) : null },
    };
  });
  const history = await api.history(side.id);
  assert.equal(history.length, 300);
  assert.equal(history[0].text, "row1");
  assert.match(context.share(history), /row1\n\nuser: row2/);
});
test("turn speed uses provider time; usage includes workers and cache", () => {
  const tokens = { input: 100, output: 12, reasoning: 3, cache: { read: 5, write: 30 } };
  const messages = [
    { type: "user", id: "one", text: "hi", time: { created: 10 } },
    {
      type: "assistant",
      id: "two",
      model: { id: "a", providerID: "p" },
      content: [{ type: "text", text: "test" }],
      time: { firstToken: 600, streamed: 1100, completed: 1210 },
      tokens,
    },
  ];
  const rows = buildRows(messages);
  assert.equal(rows[1].stats.join("/"), "1.2 s/30.0 tok/s");
  const result = usage(
    { messages, side: { cost: 1 }, workers: [{ cost: 2 }] },
    { Get: () => ({ contextLimit: 1000 }) },
    { Number: String },
  );
  assert.equal(result.label, "15% · $3.00");
});
