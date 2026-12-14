import { describe, expect, it } from "vitest";
import { BUILTIN_SERVERS, lspLanguageId, pathToUri, resolveServers, serversFor, uriToPath } from "./servers";

describe("file URIs", () => {
  it("round-trips POSIX paths with special characters", () => {
    const p = "/home/me/my project/a#b?c%d/é.ts";
    const uri = pathToUri(p);
    expect(uri).toBe("file:///home/me/my%20project/a%23b%3Fc%25d/%C3%A9.ts");
    expect(uriToPath(uri, false)).toBe(p);
  });

  it("handles Windows drive and UNC paths", () => {
    expect(pathToUri("C:\\Users\\me\\a b.ts")).toBe("file:///C:/Users/me/a%20b.ts");
    expect(uriToPath("file:///c%3A/Users/me/a%20b.ts", true)).toBe("C:\\Users\\me\\a b.ts");
    expect(uriToPath("file:///C:/x.ts", true)).toBe("C:\\x.ts");
    expect(pathToUri("\\\\server\\share\\x.ts")).toBe("file://server/share/x.ts");
    expect(uriToPath("file://server/share/x.ts", true)).toBe("\\\\server\\share\\x.ts");
  });

  it("rejects other schemes", () => {
    expect(uriToPath("untitled:Untitled-1", false)).toBeNull();
    expect(uriToPath("file://remote/x", false)).toBeNull();
  });
});

describe("server definitions", () => {
  it("uses built-ins with no user config", () => {
    const r = resolveServers("");
    expect(r.errors).toEqual([]);
    expect(r.servers.length).toBe(BUILTIN_SERVERS.length);
    expect(serversFor(r.servers, "Python").map((s) => s.id)).toEqual(["pyright", "pylsp"]);
  });

  it("overrides, disables and adds servers", () => {
    const r = resolveServers(
      JSON.stringify({
        typescript: { command: "/opt/tsls" },
        pyright: { enabled: false },
        solargraph: { command: "solargraph", args: ["stdio"], languages: ["Ruby"] },
        bad: { languages: ["X"] },
        rel: { command: "./bin/server", languages: ["X"] },
      }),
    );
    const ts = r.servers.find((s) => s.id === "typescript")!;
    expect(ts.command).toBe("/opt/tsls");
    expect(ts.args).toEqual(["--stdio"]);
    expect(r.servers.some((s) => s.id === "pyright")).toBe(false);
    expect(serversFor(r.servers, "Ruby")[0]!.args).toEqual(["stdio"]);
    expect(r.errors).toHaveLength(2);
  });

  it("reports invalid JSON but keeps built-ins", () => {
    const r = resolveServers("{nope");
    expect(r.errors[0]).toMatch(/not valid JSON/);
    expect(r.servers.length).toBe(BUILTIN_SERVERS.length);
  });

  it("maps language ids", () => {
    expect(lspLanguageId("TSX")).toBe("typescriptreact");
    expect(lspLanguageId("C++")).toBe("cpp");
    expect(lspLanguageId("Some Lang")).toBe("somelang");
  });
});
