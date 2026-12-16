import {
  applyEdits,
  findNodeAtLocation as find,
  parseTree,
  type Edit,
  type Node,
  type ParseError,
} from "jsonc-parser";
import {
  inferGroupMembership,
  normalizeWorkflowGeometry,
  type WorkflowGroup,
  type WorkflowNode,
  type WorkflowRect,
} from "./core";

interface Coordinate {
  offset: number;
  length: number;
  value: number;
}

function items(root: Node, key: string): Node[] {
  const field = find(root, [key]);
  if (!field && key !== "nodes") return [];
  if (field?.type !== "array") {
    throw new Error(`Expected a ComfyUI workflow with a ${key} array`);
  }
  return field.children ?? [];
}

function id(field: Node | undefined): string {
  if (field?.type !== "string" && field?.type !== "number") {
    throw new Error("Expected a node ID in the workflow");
  }
  return String(field.value);
}

// Older exports store coordinate pairs as objects with numeric keys.
function coordinates(item: Node, key: string, count: number): Coordinate[] {
  const field = find(item, [key]);
  return Array.from({ length: count }, (_, i) => {
    const component = field && find(field, [field.type === "array" ? i : String(i)]);
    if (component?.type !== "number" || !Number.isFinite(component.value)) {
      throw new Error(`Invalid workflow coordinate: ${key}[${i}]`);
    }
    const { offset, length } = component;
    return { offset, length, value: Number(component.value) };
  });
}

function parseWorkflow(source: string): Node {
  const errors: ParseError[] = [];
  // A space keeps offsets aligned with the original file when it starts with a BOM.
  const root = parseTree(source.replace(/^\uFEFF/, " "), errors, { disallowComments: true });
  if (!root || errors.length) throw new Error("Invalid workflow JSON");
  items(root, "nodes");
  return root;
}

function targets(root: Node, key: "groups" | "subgraphs") {
  const seen = new Set<string>();
  return items(root, key).map((node, index) => {
    const field = find(node, ["id"]);
    const target = field ? id(field) : `index:${index}`;
    if (!target || seen.has(target)) throw new Error(`Missing or duplicate ID in ${key}: ${target}`);
    seen.add(target);
    return { node, id: target };
  });
}

function subgraphs(root: Node) {
  const definitions = find(root, ["definitions"]);
  return definitions ? targets(definitions, "subgraphs") : [];
}

export function listTargets(source: string) {
  const root = parseWorkflow(source);
  const groups = (graph: Node) => targets(graph, "groups").map(({ node, id }) => ({
    id,
    title: String(find(node, ["title"])?.value ?? ""),
  }));
  return {
    groups: groups(root),
    subgraphs: subgraphs(root).map(({ node, id }) => ({
      id,
      name: String(find(node, ["name"])?.value ?? ""),
      groups: groups(node),
    })),
  };
}

type LayoutInput = Parameters<typeof normalizeWorkflowGeometry>[0];

function layoutSelection(
  input: LayoutInput,
  selected: string[],
  bounds: ReadonlyMap<string, WorkflowRect>,
) {
  if (!selected.length) return normalizeWorkflowGeometry(input);

  const requested = new Set(selected);
  for (const id of requested) {
    if (!bounds.has(id)) throw new Error(`Unknown group ID: ${id}`);
  }

  // Each selected root keeps its original anchor, even when a child is also selected.
  const parents = new Map<string, string>();
  for (const group of input.groups) {
    for (const child of group.childGroupIds) parents.set(child, group.id);
  }
  const subtrees = new Map<string, WorkflowGroup[]>();
  for (const group of input.groups) {
    const seen = new Set<string>();
    let current: string | undefined = group.id;
    let rootId: string | undefined;
    while (current !== undefined) {
      if (seen.has(current)) throw new Error("Ambiguous group hierarchy");
      seen.add(current);
      if (requested.has(current)) rootId = current;
      current = parents.get(current);
    }
    if (rootId === undefined) continue;
    const subtree = subtrees.get(rootId) ?? [];
    subtree.push(group);
    subtrees.set(rootId, subtree);
  }

  const nodes: WorkflowRect[] = [];
  const resized: WorkflowRect[] = [];
  for (const [id, subtree] of subtrees) {
    const members = new Set(subtree.flatMap((group) => group.memberIds));
    if (!members.size) continue;
    const layout = normalizeWorkflowGeometry({
      groups: subtree,
      nodes: input.nodes.filter((node) => members.has(node.id)),
      edges: input.edges.filter(({ source, target }) => members.has(source) && members.has(target)),
    });
    const root = layout.groups.find((group) => group.id === id);
    const anchor = bounds.get(id);
    if (!root || !anchor) throw new Error(`Could not lay out group: ${id}`);
    const translate = (rect: WorkflowRect) => ({
      ...rect,
      x: anchor.x + (rect.x - root.x),
      y: anchor.y + (rect.y - root.y),
    });
    nodes.push(...layout.nodes.map(translate));
    resized.push(...layout.groups.map(translate));
  }
  return { nodes, groups: resized };
}

