import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import type {
  SchemaResolveResult,
  SchemaStructuredError,
} from "../../shared/schemas";
import { PROTECTED_DIRECTORY_NAMES } from "../workspace";
import {
  DEFAULT_MAX_REGISTRY_BYTES,
  type ParsedSchemaRegistry,
  parseSchemaRegistryToml,
} from "./registry";

export const OPENLIA_CONFIG_DIR = ".openlia";
export const SCHEMA_REGISTRY_FILENAME = "schemas.toml";
export const DEFAULT_MAX_SCHEMA_BYTES = 512 * 1024;

export interface PathNormalizationOptions {
  allowEmpty?: boolean | undefined;
  allowAbsolute?: boolean | undefined;
  cwd?: string | undefined;
  allowMissing?: boolean | undefined;
}

export type SafeWorkspacePathResult =
  | {
      ok: true;
      relativePath: string;
      absolutePath: string;
      exists: boolean;
      isDirectory: boolean;
      isFile: boolean;
      size: number;
    }
  | { ok: false; error: SchemaStructuredError };

export interface ResolvedSchemaTarget {
  result: SchemaResolveResult;
  absoluteDocumentPath?: string | undefined;
  absoluteSchemaPath?: string | undefined;
  schemaBytes?: Uint8Array | undefined;
  projectRoot?: string | undefined;
}

function errorResult(
  code: SchemaStructuredError["code"],
  message: string,
  details?: string[],
): { ok: false; error: SchemaStructuredError } {
  return {
    ok: false,
    error: {
      code,
      message,
      ...(details && details.length > 0 ? { details } : {}),
    },
  };
}

export function validateWorkspaceRoot(
  workspaceRoot: string,
): { ok: true; root: string } | { ok: false; error: SchemaStructuredError } {
  const root = resolve(workspaceRoot);
  if (!existsSync(root)) {
    return errorResult("not_found", "Workspace root directory does not exist.");
  }
  const stat = lstatSync(root);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    return errorResult(
      "invalid_path",
      "Workspace root must be a real directory.",
    );
  }
  return { ok: true, root };
}

export function resolveSafeWorkspacePath(
  workspaceRoot: string,
  rawPath: string,
  options: PathNormalizationOptions = {},
): SafeWorkspacePathResult {
  const rootCheck = validateWorkspaceRoot(workspaceRoot);
  if (!rootCheck.ok) return rootCheck;
  const root = rootCheck.root;

  if (typeof rawPath !== "string") {
    return errorResult("invalid_path", "Path must be a string.");
  }
  if (rawPath.includes("\0") || rawPath.includes("\\")) {
    return errorResult("invalid_path", "Path contains invalid characters.");
  }

  let normalizedRelative: string;
  const trimmed = rawPath.trim();

  if (options.allowAbsolute) {
    if (!trimmed) {
      if (options.allowEmpty) {
        normalizedRelative = "";
      } else {
        return errorResult("invalid_path", "Path is required.");
      }
    } else {
      const resolvedCwd = options.cwd ? resolve(options.cwd) : root;
      const cwdInsideRoot =
        resolvedCwd === root || resolvedCwd.startsWith(root + sep);
      const baseDir = cwdInsideRoot ? resolvedCwd : root;
      const candidate = trimmed.startsWith("/")
        ? resolve(trimmed)
        : resolve(baseDir, trimmed);
      if (candidate !== root && !candidate.startsWith(root + sep)) {
        return errorResult(
          "invalid_path",
          "Path escapes the permitted workspace root.",
        );
      }
      normalizedRelative =
        candidate === root
          ? ""
          : relative(root, candidate).split(sep).join("/");
    }
  } else {
    const withoutLeadingSlashes = trimmed.replace(/^\/+/, "");
    const withoutTrailingSlashes = withoutLeadingSlashes.replace(/\/+$/, "");
    if (!withoutTrailingSlashes) {
      if (options.allowEmpty) {
        normalizedRelative = "";
      } else {
        return errorResult("invalid_path", "Path is required.");
      }
    } else {
      const parts = withoutTrailingSlashes.split("/");
      for (const part of parts) {
        if (!part || part === "." || part === "..") {
          return errorResult(
            "invalid_path",
            "Unsafe path component is not allowed.",
          );
        }
      }
      normalizedRelative = parts.join("/");
    }
  }

  if (normalizedRelative === "") {
    if (!options.allowEmpty) {
      return errorResult("invalid_path", "Document path is required.");
    }
    const stat = lstatSync(root);
    return {
      ok: true,
      relativePath: "",
      absolutePath: root,
      exists: true,
      isDirectory: stat.isDirectory(),
      isFile: false,
      size: stat.size,
    };
  }

  const parts = normalizedRelative.split("/");
  for (const part of parts) {
    if (!part || part === "." || part === "..") {
      return errorResult(
        "invalid_path",
        "Unsafe path component is not allowed.",
      );
    }
    if (PROTECTED_DIRECTORY_NAMES.has(part.toLowerCase())) {
      return errorResult(
        "forbidden_path",
        `Access to protected path "${part}" is not allowed.`,
      );
    }
  }

  const absolutePath = resolve(root, normalizedRelative);
  if (absolutePath !== root && !absolutePath.startsWith(root + sep)) {
    return errorResult(
      "invalid_path",
      "Path escapes the permitted workspace root.",
    );
  }

  let current = root;
  let exists = true;
  let isDirectory = false;
  let isFile = false;
  let size = 0;

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i] ?? "";
    current = join(current, part);
    const isLeaf = i === parts.length - 1;
    if (!existsSync(current)) {
      if (!options.allowMissing) {
        return errorResult(
          "not_found",
          `Path "${normalizedRelative}" does not exist.`,
        );
      }
      exists = false;
      break;
    }
    const stat = lstatSync(current);
    if (stat.isSymbolicLink()) {
      return errorResult(
        "symlink_forbidden",
        "Symlinks are not permitted in workspace paths.",
      );
    }
    if (!isLeaf && !stat.isDirectory()) {
      return errorResult(
        "invalid_path",
        "Parent path component is not a directory.",
      );
    }
    if (isLeaf) {
      isDirectory = stat.isDirectory();
      isFile = stat.isFile();
      size = stat.size;
    }
  }

  return {
    ok: true,
    relativePath: normalizedRelative,
    absolutePath,
    exists,
    isDirectory,
    isFile,
    size,
  };
}

