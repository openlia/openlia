import { useEffect, useState } from "react";
import type {
  SchemaResolveResult,
  SchemaValidationResult,
  SchemaViolation,
} from "../../../shared/schemas";

export interface DocumentSchemaResolveState {
  status: "idle" | "loading" | "ready";
  result: SchemaResolveResult | null;
  error: string;
}

export interface DocumentSchemaValidationState {
  status: "idle" | "validating" | "ready";
  result: SchemaValidationResult | null;
  stale: boolean;
  error: string;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Best-effort editor line navigation for a diagnostic breadcrumb.
 * Returns null if no unambiguous line match is found in the document.
 */
export function findViolationSourceLine(
  content: string,
  violation: SchemaViolation,
): number | null {
  const lines = content.split(/\r?\n/);
  const crumbs = violation.breadcrumb;
  if (crumbs.length === 0) return null;

  if (crumbs[0] === "frontmatter") {
    if (lines[0]?.trim() !== "---") return null;
    let endIndex = -1;
    for (let i = 1; i < lines.length; i++) {
      const trimmed = lines[i]?.trim();
      if (trimmed === "---" || trimmed === "...") {
        endIndex = i;
        break;
      }
    }
    if (endIndex < 0) return 1;
    const field = crumbs[1];
    if (!field) return 1;
    const keyRe = new RegExp(`^\\s*${escapeRegExp(field)}\\s*:`);
    for (let i = 1; i < endIndex; i++) {
      if (keyRe.test(lines[i] ?? "")) {
        return i + 1;
      }
    }
    return 1;
  }

  const headerCrumbs = crumbs.filter(
    (crumb) =>
      !/^(?:sections|blocks|items)\[\d+\]$/.test(crumb) &&
      crumb !== "frontmatter",
  );
  if (headerCrumbs.length === 0) return null;

  let inFence = false;
  let targetIndex = 0;
  let matchedLine: number | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (/^\s*(?:```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const headingMatch = line.match(/^#{1,6}\s+(.+?)\s*#*\s*$/);
    if (!headingMatch) continue;
    const headingText = (headingMatch[1] ?? "").trim();
    if (headingText === headerCrumbs[targetIndex]) {
      matchedLine = i + 1;
      targetIndex++;
      if (targetIndex >= headerCrumbs.length) {
        return matchedLine;
      }
    }
  }
  return matchedLine;
}

export function SchemaValidationPanel({
  draft,
  resolveState,
  validationState,
  onValidate,
  onOpenSchema,
  onNavigateToLine,
}: {
  draft: string;
  resolveState: DocumentSchemaResolveState;
  validationState: DocumentSchemaValidationState;
  onValidate: () => void;
  onOpenSchema: (schemaPath: string) => void;
  onNavigateToLine?: ((line: number) => void) | undefined;
}) {
  const [expanded, setExpanded] = useState(false);

  const resolved = resolveState.result;
  const validated = validationState.result;
  const schemaRef = validated?.schema ?? resolved?.schema;

  const hasDiagnostics =
    (validated?.status === "invalid" && validated.violations.length > 0) ||
    validated?.status === "error" ||
    resolved?.status === "error" ||
    Boolean(validationState.error) ||
    Boolean(resolveState.error);

  useEffect(() => {
    if (
      validated?.status === "invalid" ||
      validated?.status === "error" ||
      resolved?.status === "error" ||
      validationState.error ||
      resolveState.error
    ) {
      setExpanded(true);
    } else if (validated?.status === "valid") {
      setExpanded(false);
    }
  }, [
    validated?.status,
    resolved?.status,
    validationState.error,
    resolveState.error,
  ]);

  const effectiveStatus = (() => {
    if (validationState.status === "validating") return "validating";
    if (resolveState.status === "loading" && !validated) return "loading";
    if (validationState.error || resolveState.error) return "error";
    if (validated) {
      if (validated.status === "error") return "error";
      if (validationState.stale) return "stale";
      return validated.status;
    }
    if (resolved?.status === "error") return "error";
    if (resolved?.status === "bound") return "not_validated";
    if (resolved?.status === "unbound") return "unbound";
    return "idle";
  })();

  if (effectiveStatus === "idle") {
    return null;
  }

  const canValidate =
    validationState.status !== "validating" &&
    (resolved?.status === "bound" ||
      resolved?.status === "error" ||
      validated !== null);

  const sourceLabel =
    validated?.source === "buffer"
      ? "Unsaved draft"
      : validated?.source === "saved"
        ? "Saved"
        : null;

  const errorObj = validated?.error ?? resolved?.error;
  const errorMessage =
    validationState.error || resolveState.error || errorObj?.message || "";

  return (
    <section
      aria-label="Document schema status"
      className="border-b border-base-content/10 bg-base-200/40 px-3 py-1.5 text-xs"
      data-testid="schema-validation-bar"
    >
      <div className="flex flex-wrap items-center gap-2">
        {effectiveStatus === "loading" && (
          <span className="badge badge-ghost badge-xs gap-1">
            <span className="loading loading-spinner loading-xs" />
            Checking schema...
          </span>
        )}
        {effectiveStatus === "unbound" && (
          <span
            className="badge badge-ghost badge-xs text-base-content/60"
            data-testid="schema-status-unbound"
          >
            No schema
          </span>
        )}
        {effectiveStatus === "not_validated" && (
          <span
            className="badge badge-outline badge-xs"
            data-testid="schema-status-not-validated"
          >
            Not validated
          </span>
        )}
        {effectiveStatus === "validating" && (
          <span
            className="badge badge-info badge-xs gap-1"
            data-testid="schema-status-validating"
          >
            <span className="loading loading-spinner loading-xs" />
            Validating...
          </span>
        )}
        {effectiveStatus === "valid" && (
          <span
            className="badge badge-success badge-xs"
            data-testid="schema-status-valid"
          >
            Valid
          </span>
        )}
        {effectiveStatus === "invalid" && (
          <span
            className="badge badge-error badge-xs"
            data-testid="schema-status-invalid"
          >
            Invalid · {validated?.violations.length ?? 0} violation
            {(validated?.violations.length ?? 0) === 1 ? "" : "s"}
          </span>
        )}
        {effectiveStatus === "stale" && (
          <span
            className="badge badge-warning badge-xs"
            data-testid="schema-status-stale"
          >
            Stale · modified since last check
          </span>
        )}
        {effectiveStatus === "error" && (
          <span
            className="badge badge-error badge-xs"
            data-testid="schema-status-error"
          >
            Schema error
          </span>
        )}

        {schemaRef && (
          <button
            className="link link-hover font-mono text-[11px] text-base-content/80"
            data-testid="schema-open-link"
            onClick={() => onOpenSchema(schemaRef.path)}
            title={`Inspect governing schema (${schemaRef.path})`}
            type="button"
          >
            Schema: {schemaRef.id}
          </button>
        )}

        {sourceLabel && effectiveStatus !== "validating" && (
          <span
            className="badge badge-ghost badge-xs text-[10px] text-base-content/60"
            data-testid="schema-validation-source"
          >
            {sourceLabel}
          </span>
        )}

        <div className="ml-auto flex items-center gap-1.5">
          {hasDiagnostics && (
            <button
              aria-expanded={expanded}
              className="btn btn-ghost btn-xs h-6 min-h-0 px-2 text-[11px]"
              onClick={() => setExpanded((prev) => !prev)}
              type="button"
            >
              {expanded ? "Hide diagnostics" : "Show diagnostics"}
            </button>
          )}
          {canValidate && (
            <button
              className="btn btn-outline btn-xs h-6 min-h-0 px-2 text-[11px]"
              data-testid="schema-validate-button"
              onClick={onValidate}
              type="button"
            >
              Validate
            </button>
          )}
        </div>
      </div>

      {expanded && hasDiagnostics && (
        <section
          aria-label="Validation diagnostics"
          className="mt-2 max-h-56 overflow-auto rounded-md border border-base-content/10 bg-base-100 p-2.5"
          data-testid="schema-diagnostics-panel"
        >
          {errorMessage && (
            <div className="space-y-1 text-error" role="alert">
              <p className="font-semibold">
                {errorObj?.code ? `[${errorObj.code}] ` : ""}
                {errorMessage}
              </p>
              {errorObj?.details && errorObj.details.length > 0 && (
                <ul className="list-disc pl-4 font-mono text-[11px] text-base-content/70">
                  {errorObj.details.map((detail) => (
                    <li key={detail}>{detail}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {validated?.status === "invalid" &&
            validated.violations.length > 0 && (
              <ul className="divide-y divide-base-content/10">
                {validated.violations.map((violation) => {
                  const sourceLine = findViolationSourceLine(draft, violation);
                  return (
                    <li
                      key={`${violation.schemaPath}-${violation.keyword}-${violation.documentPath}-${violation.message}`}
                      className="py-1.5 first:pt-0 last:pb-0"
                    >
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="badge badge-error badge-outline badge-xs font-mono text-[10px]">
                          {violation.keyword}
                        </span>
                        {violation.documentPath && (
                          <span className="font-mono text-[11px] font-medium text-base-content">
                            {violation.documentPath}
                          </span>
                        )}
                        {violation.schemaPath && (
                          <span className="font-mono text-[10px] text-base-content/50">
                            {violation.schemaPath}
                          </span>
                        )}
                        {sourceLine !== null && onNavigateToLine && (
                          <button
                            className="btn btn-ghost btn-xs ml-auto h-5 min-h-0 px-1.5 font-mono text-[10px] text-primary"
                            onClick={() => onNavigateToLine(sourceLine)}
                            type="button"
                          >
                            Line {sourceLine}
                          </button>
                        )}
                      </div>
                      <p className="mt-0.5 text-base-content/90">
                        {violation.message}
                      </p>
                      {violation.hint && (
                        <p className="mt-0.5 text-[11px] text-base-content/60">
                          Guidance: {violation.hint}
                        </p>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
        </section>
      )}
    </section>
  );
}
