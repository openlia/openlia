export type SchemaStatus = "valid" | "invalid" | "unbound" | "error";

export type SchemaResolveStatus = "bound" | "unbound" | "error";

export type SchemaErrorCode =
  | "invalid_path"
  | "forbidden_path"
  | "symlink_forbidden"
  | "not_found"
  | "not_file"
  | "not_directory"
  | "file_too_large"
  | "invalid_registry"
  | "unsupported_registry_version"
  | "ambiguous_binding"
  | "missing_schema"
  | "invalid_schema"
  | "validator_unavailable"
  | "validator_timeout"
  | "validator_error"
  | "limit_exceeded";

export interface SchemaReference {
  id: string;
  path: string;
  registry: string;
}

export interface SchemaDiagnosticLocation {
  line?: number | undefined;
  column?: number | undefined;
}

export interface SchemaViolation {
  keyword: string;
  documentPath: string;
  breadcrumb: string[];
  schemaPath: string;
  message: string;
  hint?: string | undefined;
  location?: SchemaDiagnosticLocation | undefined;
}

export interface SchemaStructuredError {
  code: SchemaErrorCode;
  message: string;
  details?: string[] | undefined;
}

export interface SchemaResolveResult {
  path: string;
  status: SchemaResolveStatus;
  schema?: SchemaReference | undefined;
  error?: SchemaStructuredError | undefined;
}

export interface SchemaValidationResult {
  path: string;
  status: SchemaStatus;
  source?: "saved" | "buffer" | undefined;
  schema?: SchemaReference | undefined;
  violations: SchemaViolation[];
  error?: SchemaStructuredError | undefined;
}

export interface SchemaTreeValidationSummary {
  total: number;
  valid: number;
  invalid: number;
  unbound: number;
  error: number;
}

export interface SchemaTreeValidationResult {
  directory: string;
  status: SchemaStatus;
  summary: SchemaTreeValidationSummary;
  truncated: boolean;
  results: SchemaValidationResult[];
  error?: SchemaStructuredError | undefined;
}

export interface SchemaRegistryBindingEntry {
  id: string;
  match: string[];
  schema: string;
  schemaPath: string;
}

export interface SchemaRegistryListEntry {
  registry: string;
  projectRoot: string;
  status: "ok" | "error";
  version?: number | undefined;
  bindings: SchemaRegistryBindingEntry[];
  error?: SchemaStructuredError | undefined;
}

export interface SchemaListResult {
  directory: string;
  status: "ok" | "error";
  registries: SchemaRegistryListEntry[];
  truncated: boolean;
  error?: SchemaStructuredError | undefined;
}

export interface SchemaDoctorBindingCheck {
  id: string;
  schemaPath: string;
  status: "ok" | "error";
  error?: SchemaStructuredError | undefined;
}

export interface SchemaDoctorRegistryCheck {
  registry: string;
  projectRoot: string;
  status: "ok" | "error";
  bindings: SchemaDoctorBindingCheck[];
  error?: SchemaStructuredError | undefined;
}

export interface SchemaDoctorResult {
  directory: string;
  status: "ok" | "error";
  registries: SchemaDoctorRegistryCheck[];
  truncated: boolean;
  error?: SchemaStructuredError | undefined;
}

export interface WorkspaceSchemaResolveResponse extends SchemaResolveResult {
  schema_version: 1;
  ok: true;
}

export interface WorkspaceSchemaValidateResponse
  extends SchemaValidationResult {
  schema_version: 1;
  ok: true;
}

export interface WorkspaceSchemaListResponse extends SchemaListResult {
  schema_version: 1;
  ok: true;
}

export interface WorkspaceSchemaTreeValidateResponse
  extends SchemaTreeValidationResult {
  schema_version: 1;
  ok: true;
}
