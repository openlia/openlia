import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { SchemaService } from "../src/server/schemas/service";
import type {
  SchemaDoctorResult,
  SchemaListResult,
  SchemaResolveResult,
  SchemaTreeValidationResult,
  SchemaValidationResult,
} from "../src/shared/schemas";

const USAGE = `Usage: openlia-schema <command> [options]

Commands:
  resolve <document> [--json]                       Resolve the applicable schema for a document
  validate <document> [--json] [--require-schema]   Validate a single Markdown document
  validate --recursive [directory] [--json] [--require-schema]
                                                    Validate Markdown documents recursively
  list [directory] [--json]                         Inspect schema registries and bindings
  doctor [directory] [--json]                       Diagnose registries and compile bound schemas

Global options:
  --workspace-root <dir>   Override workspace root (default: OPENLIA_WORKSPACE_ROOT, /opt/data/workspace, or cwd)
  --json                   Emit machine-readable JSON only to stdout
  --help, -h               Show this help text

Exit codes:
  0  Operation succeeded (valid or unbound, unless --require-schema is set)
  1  Document validation violations (or unbound with --require-schema)
  2  Configuration, resolution, I/O, usage, or execution error
`;

interface ParsedArgs {
  command: string;
  positionals: string[];
  json: boolean;
  recursive: boolean;
  requireSchema: boolean;
  workspaceRoot?: string | undefined;
  help: boolean;
}

function parseCliArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  let json = false;
  let recursive = false;
  let requireSchema = false;
  let workspaceRoot: string | undefined;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (arg === "--json") {
      json = true;
    } else if (arg === "--recursive" || arg === "-r") {
      recursive = true;
    } else if (arg === "--require-schema") {
      requireSchema = true;
    } else if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--workspace-root") {
      const value = argv[++i];
      if (!value) {
        throw new Error("--workspace-root requires a directory path");
      }
      workspaceRoot = value;
    } else if (arg.startsWith("--workspace-root=")) {
      const value = arg.slice("--workspace-root=".length);
      if (!value) {
        throw new Error("--workspace-root requires a directory path");
      }
      workspaceRoot = value;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      positionals.push(arg);
    }
  }

  const command = positionals.shift() ?? "";
  return {
    command,
    positionals,
    json,
    recursive,
    requireSchema,
    workspaceRoot,
    help,
  };
}

function defaultWorkspaceRoot(explicit?: string): string {
  if (explicit) return resolve(explicit);
  if (process.env.OPENLIA_WORKSPACE_ROOT?.trim()) {
    return resolve(process.env.OPENLIA_WORKSPACE_ROOT.trim());
  }
  if (existsSync("/opt/data/workspace")) {
    return "/opt/data/workspace";
  }
  return process.cwd();
}

function printResolveText(result: SchemaResolveResult): void {
  if (result.status === "bound" && result.schema) {
    console.log(
      `${result.path}: bound -> ${result.schema.id} (${result.schema.path}) [registry: ${result.schema.registry}]`,
    );
    return;
  }
  if (result.status === "unbound") {
    console.log(`${result.path}: unbound (no schema applies)`);
    return;
  }
  console.error(
    `${result.path}: error [${result.error?.code ?? "unknown"}] ${result.error?.message ?? "Resolution failed"}`,
  );
}

function printValidationText(result: SchemaValidationResult): void {
  if (result.status === "valid") {
    console.log(
      `${result.path}: valid [${result.schema?.id ?? "schema"}] (${result.schema?.path ?? ""})`,
    );
    return;
  }
  if (result.status === "unbound") {
    console.log(`${result.path}: unbound (no schema applies)`);
    return;
  }
  if (result.status === "invalid") {
    console.log(
      `${result.path}: invalid [${result.schema?.id ?? "schema"}] (${result.violations.length} violation${result.violations.length === 1 ? "" : "s"})`,
    );
    for (const v of result.violations) {
      const loc = v.documentPath ? `${v.documentPath}: ` : "";
      console.log(`  - ${loc}${v.message} [${v.keyword}] (${v.schemaPath})`);
      if (v.hint) {
        console.log(`    hint: ${v.hint}`);
      }
    }
    return;
  }
  console.error(
    `${result.path}: error [${result.error?.code ?? "unknown"}] ${result.error?.message ?? "Validation error"}`,
  );
  if (result.error?.details) {
    for (const line of result.error.details) {
      console.error(`  ${line}`);
    }
  }
}

function printTreeValidationText(result: SchemaTreeValidationResult): void {
  if (result.error) {
    console.error(
      `${result.directory || "."}: error [${result.error.code}] ${result.error.message}`,
    );
    return;
  }
  for (const item of result.results) {
    printValidationText(item);
  }
  const { total, valid, invalid, unbound, error } = result.summary;
  console.log(
    `Summary (${result.directory || "."}): ${total} documents (${valid} valid, ${invalid} invalid, ${unbound} unbound, ${error} error)${result.truncated ? " [truncated]" : ""}`,
  );
}