export function loadRegistryAtProjectDir(
  workspaceRoot: string,
  projectDirRel: string,
):
  | {
      found: false;
    }
  | {
      found: true;
      ok: true;
      registryRelPath: string;
      registry: ParsedSchemaRegistry;
    }
  | {
      found: true;
      ok: false;
      registryRelPath: string;
      error: SchemaStructuredError;
    } {
  const projectAbs = projectDirRel
    ? join(workspaceRoot, projectDirRel)
    : workspaceRoot;
  const openliaRel = projectDirRel
    ? `${projectDirRel}/${OPENLIA_CONFIG_DIR}`
    : OPENLIA_CONFIG_DIR;
  const openliaAbs = join(projectAbs, OPENLIA_CONFIG_DIR);
  const registryRelPath = `${openliaRel}/${SCHEMA_REGISTRY_FILENAME}`;

  if (!existsSync(openliaAbs)) {
    return { found: false };
  }
  const openliaStat = lstatSync(openliaAbs);
  if (openliaStat.isSymbolicLink()) {
    return {
      found: true,
      ok: false,
      registryRelPath,
      error: {
        code: "symlink_forbidden",
        message: `Configuration directory "${openliaRel}" must not be a symlink.`,
      },
    };
  }
  if (!openliaStat.isDirectory()) {
    return {
      found: true,
      ok: false,
      registryRelPath,
      error: {
        code: "invalid_registry",
        message: `Configuration path "${openliaRel}" must be a directory.`,
      },
    };
  }

  const registryAbs = join(openliaAbs, SCHEMA_REGISTRY_FILENAME);
  if (!existsSync(registryAbs)) {
    return { found: false };
  }
  const registryStat = lstatSync(registryAbs);
  if (registryStat.isSymbolicLink()) {
    return {
      found: true,
      ok: false,
      registryRelPath,
      error: {
        code: "symlink_forbidden",
        message: `Schema registry "${registryRelPath}" must not be a symlink.`,
      },
    };
  }
  if (!registryStat.isFile()) {
    return {
      found: true,
      ok: false,
      registryRelPath,
      error: {
        code: "invalid_registry",
        message: `Schema registry "${registryRelPath}" must be a regular file.`,
      },
    };
  }
  if (registryStat.size > DEFAULT_MAX_REGISTRY_BYTES) {
    return {
      found: true,
      ok: false,
      registryRelPath,
      error: {
        code: "file_too_large",
        message: `Schema registry "${registryRelPath}" exceeds maximum size (${DEFAULT_MAX_REGISTRY_BYTES} bytes).`,
      },
    };
  }

  let content: string;
  try {
    const rawBytes = readFileSync(registryAbs);
    content = new TextDecoder("utf-8", { fatal: true }).decode(rawBytes);
  } catch (err) {
    return {
      found: true,
      ok: false,
      registryRelPath,
      error: {
        code: "invalid_registry",
        message: `Failed to read schema registry "${registryRelPath}" as UTF-8: ${err instanceof Error ? err.message : String(err)}`,
      },
    };
  }

  const parsed = parseSchemaRegistryToml(content, registryRelPath);
  if (!parsed.ok) {
    return {
      found: true,
      ok: false,
      registryRelPath,
      error: parsed.error,
    };
  }

  return {
    found: true,
    ok: true,
    registryRelPath,
    registry: parsed.registry,
  };
}

