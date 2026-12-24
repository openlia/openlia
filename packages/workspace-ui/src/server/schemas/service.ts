import {
  type Dirent,
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
} from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import type {
  SchemaDoctorBindingCheck,
  SchemaDoctorRegistryCheck,
  SchemaDoctorResult,
  SchemaListResult,
  SchemaRegistryListEntry,
  SchemaResolveResult,
  SchemaStatus,
  SchemaTreeValidationResult,
  SchemaValidationResult,
} from "../../shared/schemas";
import {
  DEFAULT_MAX_EDITABLE_BYTES,
  PROTECTED_DIRECTORY_NAMES,
} from "../workspace";
import {
  DEFAULT_MAX_SCHEMA_BYTES,
  loadRegistryAtProjectDir,
  OPENLIA_CONFIG_DIR,
  resolveSafeWorkspacePath,
  resolveSchemaFileInsideConfigDir,
  resolveSchemaForDocument,
  SCHEMA_REGISTRY_FILENAME,
} from "./resolver";
import {
  DEFAULT_VALIDATOR_TIMEOUT_MS,
  runSchematterValidation,
  verifySchemaCompiles,
} from "./validator";

export const DEFAULT_MAX_TREE_DOCUMENTS = 500;
export const DEFAULT_MAX_TREE_WALK_ENTRIES = 10_000;
export const DEFAULT_VALIDATION_CONCURRENCY = 4;

export interface SchemaServiceOptions {
  workspaceRoot: string;
  schematterBinary?: string | undefined;
  timeoutMs?: number | undefined;
  maxDocumentBytes?: number | undefined;
  maxSchemaBytes?: number | undefined;
  maxTreeDocuments?: number | undefined;
  maxTreeWalkEntries?: number | undefined;
  concurrency?: number | undefined;
}

class ConcurrencyLimiter {
  private active = 0;
  private readonly queue: Array<() => void> = [];

  constructor(private readonly maxConcurrent: number) {}

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.maxConcurrent) {
      await new Promise<void>((resolveWait) => this.queue.push(resolveWait));
    }
    this.active++;
    try {
      return await task();
    } finally {
      this.active--;
      const next = this.queue.shift();
      next?.();
    }
  }
}

function isMarkdownFilename(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.endsWith(".md") || lower.endsWith(".markdown");
}

function aggregateStatus(summary: {
  valid: number;
  invalid: number;
  unbound: number;
  error: number;
}): SchemaStatus {
  if (summary.error > 0) return "error";
  if (summary.invalid > 0) return "invalid";
  if (summary.valid > 0) return "valid";
  return "unbound";
}

export class SchemaService {
  readonly workspaceRoot: string;
  private readonly binary?: string | undefined;
  private readonly timeoutMs: number;
  private readonly maxDocumentBytes: number;
  private readonly maxSchemaBytes: number;
  private readonly maxTreeDocuments: number;
  private readonly maxTreeWalkEntries: number;
  private readonly limiter: ConcurrencyLimiter;

  constructor(options: SchemaServiceOptions) {
    this.workspaceRoot = resolve(options.workspaceRoot);
    this.binary = options.schematterBinary;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_VALIDATOR_TIMEOUT_MS;
    this.maxDocumentBytes =
      options.maxDocumentBytes ?? DEFAULT_MAX_EDITABLE_BYTES;
    this.maxSchemaBytes = options.maxSchemaBytes ?? DEFAULT_MAX_SCHEMA_BYTES;
    this.maxTreeDocuments =
      options.maxTreeDocuments ?? DEFAULT_MAX_TREE_DOCUMENTS;
    this.maxTreeWalkEntries =
      options.maxTreeWalkEntries ?? DEFAULT_MAX_TREE_WALK_ENTRIES;
    this.limiter = new ConcurrencyLimiter(
      Math.max(1, options.concurrency ?? DEFAULT_VALIDATION_CONCURRENCY),
    );
  }

  resolve(
    rawPath: string,
    options?: { allowAbsolute?: boolean | undefined; cwd?: string | undefined },
  ): SchemaResolveResult {
    return resolveSchemaForDocument(this.workspaceRoot, rawPath, {
      allowAbsolute: options?.allowAbsolute,
      cwd: options?.cwd,
      maxSchemaBytes: this.maxSchemaBytes,
    }).result;
  }

