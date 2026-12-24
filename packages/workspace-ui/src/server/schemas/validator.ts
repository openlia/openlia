import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  SchemaStructuredError,
  SchemaViolation,
} from "../../shared/schemas";
import { DEFAULT_MAX_EDITABLE_BYTES } from "../workspace";
import { DEFAULT_MAX_SCHEMA_BYTES } from "./resolver";

export const DEFAULT_VALIDATOR_TIMEOUT_MS = 10_000;
export const DEFAULT_MAX_VALIDATOR_OUTPUT_BYTES = 4 * 1024 * 1024;

interface RawSchematterViolation {
  breadcrumb?: unknown;
  message?: unknown;
  hint?: unknown;
  schemaPath?: unknown;
  keyword?: unknown;
}

interface RawSchematterReport {
  key?: unknown;
  schema?: unknown;
  violations?: unknown;
}

export interface SchematterValidationOptions {
  schemaBytes: Uint8Array;
  documentBytes: Uint8Array;
  schemaLabel: string;
  binary?: string | undefined;
  timeoutMs?: number | undefined;
  maxDocumentBytes?: number | undefined;
  maxSchemaBytes?: number | undefined;
}

export type SchematterOutcome =
  | { status: "valid"; violations: [] }
  | { status: "invalid"; violations: SchemaViolation[] }
  | { status: "error"; error: SchemaStructuredError };

export function resolveSchematterBinary(explicitBinary?: string): string {
  const configured =
    explicitBinary?.trim() || process.env.OPENLIA_SCHEMATTER_BINARY?.trim();
  if (configured) return configured;
  if (existsSync("/usr/local/bin/schematter")) {
    return "/usr/local/bin/schematter";
  }
  return Bun.which("schematter") ?? "schematter";
}

export function formatDocumentPath(breadcrumb: string[]): string {
  if (breadcrumb.length === 0) return "";
  if (breadcrumb[0] === "frontmatter") {
    return breadcrumb.join(".");
  }
  return breadcrumb.join(" > ");
}

function sanitizeDiagnosticText(
  text: string,
  tempDir: string,
  schemaLabel: string,
): string {
  return text
    .replaceAll(join(tempDir, "schema.yaml"), schemaLabel)
    .replaceAll(tempDir, "<sandbox>")
    .replace(/schema 'schema'/g, `schema '${schemaLabel}'`)
    .trim();
}

function parseViolations(stdout: string): SchemaViolation[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;

  const violations: SchemaViolation[] = [];
  for (const report of parsed as RawSchematterReport[]) {
    if (
      !report ||
      typeof report !== "object" ||
      !Array.isArray(report.violations)
    ) {
      continue;
    }
    for (const raw of report.violations as RawSchematterViolation[]) {
      if (!raw || typeof raw !== "object") continue;
      const breadcrumb = Array.isArray(raw.breadcrumb)
        ? raw.breadcrumb.map((item) => String(item))
        : [];
      const keyword = typeof raw.keyword === "string" ? raw.keyword : "unknown";
      const schemaPath =
        typeof raw.schemaPath === "string" ? raw.schemaPath : "";
      const message =
        typeof raw.message === "string" ? raw.message : "Validation failed.";
      const hint =
        typeof raw.hint === "string" && raw.hint.trim().length > 0
          ? raw.hint
          : undefined;
      violations.push({
        keyword,
        documentPath: formatDocumentPath(breadcrumb),
        breadcrumb,
        schemaPath,
        message,
        ...(hint ? { hint } : {}),
      });
    }
  }
  return violations;
}

interface SpawnOutcome {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  outputLimitExceeded: boolean;
  spawnError?: NodeJS.ErrnoException | undefined;
}

async function readBoundedStream(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
  onLimitExceeded: () => void,
  signal: AbortSignal,
): Promise<{ text: string; exceeded: boolean }> {
  const reader = stream.getReader();
  const onAbort = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener("abort", onAbort, { once: true });
  const chunks: Uint8Array[] = [];
  let total = 0;
  let exceeded = false;
  try {
    for (;;) {
      if (signal.aborted) break;
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        exceeded = true;
        onLimitExceeded();
        break;
      }
      chunks.push(value);
    }
  } catch {
    // Stream aborted after kill/timeout.
  } finally {
    signal.removeEventListener("abort", onAbort);
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }
  const combined = new Uint8Array(
    chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0),
  );
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return {
    text: new TextDecoder("utf-8", { fatal: false }).decode(combined),
    exceeded,
  };
}

