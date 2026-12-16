import { readFileSync, writeFileSync } from "node:fs";
import { join, parse } from "node:path";
import { parseArgs } from "node:util";
import { listTargets, organizeWorkflow } from "./workflow-json";

const usage = `Usage: comfyui-node-organizer <workflow.json> [options]

Organize a saved ComfyUI workflow. The original file is preserved.
      --list           Print available groups and subgraphs as JSON and exit
      --subgraph <id>  Work inside one subgraph definition
      --group <id>     Organize this group and its children (repeatable)
  -o, --output <path>  Write a new file (default: <name>.organized.json)
  -h, --help           Show this help`;

function main(): void {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      list: { type: "boolean" },
      group: { type: "string", multiple: true },
      subgraph: { type: "string", multiple: true },
      output: { type: "string", short: "o" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  if (positionals.length !== 1) throw new Error(usage);

  const [input] = positionals;
  const source = readFileSync(input, "utf8");
  if (values.list) {
    if (values.output !== undefined || values.group || values.subgraph) {
      throw new Error("Use --list on its own");
    }
    console.log(JSON.stringify(listTargets(source), null, 2));
    return;
  }
  const { dir, name } = parse(input);
  const destination = values.output ?? join(dir, `${name}.organized.json`);
  if (values.subgraph && values.subgraph.length > 1) {
    throw new Error("Specify only one --subgraph");
  }
  const organized = organizeWorkflow(source, values.group, values.subgraph?.[0]);
  writeFileSync(destination, organized, { flag: "wx" });
  console.log(destination);
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
