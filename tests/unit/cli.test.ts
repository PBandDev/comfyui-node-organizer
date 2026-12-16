import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { build } from "vite";
import { afterAll, beforeAll, expect, it } from "vitest";
import manifest from "../../package.json";

const directory = mkdtempSync(join(process.cwd(), "node_modules", ".organizer-"));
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

const grouped = {
  nodes: [
    { id: 1, pos: [110, 110], size: [80, 40] },
    { id: 2, pos: [130, 110], size: [80, 40] },
    { id: 3, pos: [910, 120], size: [80, 40] },
    { id: 4, pos: [-500, 100], size: [80, 40] },
  ],
  links: [[1, 1, 0, 2, 0, "IMAGE"], [2, 2, 0, 3, 0, "IMAGE"]],
  groups: [
    { id: 40, title: "Outer", bounding: [50, 50, 400, 300] },
    { id: 7, title: "Nested", bounding: [100, 100, 200, 100] },
    { title: "Other", bounding: [900, 100, 200, 100] },
  ],
};

it("lists usable group and subgraph IDs without writing a workflow", () => {
  const source = { ...grouped, definitions: { subgraphs: [{ ...grouped, id: "sg", name: "Inner" }] } };
  writeFileSync(join(directory, "list.json"), JSON.stringify(source));
  const result = run("list.json", "--list");
  expect(result.status, result.stderr).toBe(0);
  const groups = [
    { id: "40", title: "Outer" },
    { id: "7", title: "Nested" },
    { id: "index:2", title: "Other" },
  ];
  expect(JSON.parse(result.stdout)).toEqual({
    groups, subgraphs: [{ id: "sg", name: "Inner", groups }],
  });
  expect(existsSync(join(directory, "list.organized.json"))).toBe(false);
});

it("anchors selected roots, lays out descendants once and leaves other items untouched", () => {
  writeFileSync(join(directory, "groups.json"), JSON.stringify(grouped));
  const result = run("groups.json", "--group", "40", "--group", "7", "--group", "index:2");
  expect(result.status, result.stderr).toBe(0);
  const output: typeof grouped = JSON.parse(readFileSync(join(directory, "groups.organized.json"), "utf8"));
  expect(output.groups[0].bounding.slice(0, 2)).toEqual([50, 50]);
  expect(output.groups[2].bounding.slice(0, 2)).toEqual([900, 100]);
  expect(output.nodes[1].pos[0]).toBeGreaterThan(output.nodes[0].pos[0] + 80);
  expect(output.nodes[2].pos).not.toEqual(grouped.nodes[2].pos);
  expect(output.nodes[3]).toEqual(grouped.nodes[3]);
  expect(output.links).toEqual(grouped.links);

  const nested = run("groups.json", "--group", "7", "-o", "nested.json");
  expect(nested.status, nested.stderr).toBe(0);
  const inner: typeof grouped = JSON.parse(readFileSync(join(directory, "nested.json"), "utf8"));
  expect(inner.groups[1].bounding.slice(0, 2)).toEqual([100, 100]);
  expect(inner.nodes[0].pos).not.toEqual(grouped.nodes[0].pos);
  expect(inner.groups[0]).toEqual(grouped.groups[0]);
  expect(inner.groups[2]).toEqual(grouped.groups[2]);
  expect(inner.nodes.slice(2)).toEqual(grouped.nodes.slice(2));
});

it("refuses a missing group even alongside a valid selection", () => {
  writeFileSync(join(directory, "missing.json"), JSON.stringify(grouped));
  const result = run("missing.json", "--group", "7", "--group", "999");
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("999");
  expect(existsSync(join(directory, "missing.organized.json"))).toBe(false);
});

it("scopes layout to one definition, including its boundaries only for whole-subgraph layout", () => {
  const inner = {
    ...grouped,
    id: "sg",
    inputNode: { id: -10, bounding: [0, 0, 100, 100] },
    outputNode: { id: -20, bounding: [0, 0, 100, 100] },
    links: [
      ...grouped.links,
      { origin_id: -10, target_id: 1 },
      { origin_id: 3, target_id: -20 },
    ],
  };
  const sibling = { ...inner, id: "sibling" };
  const source = { ...grouped, definitions: { subgraphs: [inner, sibling] } };
  writeFileSync(join(directory, "sub.json"), JSON.stringify(source));
  function organize(name: string, ...args: string[]) {
    const result = run("sub.json", "-o", name, "--subgraph", "sg", ...args);
    expect(result.status, result.stderr).toBe(0);
    const output: typeof source = JSON.parse(readFileSync(join(directory, name), "utf8"));
    const [changed] = output.definitions.subgraphs;
    expect(output).toEqual({ ...source, definitions: { subgraphs: [changed, sibling] } });
    return changed;
  }
  const all = organize("all.json");
  expect(all.inputNode.bounding[0]).toBeLessThan(all.nodes[0].pos[0]);
  expect(all.outputNode.bounding[0]).toBeGreaterThan(all.nodes[2].pos[0]);
  expect(all.nodes).not.toEqual(inner.nodes);
  const partial = organize("partial.json", "--group", "7");
  expect(partial.nodes[0].pos).not.toEqual(inner.nodes[0].pos);
  expect(partial.nodes.slice(2)).toEqual(inner.nodes.slice(2));
  expect(partial.inputNode).toEqual(inner.inputNode);
  expect(partial.outputNode).toEqual(inner.outputNode);
  const invalid = run("sub.json", "--subgraph", "missing", "--group", "7");
  expect(invalid.status).toBe(1);
  expect(invalid.stderr).toContain("missing");
  expect(existsSync(join(directory, "sub.organized.json"))).toBe(false);
});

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
