# Workspace Schema Examples (`draft/2026-06`)

Copy-ready registry and Document Schema YAML templates verified against `schematter v0.2.0`.

---

## 1. Registry (`.openlia/schemas.toml`)

```toml
version = 1

[schemas.meeting-note]
match = ["meetings/*.md"]
schema = "schemas/meeting-note.yaml"

[schemas.weekly-plan]
match = ["weekly-*.md"]
schema = "schemas/weekly-plan.yaml"

[schemas.spec]
match = ["specs/**/*.md"]
schema = "schemas/spec.yaml"
```

---

## 2. Meeting Notes (`.openlia/schemas/meeting-note.yaml`)

```yaml
$schema: https://document-schema.org/draft/2026-06/schema
description: >-
  Structured meeting notes with date, attendees, summary, decisions, and action
  items.

frontmatter:
  type: object
  required:
    - date
    - attendees
    - status
  additionalProperties: false
  properties:
    date:
      type: string
      format: date
      description: ISO 8601 meeting date (YYYY-MM-DD).
    attendees:
      type: array
      minItems: 1
      items:
        type: string
      description: List of participants.
    status:
      type: string
      enum:
        - draft
        - final

maxDepth: 2

sections:
  - header:
      minLength: 1
    minContains: 1
    maxContains: 1
    description: Meeting title heading.
    sections:
      - header:
          const: "Summary"
        minContains: 1
        maxContains: 1
        description: Concise overview of what was discussed.
        blocks:
          - type: paragraph
            minContains: 1
      - header:
          const: "Decisions"
        minContains: 0
        maxContains: 1
        description: Optional list of agreed decisions.
        blocks:
          - type: bullet-list
            minContains: 1
            minItems: 1
      - header:
          const: "Action Items"
        minContains: 1
        maxContains: 1
        description: Concrete follow-up tasks with owners.
        blocks:
          - type: bullet-list
            minContains: 1
            minItems: 1
    additionalSections: false

additionalSections: false
```

---

## 3. Reusable Spec with Same-Document `$defs` (`.openlia/schemas/spec.yaml`)

```yaml
$schema: https://document-schema.org/draft/2026-06/schema
description: >-
  Technical design specification using same-document $defs for reusable block
  rules.

$defs:
  bulletedSection:
    minContains: 1
    maxContains: 1
    blocks:
      - type: bullet-list
        minContains: 1
        minItems: 1

frontmatter:
  type: object
  required:
    - owner
    - updated_at
    - status
  additionalProperties: false
  properties:
    owner:
      type: string
      minLength: 1
    updated_at:
      type: string
      format: date-time
      description: RFC 3339 timestamp (e.g., 2026-12-24T09:00:00Z).
    status:
      type: string
      enum:
        - draft
        - review
        - approved

maxDepth: 2

sections:
  - header:
      minLength: 1
    minContains: 1
    maxContains: 1
    sections:
      - header:
          const: "Context"
        minContains: 1
        maxContains: 1
        blocks:
          - type: paragraph
            minContains: 1
      - header:
          const: "Requirements"
        $ref: "#/$defs/bulletedSection"
      - header:
          const: "Risks"
        minContains: 0
        maxContains: 1
        blocks:
          - type: bullet-list
            minContains: 1
            minItems: 1
    additionalSections: false

additionalSections: false
```
