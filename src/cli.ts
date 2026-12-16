import { readFileSync, writeFileSync } from "node:fs";
import { join, parse } from "node:path";
import { parseArgs } from "node:util";
import { organizeWorkflow } from "./workflow-json";

const usage = `Usage: comfyui-node-organizer <workflow.json> [-o <output.json>]

Organize a saved ComfyUI workflow. The original file is preserved.
  -o, --output <path>  Write a new file (default: <name>.organized.json)
  -h, --help           Show this help`;

function main(): void {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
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
  const { dir, name } = parse(input);
  const destination = values.output ?? join(dir, `${name}.organized.json`);
  const organized = organizeWorkflow(readFileSync(input, "utf8"));
  writeFileSync(destination, organized, { flag: "wx" });
  console.log(destination);
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
