import {
  applyEdits,
  findNodeAtLocation as find,
  parseTree,
  type Edit,
  type Node,
  type ParseError,
} from "jsonc-parser";
import { inferGroupMembership, normalizeWorkflowGeometry } from "./core";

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

export function organizeWorkflow(source: string): string {
  const errors: ParseError[] = [];
  // A space keeps offsets aligned with the original file when it starts with a BOM.
  const root = parseTree(source.replace(/^\uFEFF/, " "), errors, { disallowComments: true });
  if (!root || errors.length) throw new Error("Invalid workflow JSON");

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

  // Group IDs are optional in saved workflows. Use local indices for layout.
  const groups = items(root, "groups").map((group, index) => {
    const bounds = coordinates(group, "bounding", 4);
    const [x, y, width, height] = bounds.map((part) => part.value);
    const title = String(find(group, ["title"])?.value ?? "");
    return { id: String(index), x, y, width, height, title, bounds };
  });
  const memberships = inferGroupMembership(nodes, groups);
  const layout = normalizeWorkflowGeometry({
    nodes,
    edges,
    groups: memberships.map(({ groupId, nodeIds, childGroupIds }) => ({
      id: groupId,
      title: groups[Number(groupId)].title,
      memberIds: nodeIds,
      childGroupIds,
    })),
  });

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
    replace(groups[Number(group.id)].bounds, [group.x, group.y, group.width, group.height]);
  }
  return applyEdits(source, edits);
}
