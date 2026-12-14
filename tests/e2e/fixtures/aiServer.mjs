/**
 * A local HTTP server speaking the OpenAI chat-completions (SSE) and
 * Ollama (NDJSON) formats, for end-to-end tests of the AI assistant. It
 * records every request so tests can check exactly what Saras sent.
 *
 * Replies depend on the last user message:
 *   contains "refactor" -> a code block replacing the selection
 *   contains "slow"     -> many small chunks, slowly (for Stop)
 *   contains "mermaid"  -> a Mermaid code block
 *   otherwise           -> "Hello from the test model."
 */
import { createServer } from "node:http";

export function startAiServer() {
  const requests = [];
  const handler = (req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const json = body ? JSON.parse(body) : null;
      requests.push({ method: req.method, url: req.url, headers: req.headers, body: json });
      if (req.method === "GET" && req.url.endsWith("/models")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "test-model" }, { id: "other-model" }] }));
        return;
      }
      if (req.method === "GET" && req.url === "/api/tags") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ models: [{ name: "local-model:1b" }] }));
        return;
      }
      const messages = json?.messages ?? [];
      const last = String(messages[messages.length - 1]?.content ?? "").toLowerCase();
      let chunks;
      let pause = 15;
      if (last.includes("refactor")) chunks = ["Here is the refactored code:\n\n", "```javascript\nconst total = ", "items.length;\n```\n", "It uses the length directly."];
      else if (last.includes("mermaid")) chunks = ["```mermaid\ngraph TD\n  A[Start] --> B[End]\n```\n"];
      else if (last.includes("slow")) {
        chunks = Array.from({ length: 200 }, (_, i) => `word${i} `);
        pause = 100;
      } else chunks = ["Hello ", "from the ", "test model."];
      const ollama = req.url === "/api/chat";
      res.writeHead(200, { "content-type": ollama ? "application/x-ndjson" : "text/event-stream" });
      let i = 0;
      const tick = () => {
        if (res.destroyed) return;
        if (i < chunks.length) {
          const c = chunks[i++];
          res.write(ollama ? JSON.stringify({ message: { role: "assistant", content: c }, done: false }) + "\n" : `data: ${JSON.stringify({ choices: [{ delta: { content: c }, finish_reason: null }] })}\n\n`);
          setTimeout(tick, pause);
          return;
        }
        if (ollama) res.end(JSON.stringify({ message: { content: "" }, done: true, done_reason: "stop", prompt_eval_count: 12, eval_count: chunks.length }) + "\n");
        else res.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 12, completion_tokens: chunks.length } })}\n\ndata: [DONE]\n\n`);
      };
      tick();
    });
  };
  // The same handler also listens on 127.0.0.2, which Saras does not treat
  // as local, so tests can exercise the consent prompt without a network.
  const local = createServer(handler);
  const remote = createServer(handler);
  return new Promise((resolve) => {
    local.listen(0, "127.0.0.1", () => {
      const port = local.address().port;
      remote.listen(port, "127.0.0.2", () => {
        resolve({
          port,
          requests,
          close: () => Promise.all([new Promise((r) => local.close(r)), new Promise((r) => remote.close(r))]),
        });
      });
    });
  });
}