  async validateDocument(
    rawPath: string,
    options?: {
      content?: string | undefined;
      allowAbsolute?: boolean | undefined;
      cwd?: string | undefined;
    },
  ): Promise<SchemaValidationResult> {
    const isBuffer = typeof options?.content === "string";
    const source: "saved" | "buffer" = isBuffer ? "buffer" : "saved";

    const safeTarget = resolveSafeWorkspacePath(this.workspaceRoot, rawPath, {
      allowAbsolute: options?.allowAbsolute,
      cwd: options?.cwd,
      allowMissing: isBuffer,
    });
    if (!safeTarget.ok) {
      return {
        path: rawPath,
        status: "error",
        source,
        violations: [],
        error: safeTarget.error,
      };
    }

    if (safeTarget.exists && safeTarget.isDirectory) {
      return {
        path: safeTarget.relativePath,
        status: "error",
        source,
        violations: [],
        error: {
          code: "not_file",
          message: `Target "${safeTarget.relativePath}" is a directory, not a document.`,
        },
      };
    }

    if (!isBuffer && !safeTarget.isFile) {
      return {
        path: safeTarget.relativePath,
        status: "error",
        source,
        violations: [],
        error: {
          code: "not_file",
          message: `Target "${safeTarget.relativePath}" is not a regular file.`,
        },
      };
    }

    let documentBytes: Uint8Array;
    if (isBuffer) {
      documentBytes = new TextEncoder().encode(options.content);
      if (documentBytes.byteLength > this.maxDocumentBytes) {
        return {
          path: safeTarget.relativePath,
          status: "error",
          source,
          violations: [],
          error: {
            code: "file_too_large",
            message: `Document exceeds maximum validation size (${this.maxDocumentBytes} bytes).`,
          },
        };
      }
    } else {
      if (safeTarget.size > this.maxDocumentBytes) {
        return {
          path: safeTarget.relativePath,
          status: "error",
          source,
          violations: [],
          error: {
            code: "file_too_large",
            message: `Document "${safeTarget.relativePath}" exceeds maximum validation size (${this.maxDocumentBytes} bytes).`,
          },
        };
      }
      try {
        documentBytes = readFileSync(safeTarget.absolutePath);
      } catch (err) {
        return {
          path: safeTarget.relativePath,
          status: "error",
          source,
          violations: [],
          error: {
            code: "not_found",
            message: `Failed to read "${safeTarget.relativePath}": ${err instanceof Error ? err.message : String(err)}`,
          },
        };
      }
    }

    const resolved = resolveSchemaForDocument(
      this.workspaceRoot,
      safeTarget.relativePath,
      {
        maxSchemaBytes: this.maxSchemaBytes,
      },
    );

    if (resolved.result.status === "unbound") {
      return {
        path: safeTarget.relativePath,
        status: "unbound",
        source,
        violations: [],
      };
    }

    if (
      resolved.result.status === "error" ||
      !resolved.result.schema ||
      !resolved.schemaBytes
    ) {
      return {
        path: safeTarget.relativePath,
        status: "error",
        source,
        ...(resolved.result.schema ? { schema: resolved.result.schema } : {}),
        violations: [],
        error: resolved.result.error ?? {
          code: "invalid_schema",
          message: "Schema resolution failed.",
        },
      };
    }

    const schemaRef = resolved.result.schema;
    const schemaBytes = resolved.schemaBytes;
    const outcome = await this.limiter.run(() =>
      runSchematterValidation({
        schemaBytes,
        documentBytes,
        schemaLabel: schemaRef.path,
        binary: this.binary,
        timeoutMs: this.timeoutMs,
        maxDocumentBytes: this.maxDocumentBytes,
        maxSchemaBytes: this.maxSchemaBytes,
      }),
    );

    if (outcome.status === "valid") {
      return {
        path: safeTarget.relativePath,
        status: "valid",
        source,
        schema: schemaRef,
        violations: [],
      };
    }

    if (outcome.status === "invalid") {
      return {
        path: safeTarget.relativePath,
        status: "invalid",
        source,
        schema: schemaRef,
        violations: outcome.violations,
      };
    }

    return {
      path: safeTarget.relativePath,
      status: "error",
      source,
      schema: schemaRef,
      violations: [],
      error: outcome.error,
    };
  }

