import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { serverFor } from "../src/mcp.js";
import { fixture, lead } from "./fixture.js";

const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");
const pkg = JSON.parse(read("package.json"));
const repository = "https://github.com/mateustozoni/slash-swarm";
const website = "https://mateustozoni.github.io/slash-swarm/";
const download = `${repository}/releases/download/v${pkg.version}/slash-swarm-${pkg.version}.tgz`;
describe("public research preview", () => {
  it("keeps package metadata, license and server version in sync", async () => {
    const { s } = fixture();
    const mcp = serverFor(s, lead);
    expect(pkg.version).toMatch(/-research-preview\.\d+$/);
    expect(pkg.homepage).toBe(website);
    expect(pkg.repository.url).toContain(repository);
    expect(pkg.license).toBeTruthy();
    expect(read("LICENSE")).toContain("Mateus Tozoni");
    const client = new Client({ name: "package-verify", version: "1" });
    const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
    try {
      await mcp.connect(serverTransport);
      await client.connect(clientTransport);
      expect(client.getServerVersion()?.version).toBe(pkg.version);
    } finally {
      await client.close();
      await mcp.shutdown();
    }
  });
  it.each(["README.md", "README.en.md"])(
    "keeps %s concise and installs the published artifact",
    (path) => {
      const source = read(path);
      expect(source).toMatch(/research preview/i);
      expect(source).toContain(website);
      expect(source).toContain(download);
      expect(source).toContain("swarm demo");
      expect(source).toContain("LICENSE");
      expect(source.split(/\s+/).length).toBeLessThan(480);
      for (const [, target] of source.matchAll(/\]\((?!https?:|#)([^)#]+)/g))
        expect(read(target!)).toBeTruthy();
    },
  );
  it("serves a static public landing page below the project path, independent of the private viewer", () => {
    const page = read("docs/index.html");
    expect(page).toMatch(/research preview/i);
    expect(page).toContain(website);
    expect(page).toContain(repository);
    expect(page).toContain(download);
    expect(page).not.toMatch(/localhost|127\.0\.0\.1|SWARM_KEY|src="\//);
    for (const [, target] of page.matchAll(/(?:src|href)="(?!https?:|#|data:)([^"#?]+)/g)) {
      expect(read(`docs/${target}`)).toBeTruthy();
    }
    for (const [, id] of page.matchAll(/href="#([^"]+)"/g)) expect(page).toContain(`id="${id}"`);
    expect(read("docs/.nojekyll")).toBe("");
  });
});