export function organizeWorkflow(source: string, selected: string[] = [], subgraph?: string): string {
  let root = parseWorkflow(source);
  if (subgraph !== undefined) {
    const target = subgraphs(root).find(({ id }) => id === subgraph);
    if (!target) throw new Error(`Unknown subgraph ID: ${subgraph}`);
    root = target.node;
  }

  const positions = new Map<string, Coordinate[]>();
  const nodes = items(root, "nodes").map((node) => {
    const nodeId = id(find(node, ["id"]));
    if (positions.has(nodeId)) throw new Error(`Duplicate node ID: ${nodeId}`);
    const pos = coordinates(node, "pos", 2);
    positions.set(nodeId, pos);
    const [width, height] = coordinates(node, "size", 2);
    return {
      id: nodeId,
      x: pos[0].value,
      y: pos[1].value,
      width: width.value,
      height: height.value,
    };
  });
  const edges = items(root, "links").map((link) => ({
    source: id(find(link, [link.type === "array" ? 1 : "origin_id"])),
    target: id(find(link, [link.type === "array" ? 3 : "target_id"])),
  }));

  const groups = targets(root, "groups").map(({ node, id }) => {
    const bounds = coordinates(node, "bounding", 4);
    const [x, y, width, height] = bounds.map((part) => part.value);
    const title = String(find(node, ["title"])?.value ?? "");
    return { id, x, y, width, height, title, bounds };
  });
  const byId = new Map(groups.map((group) => [group.id, group]));
  const memberships = inferGroupMembership(nodes, groups);
  // Boundary nodes participate in layout but never belong to a group.
  const layoutNodes: WorkflowNode[] = [...nodes];
  if (subgraph !== undefined && !selected.length) {
    for (const key of ["inputNode", "outputNode"] as const) {
      const boundary = find(root, [key]);
      if (!boundary) continue;
      const nodeId = id(find(boundary, ["id"]));
      if (positions.has(nodeId)) throw new Error(`Duplicate node ID: ${nodeId}`);
      const bounds = coordinates(boundary, "bounding", 4);
      positions.set(nodeId, bounds.slice(0, 2));
      layoutNodes.push({
        id: nodeId,
        width: bounds[2].value,
        height: bounds[3].value,
        kind: key === "inputNode" ? "subgraph-input" : "subgraph-output",
      });
    }
  }
  const layout = layoutSelection({
    nodes: layoutNodes,
    edges,
    groups: memberships.map(({ groupId, nodeIds, childGroupIds }, index) => ({
      id: groupId,
      title: groups[index].title,
      memberIds: nodeIds,
      childGroupIds,
    })),
  }, selected, byId);

  // Replace only coordinate literals. Serializing the whole graph can round 64-bit seeds.
  const edits: Edit[] = [];
  function replace(parts: Coordinate[], values: number[]) {
    parts.forEach(({ offset, length, value }, i) => {
      if (!Number.isFinite(values[i])) throw new Error("Invalid layout coordinate");
      if (value !== values[i]) edits.push({ offset, length, content: String(values[i]) });
    });
  }
  for (const node of layout.nodes) {
    const pos = positions.get(node.id);
    if (pos) replace(pos, [node.x, node.y]);
  }
  for (const group of layout.groups) {
    const original = byId.get(group.id);
    if (original) replace(original.bounds, [group.x, group.y, group.width, group.height]);
  }
  return applyEdits(source, edits);
}