  async validateTree(
    rawDirectory = "",
    options?: {
      allowAbsolute?: boolean | undefined;
      cwd?: string | undefined;
      maxFiles?: number | undefined;
    },
  ): Promise<SchemaTreeValidationResult> {
    const safeDir = resolveSafeWorkspacePath(this.workspaceRoot, rawDirectory, {
      allowEmpty: true,
      allowAbsolute: options?.allowAbsolute,
      cwd: options?.cwd,
      allowMissing: false,
    });
    if (!safeDir.ok) {
      return {
        directory: rawDirectory,
        status: "error",
        summary: { total: 0, valid: 0, invalid: 0, unbound: 0, error: 0 },
        truncated: false,
        results: [],
        error: safeDir.error,
      };
    }
    if (!safeDir.isDirectory) {
      return {
        directory: safeDir.relativePath,
        status: "error",
        summary: { total: 0, valid: 0, invalid: 0, unbound: 0, error: 0 },
        truncated: false,
        results: [],
        error: {
          code: "not_directory",
          message: `Target "${safeDir.relativePath}" is not a directory.`,
        },
      };
    }

    const maxFiles = Math.min(
      options?.maxFiles ?? this.maxTreeDocuments,
      this.maxTreeDocuments,
    );
    const documents: string[] = [];
    let visitedEntries = 0;
    let truncated = false;

    const walk = (dirAbs: string) => {
      if (truncated) return;
      let entries: Dirent[];
      try {
        entries = readdirSync(dirAbs, { withFileTypes: true });
      } catch {
        return;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));

      for (const entry of entries) {
        if (truncated) return;
        visitedEntries++;
        if (visitedEntries > this.maxTreeWalkEntries) {
          truncated = true;
          return;
        }
        const name = entry.name;
        const lower = name.toLowerCase();
        if (
          name === OPENLIA_CONFIG_DIR ||
          name.startsWith(".openlia-tmp-") ||
          PROTECTED_DIRECTORY_NAMES.has(lower)
        ) {
          continue;
        }

        const fullPath = join(dirAbs, name);
        let stat: ReturnType<typeof lstatSync>;
        try {
          stat = lstatSync(fullPath);
        } catch {
          continue;
        }
        if (stat.isSymbolicLink()) continue;

        if (stat.isDirectory()) {
          walk(fullPath);
        } else if (stat.isFile() && isMarkdownFilename(name)) {
          if (documents.length >= maxFiles) {
            truncated = true;
            return;
          }
          const relPath = relative(this.workspaceRoot, fullPath)
            .split(sep)
            .join("/");
          documents.push(relPath);
        }
      }
    };

    walk(safeDir.absolutePath);
    documents.sort();

    const results = await Promise.all(
      documents.map((docPath) => this.validateDocument(docPath)),
    );

    const summary = {
      total: results.length,
      valid: 0,
      invalid: 0,
      unbound: 0,
      error: 0,
    };
    for (const item of results) {
      summary[item.status]++;
    }