export function resolveSchemaFileInsideConfigDir(
  workspaceRoot: string,
  projectDirRel: string,
  schemaRelInsideOpenlia: string,
  maxSchemaBytes = DEFAULT_MAX_SCHEMA_BYTES,
):
  | {
      ok: true;
      workspaceRelPath: string;
      absolutePath: string;
      bytes: Uint8Array;
    }
  | { ok: false; error: SchemaStructuredError } {
  const openliaRel = projectDirRel
    ? `${projectDirRel}/${OPENLIA_CONFIG_DIR}`
    : OPENLIA_CONFIG_DIR;
  const openliaAbs = projectDirRel
    ? join(workspaceRoot, projectDirRel, OPENLIA_CONFIG_DIR)
    : join(workspaceRoot, OPENLIA_CONFIG_DIR);
  const workspaceRelPath = `${openliaRel}/${schemaRelInsideOpenlia}`;

  const parts = schemaRelInsideOpenlia.split("/");
  let current = openliaAbs;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i] ?? "";
    if (
      !part ||
      part === "." ||
      part === ".." ||
      PROTECTED_DIRECTORY_NAMES.has(part.toLowerCase())
    ) {
      return errorResult(
        "invalid_schema",
        `Schema path "${workspaceRelPath}" is not permitted.`,
      );
    }
    current = join(current, part);
    const isLeaf = i === parts.length - 1;
    if (!existsSync(current)) {
      return errorResult(
        "missing_schema",
        `Schema file "${workspaceRelPath}" was not found.`,
      );
    }
    const stat = lstatSync(current);
    if (stat.isSymbolicLink()) {
      return errorResult(
        "symlink_forbidden",
        `Schema path "${workspaceRelPath}" must not traverse symlinks.`,
      );
    }
    if (!isLeaf && !stat.isDirectory()) {
      return errorResult(
        "missing_schema",
        `Schema path "${workspaceRelPath}" parent is not a directory.`,
      );
    }
    if (isLeaf) {
      if (!stat.isFile()) {
        return errorResult(
          "invalid_schema",
          `Schema path "${workspaceRelPath}" must be a regular file.`,
        );
      }
      if (stat.size > maxSchemaBytes) {
        return errorResult(
          "file_too_large",
          `Schema file "${workspaceRelPath}" exceeds maximum size (${maxSchemaBytes} bytes).`,
        );
      }
    }
  }

  const absolutePath = resolve(openliaAbs, schemaRelInsideOpenlia);
  if (!absolutePath.startsWith(openliaAbs + sep)) {
    return errorResult(
      "invalid_schema",
      `Schema path "${workspaceRelPath}" escapes .openlia/.`,
    );
  }

  const bytes = readFileSync(absolutePath);
  return {
    ok: true,
    workspaceRelPath,
    absolutePath,
    bytes,
  };
}