async function runSchematterProcess(
  binary: string,
  args: string[],
  inputBytes: Uint8Array,
  cwd: string,
  timeoutMs: number,
  maxOutputBytes: number,
): Promise<SpawnOutcome> {
  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn([binary, ...args], {
      cwd,
      env: {
        PATH: process.env.PATH ?? "",
        LANG: "C.UTF-8",
      },
      stdin: new Blob([inputBytes]),
      stdout: "pipe",
      stderr: "pipe",
    });
  } catch (err) {
    return {
      exitCode: null,
      stdout: "",
      stderr: "",
      timedOut: false,
      outputLimitExceeded: false,
      spawnError: err as NodeJS.ErrnoException,
    };
  }

  let timedOut = false;
  let outputLimitExceeded = false;
  const abortController = new AbortController();
  const killProc = () => {
    abortController.abort();
    try {
      proc.kill(9);
    } catch {
      // ignore
    }
  };

  const timer = setTimeout(() => {
    timedOut = true;
    killProc();
  }, timeoutMs);

  try {
    const stdoutStream = proc.stdout;
    const stderrStream = proc.stderr;
    const [stdoutRes, stderrRes, exitCode] = await Promise.all([
      typeof stdoutStream === "object" && stdoutStream !== null
        ? readBoundedStream(
            stdoutStream,
            maxOutputBytes,
            () => {
              outputLimitExceeded = true;
              killProc();
            },
            abortController.signal,
          )
        : Promise.resolve({ text: "", exceeded: false }),
      typeof stderrStream === "object" && stderrStream !== null
        ? readBoundedStream(
            stderrStream,
            maxOutputBytes,
            () => {
              outputLimitExceeded = true;
              killProc();
            },
            abortController.signal,
          )
        : Promise.resolve({ text: "", exceeded: false }),
      proc.exited,
    ]);

    return {
      exitCode,
      stdout: stdoutRes.text,
      stderr: stderrRes.text,
      timedOut,
      outputLimitExceeded:
        outputLimitExceeded || stdoutRes.exceeded || stderrRes.exceeded,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function runSchematterValidation(
  options: SchematterValidationOptions,
): Promise<SchematterOutcome> {
  const maxDocumentBytes =
    options.maxDocumentBytes ?? DEFAULT_MAX_EDITABLE_BYTES;
  const maxSchemaBytes = options.maxSchemaBytes ?? DEFAULT_MAX_SCHEMA_BYTES;
  const timeoutMs = options.timeoutMs ?? DEFAULT_VALIDATOR_TIMEOUT_MS;

  if (options.schemaBytes.byteLength > maxSchemaBytes) {
    return {
      status: "error",
      error: {
        code: "file_too_large",
        message: `Schema "${options.schemaLabel}" exceeds maximum size (${maxSchemaBytes} bytes).`,
      },
    };
  }
  if (options.documentBytes.byteLength > maxDocumentBytes) {
    return {
      status: "error",
      error: {
        code: "file_too_large",
        message: `Document exceeds maximum validation size (${maxDocumentBytes} bytes).`,
      },
    };
  }

  const binary = resolveSchematterBinary(options.binary);
  const sandboxDir = mkdtempSync(join(tmpdir(), "openlia-schema-"));
  const schemaPath = join(sandboxDir, "schema.yaml");

  try {
    writeFileSync(schemaPath, options.schemaBytes, { mode: 0o600 });

    // Never pass --resolve-refs or --ref so schematter performs zero external
    // filesystem or network I/O (only same-document #/$defs refs are allowed).
    const run = await runSchematterProcess(
      binary,
      ["validate", "--schema", schemaPath, "-f", "json"],
      options.documentBytes,
      sandboxDir,
      timeoutMs,
      DEFAULT_MAX_VALIDATOR_OUTPUT_BYTES,
    );

    if (run.spawnError) {
      const missing = run.spawnError.code === "ENOENT";
      return {
        status: "error",
        error: {
          code: missing ? "validator_unavailable" : "validator_error",
          message: missing
            ? "The schematter validator binary is not installed or not on PATH."
            : `Failed to execute schematter validator: ${run.spawnError.message}`,
        },
      };
    }

    if (run.timedOut) {
      return {
        status: "error",
        error: {
          code: "validator_timeout",
          message: `Document validation timed out after ${timeoutMs} ms.`,
        },
      };
    }

    if (run.outputLimitExceeded) {
      return {
        status: "error",
        error: {
          code: "limit_exceeded",
          message: "Validator output exceeded the maximum allowed buffer size.",
        },
      };
    }

    if (run.exitCode === 0) {
      return { status: "valid", violations: [] };
    }

    if (run.exitCode === 1) {
      const violations = parseViolations(run.stdout);
      if (!violations) {
        return {
          status: "error",
          error: {
            code: "validator_error",
            message:
              "Validator reported violations but produced unreadable JSON output.",
          },
        };
      }
      return { status: "invalid", violations };
    }

    const sanitized = sanitizeDiagnosticText(
      run.stderr || run.stdout || "Validator failed with an unknown error.",
      sandboxDir,
      options.schemaLabel,
    );
    const details = sanitized
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

    const isSchemaCompileError =
      run.exitCode === 2 &&
      (run.stderr.includes("schema 'schema'") ||
        run.stderr.includes("parsing schema") ||
        run.stderr.includes("YAML") ||
        run.stderr.includes("external references"));

    return {
      status: "error",
      error: {
        code: isSchemaCompileError ? "invalid_schema" : "validator_error",
        message:
          details[0] ??
          `Validator exited with status ${run.exitCode ?? "unknown"}.`,
        ...(details.length > 1 ? { details } : {}),
      },
    };
  } finally {
    rmSync(sandboxDir, { recursive: true, force: true });
  }
}

export async function verifySchemaCompiles(options: {
  schemaBytes: Uint8Array;
  schemaLabel: string;
  binary?: string | undefined;
  timeoutMs?: number | undefined;
  maxSchemaBytes?: number | undefined;
}): Promise<{ ok: true } | { ok: false; error: SchemaStructuredError }> {
  const outcome = await runSchematterValidation({
    schemaBytes: options.schemaBytes,
    documentBytes: new Uint8Array(0),
    schemaLabel: options.schemaLabel,
    binary: options.binary,
    timeoutMs: options.timeoutMs,
    maxSchemaBytes: options.maxSchemaBytes,
  });
  if (outcome.status === "error") {
    return { ok: false, error: outcome.error };
  }
  return { ok: true };
}
