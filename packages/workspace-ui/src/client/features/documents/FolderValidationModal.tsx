import type { SchemaTreeValidationResult } from "../../../shared/schemas";

export function FolderValidationModal({
  open,
  directory,
  loading,
  error,
  result,
  onClose,
  onRerun,
  onOpenDocument,
}: {
  open: boolean;
  directory: string;
  loading: boolean;
  error: string;
  result: SchemaTreeValidationResult | null;
  onClose: () => void;
  onRerun: () => void;
  onOpenDocument: (path: string) => void;
}) {
  if (!open) return null;

  const label = directory || "Workspace root";

  return (
    <div
      aria-labelledby="folder-validation-title"
      aria-modal="true"
      className="modal modal-open"
      data-testid="folder-validation-modal"
      role="dialog"
    >
      <div className="modal-box max-w-2xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-[11px] uppercase tracking-wide text-base-content/50">
              Folder Schema Validation
            </p>
            <h3
              className="text-base font-bold break-all"
              id="folder-validation-title"
            >
              {label}
            </h3>
          </div>
          <button
            aria-label="Close folder validation"
            className="btn btn-ghost btn-xs btn-square"
            onClick={onClose}
            type="button"
          >
            ✕
          </button>
        </div>

        <div className="mt-4">
          {loading ? (
            <div className="flex items-center gap-2 py-6 text-sm text-base-content/70">
              <span className="loading loading-spinner loading-sm" />
              <span>Validating Markdown documents...</span>
            </div>
          ) : error ? (
            <div className="alert alert-error text-sm" role="alert">
              <span>{error}</span>
            </div>
          ) : result?.error ? (
            <div className="alert alert-error text-sm" role="alert">
              <span>
                [{result.error.code}] {result.error.message}
              </span>
            </div>
          ) : result ? (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <div className="rounded-lg border border-base-content/10 bg-base-200/40 p-2.5 text-center">
                  <p className="text-[11px] text-base-content/60">Valid</p>
                  <p
                    className="text-lg font-bold text-success"
                    data-testid="folder-validation-valid-count"
                  >
                    {result.summary.valid}
                  </p>
                </div>
                <div className="rounded-lg border border-base-content/10 bg-base-200/40 p-2.5 text-center">
                  <p className="text-[11px] text-base-content/60">Invalid</p>
                  <p
                    className="text-lg font-bold text-error"
                    data-testid="folder-validation-invalid-count"
                  >
                    {result.summary.invalid}
                  </p>
                </div>
                <div className="rounded-lg border border-base-content/10 bg-base-200/40 p-2.5 text-center">
                  <p className="text-[11px] text-base-content/60">Unbound</p>
                  <p
                    className="text-lg font-bold text-base-content/70"
                    data-testid="folder-validation-unbound-count"
                  >
                    {result.summary.unbound}
                  </p>
                </div>
                <div className="rounded-lg border border-base-content/10 bg-base-200/40 p-2.5 text-center">
                  <p className="text-[11px] text-base-content/60">Errors</p>
                  <p
                    className="text-lg font-bold text-warning"
                    data-testid="folder-validation-error-count"
                  >
                    {result.summary.error}
                  </p>
                </div>
              </div>

              {result.truncated && (
                <div className="alert alert-warning py-2 text-xs">
                  Validation stopped at the folder traversal limit. Validate a
                  smaller subfolder to inspect remaining files.
                </div>
              )}

              {result.results.length === 0 ? (
                <p className="py-4 text-center text-sm text-base-content/60">
                  No Markdown documents found in this folder.
                </p>
              ) : (
                <ul className="max-h-72 divide-y divide-base-content/10 overflow-auto rounded-lg border border-base-content/10">
                  {result.results.map((item) => (
                    <li
                      key={item.path}
                      className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                    >
                      <div className="min-w-0 flex-1">
                        <button
                          className="link link-hover truncate font-mono text-left"
                          onClick={() => {
                            onOpenDocument(item.path);
                            onClose();
                          }}
                          title={item.path}
                          type="button"
                        >
                          {item.path}
                        </button>
                        {item.schema && (
                          <p className="text-[11px] text-base-content/50">
                            Schema: {item.schema.id}
                          </p>
                        )}
                        {item.status === "invalid" &&
                          item.violations[0]?.message && (
                            <p className="mt-0.5 text-[11px] text-error">
                              {item.violations[0].message}
                              {item.violations.length > 1
                                ? ` (+${item.violations.length - 1} more)`
                                : ""}
                            </p>
                          )}
                        {item.status === "error" && item.error && (
                          <p className="mt-0.5 text-[11px] text-warning">
                            [{item.error.code}] {item.error.message}
                          </p>
                        )}
                      </div>
                      <span
                        className={`badge badge-xs shrink-0 ${
                          item.status === "valid"
                            ? "badge-success"
                            : item.status === "invalid"
                              ? "badge-error"
                              : item.status === "error"
                                ? "badge-warning"
                                : "badge-ghost"
                        }`}
                      >
                        {item.status}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : null}
        </div>

        <div className="modal-action">
          <button
            className="btn btn-ghost btn-sm"
            disabled={loading}
            onClick={onRerun}
            type="button"
          >
            Re-validate
          </button>
          <button
            className="btn btn-primary btn-sm"
            onClick={onClose}
            type="button"
          >
            Close
          </button>
        </div>
      </div>
      <button
        aria-label="Close folder validation"
        className="modal-backdrop"
        onClick={onClose}
        type="button"
      />
    </div>
  );
}
