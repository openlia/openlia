import { z } from "zod";
import type { SchemaStructuredError } from "../../shared/schemas";
import { PROTECTED_DIRECTORY_NAMES } from "../workspace";

export const SUPPORTED_REGISTRY_VERSION = 1;
export const DEFAULT_MAX_REGISTRY_BYTES = 256 * 1024;

const bindingIdPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export interface ParsedSchemaBinding {
  id: string;
  match: string[];
  schema: string;
  globs: Bun.Glob[];
}

export interface ParsedSchemaRegistry {
  version: 1;
  bindings: ParsedSchemaBinding[];
}

export type RegistryParseOutcome =
  | { ok: true; registry: ParsedSchemaRegistry }
  | { ok: false; error: SchemaStructuredError };

function normalizeGlobPattern(raw: string): string | null {
  let pattern = raw.trim();
  if (!pattern || pattern.includes("\0") || pattern.includes("\\")) {
    return null;
  }
  while (pattern.startsWith("./")) {
    pattern = pattern.slice(2);
  }
  if (!pattern || pattern.startsWith("/")) {
    return null;
  }
  const segments = pattern.split("/");
  for (const segment of segments) {
    if (!segment || segment === "." || segment === "..") {
      return null;
    }
  }
  return segments.join("/");
}

function normalizeSchemaRelativePath(raw: string): string | null {
  let path = raw.trim();
  if (!path || path.includes("\0") || path.includes("\\")) {
    return null;
  }
  while (path.startsWith("./")) {
    path = path.slice(2);
  }
  if (!path || path.startsWith("/")) {
    return null;
  }
  const segments = path.split("/");
  for (const segment of segments) {
    if (!segment || segment === "." || segment === "..") {
      return null;
    }
    if (PROTECTED_DIRECTORY_NAMES.has(segment.toLowerCase())) {
      return null;
    }
  }
  return segments.join("/");
}

const bindingEntrySchema = z
  .object({
    match: z
      .array(z.string())
      .min(1, "match must contain at least one pattern"),
    schema: z.string().min(1, "schema path is required"),
  })
  .strict();

export function parseSchemaRegistryToml(
  rawText: string,
  registryLabel = ".openlia/schemas.toml",
): RegistryParseOutcome {
  if (Buffer.byteLength(rawText, "utf8") > DEFAULT_MAX_REGISTRY_BYTES) {
    return {
      ok: false,
      error: {
        code: "file_too_large",
        message: `Schema registry "${registryLabel}" exceeds maximum size (${DEFAULT_MAX_REGISTRY_BYTES} bytes).`,
      },
    };
  }

  let parsed: unknown;
  try {
    parsed = Bun.TOML.parse(rawText);
  } catch (err) {
    return {
      ok: false,
      error: {
        code: "invalid_registry",
        message: `Failed to parse TOML in "${registryLabel}": ${err instanceof Error ? err.message : String(err)}`,
      },
    };
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return {
      ok: false,
      error: {
        code: "invalid_registry",
        message: `Schema registry "${registryLabel}" must be a TOML table.`,
      },
    };
  }

  const record = parsed as Record<string, unknown>;
  const unknownTopKeys = Object.keys(record).filter(
    (key) => key !== "version" && key !== "schemas",
  );
  if (unknownTopKeys.length > 0) {
    return {
      ok: false,
      error: {
        code: "invalid_registry",
        message: `Schema registry "${registryLabel}" contains unsupported top-level key(s): ${unknownTopKeys.join(", ")}.`,
      },
    };
  }

  if (typeof record.version !== "number" || !Number.isInteger(record.version)) {
    return {
      ok: false,
      error: {
        code: "invalid_registry",
        message: `Schema registry "${registryLabel}" must specify an integer "version" field.`,
      },
    };
  }

  if (record.version !== SUPPORTED_REGISTRY_VERSION) {
    return {
      ok: false,
      error: {
        code: "unsupported_registry_version",
        message: `Schema registry "${registryLabel}" specifies unsupported version ${record.version}; only version ${SUPPORTED_REGISTRY_VERSION} is supported.`,
      },
    };
  }

  if (
    typeof record.schemas !== "object" ||
    record.schemas === null ||
    Array.isArray(record.schemas)
  ) {
    return {
      ok: false,
      error: {
        code: "invalid_registry",
        message: `Schema registry "${registryLabel}" must define a [schemas.<id>] table.`,
      },
    };
  }

  const bindings: ParsedSchemaBinding[] = [];
  const rawSchemas = record.schemas as Record<string, unknown>;
  const bindingIds = Object.keys(rawSchemas).sort();

  for (const id of bindingIds) {
    if (!bindingIdPattern.test(id)) {
      return {
        ok: false,
        error: {
          code: "invalid_registry",
          message: `Invalid schema binding identifier "${id}" in "${registryLabel}".`,
        },
      };
    }

    const entryResult = bindingEntrySchema.safeParse(rawSchemas[id]);
    if (!entryResult.success) {
      const issueSummary = entryResult.error.issues
        .map((issue) =>
          issue.path.length > 0
            ? `${issue.path.join(".")}: ${issue.message}`
            : issue.message,
        )
        .join("; ");
      return {
        ok: false,
        error: {
          code: "invalid_registry",
          message: `Invalid binding "${id}" in "${registryLabel}": ${issueSummary}.`,
        },
      };
    }

    const normalizedPatterns: string[] = [];
    const globs: Bun.Glob[] = [];
    for (const rawPattern of entryResult.data.match) {
      const normalized = normalizeGlobPattern(rawPattern);
      if (!normalized) {
        return {
          ok: false,
          error: {
            code: "invalid_registry",
            message: `Invalid match glob "${rawPattern}" in binding "${id}" of "${registryLabel}".`,
          },
        };
      }
      try {
        globs.push(new Bun.Glob(normalized));
      } catch (err) {
        return {
          ok: false,
          error: {
            code: "invalid_registry",
            message: `Failed to compile match glob "${rawPattern}" in binding "${id}": ${err instanceof Error ? err.message : String(err)}`,
          },
        };
      }
      normalizedPatterns.push(normalized);
    }

    const normalizedSchemaPath = normalizeSchemaRelativePath(
      entryResult.data.schema,
    );
    if (!normalizedSchemaPath) {
      return {
        ok: false,
        error: {
          code: "invalid_registry",
          message: `Invalid schema path "${entryResult.data.schema}" in binding "${id}" of "${registryLabel}". Paths must stay relative to .openlia/.`,
        },
      };
    }

    bindings.push({
      id,
      match: normalizedPatterns,
      schema: normalizedSchemaPath,
      globs,
    });
  }

  return {
    ok: true,
    registry: {
      version: 1,
      bindings,
    },
  };
}