export function resolveSchemaForDocument(
  workspaceRoot: string,
  rawPath: string,
  options: {
    allowAbsolute?: boolean | undefined;
    cwd?: string | undefined;
    maxSchemaBytes?: number | undefined;
  } = {},
): ResolvedSchemaTarget {
  const safePath = resolveSafeWorkspacePath(workspaceRoot, rawPath, {
    allowAbsolute: options.allowAbsolute,
    cwd: options.cwd,
    allowMissing: true,
  });

  if (!safePath.ok) {
    return {
      result: {
        path: rawPath,
        status: "error",
        error: safePath.error,
      },
    };
  }

  if (safePath.exists && safePath.isDirectory) {
    return {
      result: {
        path: safePath.relativePath,
        status: "error",
        error: {
          code: "not_file",
          message: `Target "${safePath.relativePath}" is a directory, not a document.`,
        },
      },
    };
  }

  const relPath = safePath.relativePath;
  const parts = relPath.split("/");
  if (parts.includes(OPENLIA_CONFIG_DIR)) {
    return {
      result: {
        path: relPath,
        status: "unbound",
      },
      absoluteDocumentPath: safePath.absolutePath,
    };
  }

  const root = resolve(workspaceRoot);
  const parentParts = parts.slice(0, -1);

  for (let depth = parentParts.length; depth >= 0; depth--) {
    const projectDirRel = parentParts.slice(0, depth).join("/");
    const projectDirAbs = projectDirRel ? join(root, projectDirRel) : root;
    if (!existsSync(projectDirAbs)) {
      continue;
    }

    const loaded = loadRegistryAtProjectDir(root, projectDirRel);
    if (!loaded.found) {
      continue;
    }
    if (!loaded.ok) {
      return {
        result: {
          path: relPath,
          status: "error",
          error: loaded.error,
        },
        absoluteDocumentPath: safePath.absolutePath,
        projectRoot: projectDirRel,
      };
    }

    const projectRelativeDoc = projectDirRel
      ? relPath.slice(projectDirRel.length + 1)
      : relPath;

    const matched = loaded.registry.bindings.filter((binding) =>
      binding.globs.some((glob) => glob.match(projectRelativeDoc)),
    );

    if (matched.length === 0) {
      return {
        result: {
          path: relPath,
          status: "unbound",
        },
        absoluteDocumentPath: safePath.absolutePath,
        projectRoot: projectDirRel,
      };
    }

    if (matched.length > 1) {
      const ids = matched.map((item) => item.id);
      return {
        result: {
          path: relPath,
          status: "error",
          error: {
            code: "ambiguous_binding",
            message: `Document "${relPath}" matches multiple schema bindings in "${loaded.registryRelPath}": ${ids.join(", ")}.`,
            details: ids,
          },
        },
        absoluteDocumentPath: safePath.absolutePath,
        projectRoot: projectDirRel,
      };
    }

    const binding = matched[0];
    if (!binding) {
      return {
        result: {
          path: relPath,
          status: "unbound",
        },
        absoluteDocumentPath: safePath.absolutePath,
        projectRoot: projectDirRel,
      };
    }

    const schemaFile = resolveSchemaFileInsideConfigDir(
      root,
      projectDirRel,
      binding.schema,
      options.maxSchemaBytes ?? DEFAULT_MAX_SCHEMA_BYTES,
    );
    if (!schemaFile.ok) {
      return {
        result: {
          path: relPath,
          status: "error",
          schema: {
            id: binding.id,
            path: projectDirRel
              ? `${projectDirRel}/${OPENLIA_CONFIG_DIR}/${binding.schema}`
              : `${OPENLIA_CONFIG_DIR}/${binding.schema}`,
            registry: loaded.registryRelPath,
          },
          error: schemaFile.error,
        },
        absoluteDocumentPath: safePath.absolutePath,
        projectRoot: projectDirRel,
      };
    }

    return {
      result: {
        path: relPath,
        status: "bound",
        schema: {
          id: binding.id,
          path: schemaFile.workspaceRelPath,
          registry: loaded.registryRelPath,
        },
      },
      absoluteDocumentPath: safePath.absolutePath,
      absoluteSchemaPath: schemaFile.absolutePath,
      schemaBytes: schemaFile.bytes,
      projectRoot: projectDirRel,
    };
  }

  return {
    result: {
      path: relPath,
      status: "unbound",
    },
    absoluteDocumentPath: safePath.absolutePath,
  };
}
