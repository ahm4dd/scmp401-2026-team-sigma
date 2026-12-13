# 0019 — pdfmake for Server-Side Report Rendering

- **Status:** Proposed
- **Date:** 2026-12-14
- **Deciders:** Ahmed Emad (System Architect & Security Lead); ScrumMaster review on the PR for #158
- **Requirements:** SR-4.2, SR-4.3, UC-09, DR-4

## Context

SR-4.2 requires CSV and PDF exports of the admin reports, protected by a SHA-256 checksum. The API sends the checksum as `X-Content-SHA256` and records the same value in the report's audit row.

The current PDF is `admin/application/exporters/pdf-exporter.ts`, a hand-written PDF 1.4 writer:

- built-in Helvetica only;
- ASCII only, with any other character replaced by `?`;
- 95-character hard-wrapped text lines on a Letter page;
- no tables, columns, colour, images or charts.

It also lives in `application/`, although it is infrastructure (Rule 01). The output is a fair copy of the data but a poor document. An auditor or regulator cannot scan it, and it cannot render non-ASCII customer or merchant names.

Constraints:

- **Reproducible bytes.** The same report input MUST produce byte-identical bytes, so the checksum is reproducible and tests can assert it.
- **Runtime.** It runs in the Node 26 API container with no browser and no install scripts.

## Options Considered

1. **pdfmake.** A declarative document model on pdfkit, pure JavaScript. It supports tables with repeated header rows, headers and footers with page numbers, styles, embedded TrueType fonts (Unicode) and SVG. Accepted.
2. **Headless Chromium (Playwright or Puppeteer).** HTML and CSS templates give the best typography, but it ships a browser in the API image, adds hundreds of MB and seconds per render, enlarges the attack surface, and makes byte reproducibility hard.
3. **pdf-lib.** A low-level drawing API. It is deterministic, but tables, wrapping and pagination would all be hand-built, which is the same problem we have today.
4. **Keep the hand-written writer and extend it.** Every layout feature becomes bespoke code (Rule 00 library-first).

## Decision

Option 1. The API MAY use `pdfmake`, under these rules:

- **Dependency.** `pdfmake` is a catalog entry used only by `src/apps/api`. S4-12 MUST confirm it and its transitive dependencies need no install scripts. Anything that does needs an explicit, justified `allowBuilds` entry.
- **Port and adapter.**
  - `admin/application/ports/report-renderer.port.ts` defines `ReportRendererPort` and its token.
  - The pdfmake adapter lives in `admin/infrastructure/exporters/`.
  - `application/` builds a renderer-neutral report model (title, metadata, KPIs, tables, chart series) and never imports `pdfmake`. A dependency-cruiser rule with its fixture enforces this.
  - The old `pdf-exporter.ts` is removed.
- **Fonts.** One OFL-licensed sans family (Inter) is vendored under `src/apps/api/assets/fonts/` together with its licence file. Embedded fonts replace the ASCII restriction.
- **Determinism.**
  - The document `creationDate` and `modDate` MUST equal the report's `generatedAt`.
  - The document ID and any other generated identifiers MUST be derived from the content, never random or clock-based.
  - Font subsetting MUST be stable.
  - A unit test renders the same model twice and asserts identical bytes and an identical SHA-256.
- **Checksum flow is unchanged.**
  1. Render to a `Buffer`.
  2. Compute the SHA-256.
  3. Write the fail-closed audit row with `contentSha256`.
  4. Respond with `X-Content-SHA256`.
     The PDF footer MAY print a short notice that the checksum is delivered in the response header. It MUST NOT embed its own hash, which is impossible anyway.
- **Template.** Each page carries:
  - a branded header;
  - a metadata table: filters, generated-by role, `requestId`, UTC generation time;
  - a KPI block;
  - zebra-striped tables with repeated header rows;
  - SVG bar and line charts built server-side from the same series the JSON returns;
  - a footer with "Page x of y".
- **Content.** Money is printed from `Money.toDb()` strings. Redaction rules (Rule 02) apply to PDF content exactly as to JSON.
- **CSV.** The CSV exporter is unchanged and keeps its formula-injection guard.

## Consequences

- Positive:
  - Readable, branded, Unicode-capable reports with tables and charts.
  - The exporter moves to the correct layer behind a port.
  - The checksum stays reproducible and tested.
- Negative / accepted cost:
  - A new runtime dependency in the API, plus vendored font binaries in the repository.
  - Larger PDFs than today because of the embedded font subset.
  - Rendering is still in-memory: the 5000-row export cap stays.
- Follow-up work: S4-12 (#169) implements the renderer, fonts, templates and determinism test. `technology-choices.md` gains a report-rendering row in that PR.