function printListText(result: SchemaListResult): void {
  if (result.error) {
    console.error(
      `${result.directory || "."}: error [${result.error.code}] ${result.error.message}`,
    );
    return;
  }
  if (result.registries.length === 0) {
    console.log(
      `${result.directory || "."}: no .openlia/schemas.toml registries found`,
    );
    return;
  }
  for (const reg of result.registries) {
    if (reg.status === "error") {
      console.error(
        `${reg.registry}: error [${reg.error?.code ?? "invalid_registry"}] ${reg.error?.message ?? "Invalid registry"}`,
      );
      continue;
    }
    console.log(`${reg.registry} (version ${reg.version ?? 1}):`);
    if (reg.bindings.length === 0) {
      console.log("  (no bindings)");
      continue;
    }
    for (const b of reg.bindings) {
      console.log(
        `  - ${b.id}: ${b.schemaPath} [match: ${b.match.join(", ")}]`,
      );
    }
  }
}

function printDoctorText(result: SchemaDoctorResult): void {
  if (result.error) {
    console.error(
      `${result.directory || "."}: error [${result.error.code}] ${result.error.message}`,
    );
    return;
  }
  if (result.registries.length === 0) {
    console.log(
      `${result.directory || "."}: ok (no .openlia/schemas.toml registries found)`,
    );
    return;
  }
  for (const reg of result.registries) {
    if (reg.status === "error" && reg.error) {
      console.error(
        `${reg.registry}: error [${reg.error.code}] ${reg.error.message}`,
      );
      continue;
    }
    console.log(`${reg.registry}: ${reg.status}`);
    for (const b of reg.bindings) {
      if (b.status === "ok") {
        console.log(`  - ${b.id} (${b.schemaPath}): ok`);
      } else {
        console.error(
          `  - ${b.id} (${b.schemaPath}): error [${b.error?.code ?? "invalid_schema"}] ${b.error?.message ?? "Schema error"}`,
        );
      }
    }
  }
}

function emitError(jsonMode: boolean, code: string, message: string): number {
  if (jsonMode) {
    console.log(
      JSON.stringify(
        {
          status: "error",
          error: { code, message },
        },
        null,
        2,
      ),
    );
  } else {
    console.error(`error: ${message}`);
  }
  return 2;
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const rawJsonFlag = argv.includes("--json");
  let parsed: ParsedArgs;
  try {
    parsed = parseCliArgs(argv);
  } catch (err) {
    return emitError(
      rawJsonFlag,
      "invalid_arguments",
      err instanceof Error ? err.message : String(err),
    );
  }

  if (parsed.help || !parsed.command) {
    console.log(USAGE.trimEnd());
    return parsed.help ? 0 : 2;
  }

  const workspaceRoot = defaultWorkspaceRoot(parsed.workspaceRoot);
  const service = new SchemaService({ workspaceRoot });
  const cwd = process.cwd();

  if (parsed.command === "resolve") {
    const target = parsed.positionals[0];
    if (!target || parsed.positionals.length > 1) {
      return emitError(
        parsed.json,
        "invalid_arguments",
        "resolve requires exactly one <document> argument.",
      );
    }
    const result = service.resolve(target, { allowAbsolute: true, cwd });
    if (parsed.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      printResolveText(result);
    }
    return result.status === "error" ? 2 : 0;
  }

  if (parsed.command === "validate") {
    if (parsed.recursive) {
      if (parsed.positionals.length > 1) {
        return emitError(
          parsed.json,
          "invalid_arguments",
          "validate --recursive accepts at most one [directory] argument.",
        );
      }
      const dir = parsed.positionals[0] ?? "";
      const result = await service.validateTree(dir, {
        allowAbsolute: true,
        cwd,
      });
      if (parsed.json) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        printTreeValidationText(result);
      }
      if (result.error || result.summary.error > 0) return 2;
      if (result.summary.invalid > 0) return 1;
      if (parsed.requireSchema && result.summary.unbound > 0) return 1;
      return 0;
    }

    const target = parsed.positionals[0];
    if (!target || parsed.positionals.length > 1) {
      return emitError(
        parsed.json,
        "invalid_arguments",
        "validate requires one <document> argument (or pass --recursive [directory]).",
      );
    }
    const result = await service.validateDocument(target, {
      allowAbsolute: true,
      cwd,
    });
    if (parsed.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      printValidationText(result);
    }
    if (result.status === "error") return 2;
    if (result.status === "invalid") return 1;
    if (parsed.requireSchema && result.status === "unbound") return 1;
    return 0;
  }

  if (parsed.command === "list") {
    if (parsed.positionals.length > 1) {
      return emitError(
        parsed.json,
        "invalid_arguments",
        "list accepts at most one [directory] argument.",
      );
    }
    const dir = parsed.positionals[0] ?? "";
    const result = service.list(dir, { allowAbsolute: true, cwd });
    if (parsed.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      printListText(result);
    }
    return result.status === "error" ? 2 : 0;
  }

  if (parsed.command === "doctor") {
    if (parsed.positionals.length > 1) {
      return emitError(
        parsed.json,
        "invalid_arguments",
        "doctor accepts at most one [directory] argument.",
      );
    }
    const dir = parsed.positionals[0] ?? "";
    const result = await service.doctor(dir, { allowAbsolute: true, cwd });
    if (parsed.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      printDoctorText(result);
    }
    return result.status === "error" ? 2 : 0;
  }

  return emitError(
    parsed.json,
    "invalid_arguments",
    `Unknown command: ${parsed.command}`,
  );
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    const jsonMode = process.argv.includes("--json");
    process.exitCode = emitError(
      jsonMode,
      "internal_error",
      err instanceof Error ? err.message : String(err),
    );
  });