    return {
      directory: safeDir.relativePath,
      status: aggregateStatus(summary),
      summary,
      truncated,
      results,
    };
  }

  private collectRegistryProjectDirs(
    dirRelative: string,
    dirAbsolute: string,
  ): { projectDirs: string[]; truncated: boolean } {
    const seen = new Set<string>();
    const projectDirs: string[] = [];

    // Include nearest ancestor registry governing dirRelative (if outside dirRelative).
    const parts = dirRelative ? dirRelative.split("/") : [];
    for (let depth = parts.length; depth >= 0; depth--) {
      const candidate = parts.slice(0, depth).join("/");
      const candidateAbs = candidate
        ? join(this.workspaceRoot, candidate)
        : this.workspaceRoot;
      const openliaPath = join(candidateAbs, OPENLIA_CONFIG_DIR);
      if (existsSync(openliaPath)) {
        const regPath = join(openliaPath, SCHEMA_REGISTRY_FILENAME);
        let hasConfig = false;
        try {
          const stat = lstatSync(openliaPath);
          hasConfig =
            stat.isSymbolicLink() || !stat.isDirectory() || existsSync(regPath);
        } catch {
          hasConfig = false;
        }
        if (hasConfig) {
          seen.add(candidate);
          projectDirs.push(candidate);
          break;
        }
      }
    }

    // Walk subdirectories inside dirAbsolute to find nested project registries.
    let visited = 0;
    let truncated = false;
    const walk = (currentAbs: string) => {
      if (truncated) return;
      let entries: Dirent[];
      try {
        entries = readdirSync(currentAbs, { withFileTypes: true });
      } catch {
        return;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));

      for (const entry of entries) {
        if (truncated) return;
        visited++;
        if (visited > this.maxTreeWalkEntries) {
          truncated = true;
          return;
        }
        const name = entry.name;
        const lower = name.toLowerCase();
        if (
          name.startsWith(".openlia-tmp-") ||
          PROTECTED_DIRECTORY_NAMES.has(lower)
        ) {
          continue;
        }
        const fullPath = join(currentAbs, name);
        let stat: ReturnType<typeof lstatSync>;
        try {
          stat = lstatSync(fullPath);
        } catch {
          continue;
        }
        if (name === OPENLIA_CONFIG_DIR) {
          const projectRel =
            currentAbs === this.workspaceRoot
              ? ""
              : relative(this.workspaceRoot, currentAbs).split(sep).join("/");
          const hasRegistryOrProblem =
            stat.isSymbolicLink() ||
            !stat.isDirectory() ||
            existsSync(join(fullPath, SCHEMA_REGISTRY_FILENAME));
          if (hasRegistryOrProblem && !seen.has(projectRel)) {
            seen.add(projectRel);
            projectDirs.push(projectRel);
          }
          continue;
        }
        if (!stat.isSymbolicLink() && stat.isDirectory()) {
          walk(fullPath);
        }
      }
    };

    walk(dirAbsolute);
    projectDirs.sort();
    return { projectDirs, truncated };
  }

  list(
    rawDirectory = "",
    options?: { allowAbsolute?: boolean | undefined; cwd?: string | undefined },
  ): SchemaListResult {
    const safeDir = resolveSafeWorkspacePath(this.workspaceRoot, rawDirectory, {
      allowEmpty: true,
      allowAbsolute: options?.allowAbsolute,
      cwd: options?.cwd,
      allowMissing: false,
    });
    if (!safeDir.ok) {
      return {
        directory: rawDirectory,
        status: "error",
        registries: [],
        truncated: false,
        error: safeDir.error,
      };
    }
    if (!safeDir.isDirectory) {
      return {
        directory: safeDir.relativePath,
        status: "error",
        registries: [],
        truncated: false,
        error: {
          code: "not_directory",
          message: `Target "${safeDir.relativePath}" is not a directory.`,
        },
      };
    }

    const { projectDirs, truncated } = this.collectRegistryProjectDirs(
      safeDir.relativePath,
      safeDir.absolutePath,
    );

    const registries: SchemaRegistryListEntry[] = [];
    let hasError = false;

    for (const projectRoot of projectDirs) {
      const loaded = loadRegistryAtProjectDir(this.workspaceRoot, projectRoot);
      if (!loaded.found) continue;
      if (!loaded.ok) {
        hasError = true;
        registries.push({
          registry: loaded.registryRelPath,
          projectRoot,
          status: "error",
          bindings: [],
          error: loaded.error,
        });
        continue;
      }
      registries.push({
        registry: loaded.registryRelPath,
        projectRoot,
        status: "ok",
        version: loaded.registry.version,
        bindings: loaded.registry.bindings.map((binding) => ({
          id: binding.id,
          match: binding.match,
          schema: binding.schema,
          schemaPath: projectRoot
            ? `${projectRoot}/${OPENLIA_CONFIG_DIR}/${binding.schema}`
            : `${OPENLIA_CONFIG_DIR}/${binding.schema}`,
        })),
      });
    }

    return {
      directory: safeDir.relativePath,
      status: hasError ? "error" : "ok",
      registries,
      truncated,
    };
  }

  async doctor(
    rawDirectory = "",
    options?: { allowAbsolute?: boolean | undefined; cwd?: string | undefined },
  ): Promise<SchemaDoctorResult> {
    const listed = this.list(rawDirectory, options);
    if (listed.error) {
      return {
        directory: listed.directory,
        status: "error",
        registries: [],
        truncated: listed.truncated,
        error: listed.error,
      };
    }

    const registryChecks: SchemaDoctorRegistryCheck[] = [];
    let hasError = false;

    for (const reg of listed.registries) {
      if (reg.status === "error") {
        hasError = true;
        registryChecks.push({
          registry: reg.registry,
          projectRoot: reg.projectRoot,
          status: "error",
          bindings: [],
          error: reg.error,
        });
        continue;
      }

      const bindingChecks: SchemaDoctorBindingCheck[] = await Promise.all(
        reg.bindings.map(async (binding): Promise<SchemaDoctorBindingCheck> => {
          const schemaFile = resolveSchemaFileInsideConfigDir(
            this.workspaceRoot,
            reg.projectRoot,
            binding.schema,
            this.maxSchemaBytes,
          );
          if (!schemaFile.ok) {
            return {
              id: binding.id,
              schemaPath: binding.schemaPath,
              status: "error",
              error: schemaFile.error,
            };
          }
          const compiled = await this.limiter.run(() =>
            verifySchemaCompiles({
              schemaBytes: schemaFile.bytes,
              schemaLabel: schemaFile.workspaceRelPath,
              binary: this.binary,
              timeoutMs: this.timeoutMs,
              maxSchemaBytes: this.maxSchemaBytes,
            }),
          );
          if (!compiled.ok) {
            return {
              id: binding.id,
              schemaPath: schemaFile.workspaceRelPath,
              status: "error",
              error: compiled.error,
            };
          }
          return {
            id: binding.id,
            schemaPath: schemaFile.workspaceRelPath,
            status: "ok",
          };
        }),
      );

      const regFailed = bindingChecks.some((item) => item.status === "error");
      if (regFailed) hasError = true;
      registryChecks.push({
        registry: reg.registry,
        projectRoot: reg.projectRoot,
        status: regFailed ? "error" : "ok",
        bindings: bindingChecks,
      });
    }

    return {
      directory: listed.directory,
      status: hasError ? "error" : "ok",
      registries: registryChecks,
      truncated: listed.truncated,
    };
  }
}
