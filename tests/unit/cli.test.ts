import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "vite";
import { afterAll, beforeAll, expect, it } from "vitest";
import manifest from "../../package.json";

const directory = mkdtempSync(join(tmpdir(), "organizer-"));
const cli = join(directory, manifest.bin["comfyui-node-organizer"]);

beforeAll(async () => {
  writeFileSync(join(directory, "package.json"), JSON.stringify(manifest));
  await build({
    configFile: "vite.config.lib.ts",
    logLevel: "silent",
    build: { outDir: join(directory, "lib") },
  });
});

afterAll(() => rmSync(directory, { recursive: true, force: true }));

function run(...args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], { cwd: directory, encoding: "utf8" });
}

it("organizes a copy and preserves unrelated JSON, including large seeds", () => {
  const source = `{
    "nodes": [
      {"id":2,"pos":[20,30],"size":[120,80]},
      {"id":1,"pos":[40,30],"size":[120,80],"widgets_values":[18446744073709551615]}
    ],
    "links":[[1,1,0,2,0,"IMAGE"]],
    "groups":[{"title":"Pipeline","bounding":[0,0,300,200]}]
  }`;
  writeFileSync(join(directory, "my graph.json"), source);
  const result = run("my graph.json");
  expect(result.status, result.stderr).toBe(0);
  expect(readFileSync(join(directory, "my graph.json"), "utf8")).toBe(source);
  const output = readFileSync(join(directory, "my graph.organized.json"), "utf8");
  expect(output).toContain("18446744073709551615");
  const graph: { nodes: { pos: number[] }[]; groups: { bounding: number[] }[] } = JSON.parse(output);
  const [target, origin] = graph.nodes;
  const [left, , width] = graph.groups[0].bounding;
  expect(target.pos[0]).toBeGreaterThan(origin.pos[0] + 120);
  expect(left).toBeLessThan(origin.pos[0]);
  expect(left + width).toBeGreaterThan(target.pos[0] + 120);
});

it("honors an explicit destination and refuses to overwrite it", () => {
  const input = "legacy.json";
  const source = '{"nodes":[{"id":"a","pos":{"0":400,"1":300},"size":[90,80]}]}';
  writeFileSync(join(directory, input), source);
  const result = run(input, "-o", "result.json");
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout.trim()).toBe("result.json");
  const output = join(directory, "result.json");
  const organized = readFileSync(output, "utf8");
  expect(organized).toContain('"pos":{"0":');
  expect(organized).not.toBe(source);
  writeFileSync(output, "keep this file");
  const retry = run(input, "--output", "result.json");
  expect(retry.status).toBe(1);
  expect(retry.stderr).toMatch(/already exists/i);
  expect(readFileSync(output, "utf8")).toBe("keep this file");
});

it("accepts a UTF-8 BOM and object links without changing the file encoding", () => {
  const source = "\uFEFF" + JSON.stringify({
    nodes: [
      { id: 1, pos: [0, 0], size: [100, 60] },
      { id: 2, pos: [0, 0], size: [100, 60] },
    ],
    links: [{ origin_id: 2, target_id: 1 }],
  });
  writeFileSync(join(directory, "linked.json"), source);
  const result = run("linked.json");
  expect(result.status, result.stderr).toBe(0);
  const output = readFileSync(join(directory, "linked.organized.json"), "utf8");
  expect(output[0]).toBe("\uFEFF");
  const graph: { nodes: { pos: number[] }[] } = JSON.parse(output.slice(1));
  expect(graph.nodes[0].pos[0]).toBeGreaterThan(graph.nodes[1].pos[0]);
});

it("rejects API prompts without creating an output file", () => {
  writeFileSync(join(directory, "prompt.json"), '{"1":{"class_type":"SaveImage","inputs":{}}}');
  const result = run("prompt.json");
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("ComfyUI workflow");
  expect(existsSync(join(directory, "prompt.organized.json"))).toBe(false);
});
