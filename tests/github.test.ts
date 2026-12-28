import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { repository } from "../scripts/github.ts";

function replies(t: TestContext, ...queue: (Response | Error)[]) {
  const sent: (string | undefined)[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    assert(init.signal, "Every request needs a time limit");
    sent.push(init.method);
    const reply = queue.shift();
    if (reply instanceof Error) throw reply;
    return reply;
  });
  return sent;
}

test("a read survives one outage or dropped connection", async (t) => {
  const outage = new Response("<html>\n502\n</html>", { status: 502 });
  const sent = replies(t, outage, Response.json([1]), new TypeError("fetch failed"), Response.json([2]));
  const api = repository("owner/bitdial", "token", 0);
  assert.deepEqual([await api("issues"), await api("issues")], [[1], [2]]);
  assert.deepEqual(sent, ["GET", "GET", "GET", "GET"]);
});

test("a write is sent once and reports the reason from GitHub", async (t) => {
  const denied = Response.json({ message: "Resource not accessible by integration" }, { status: 403 });
  const sent = replies(t, denied, new Response("", { status: 502 }), new TypeError("fetch failed"));
  const api = repository("owner/bitdial", "token", 0);
  await assert.rejects(api("pulls", "POST", {}), /POST pulls: 403 .*not accessible by integration/);
  await assert.rejects(api("pulls", "POST", {}), /POST pulls: 502/);
  await assert.rejects(api("pulls", "POST", {}), /fetch failed/);
  assert.equal(sent.length, 3);
});

test("a refused read fails immediately", async (t) => {
  const sent = replies(t, Response.json({ message: "Not Found" }, { status: 404 }));
  await assert.rejects(repository("owner/bitdial", "token", 0)("issues/9"), /404 .*Not Found/);
  assert.equal(sent.length, 1);
});
