# 0018 — Recharts for Data Visualisation in the SPA

- **Status:** Proposed
- **Date:** 2026-12-14
- **Deciders:** Ahmed Emad (System Architect & Security Lead); ScrumMaster review on the PR for #158
- **Requirements:** UR-3, UR-9, SR-2.4, SR-4.2, SR-4.3, DR-1, NFR Usability (WCAG 2.1 AA)

## Context

[ADR 0016](./0016-read-model-and-reporting-contract-v1-1.md) gives the SPA time series, distributions and per-tier risk data. The web stack ([`technology-choices.md`](../standards/technology-choices.md), ADR 0008) has no charting library, so every dashboard today is a row of KPI cards and a text table.

Writing charts from scratch on raw SVG would cost weeks. It would also have to solve axes, scales, responsive sizing and tooltips that mature libraries already solve.

Constraints:

- React 19 and Vite 8.
- Tailwind theme tokens for light and dark.
- WCAG 2.1 AA: text alternatives, no colour-only meaning, keyboard access.
- No money arithmetic in the browser (Rule 04, DR-1).
- No install scripts (pnpm `allowBuilds`).
- A 24-hour minimum release age (`minimumReleaseAge: 1440`).

## Options Considered

1. **Recharts.** Declarative React components over SVG and D3 scales, with line, area, bar, composed, pie, scatter and histogram-style bar charts. SVG output is themeable with CSS variables and readable by assistive technology. It has an accessibility layer with keyboard focus on data points. Accepted.
2. **visx.** Low-level D3 primitives for React. Small bundles and full control, but every chart is hand-assembled, so the cost approaches writing charts from scratch.
3. **Apache ECharts.** The richest chart set (heatmaps, sankey), but canvas-first rendering is opaque to screen readers, theming bypasses Tailwind tokens, and the bundle is heavy.
4. **Chart.js.** Canvas only, so it has the same accessibility problem as ECharts.

## Decision

Option 1. The SPA MAY use `recharts`, under these rules:

- **Scope.** `recharts` is a catalog entry in `pnpm-workspace.yaml`. Only `src/apps/web` depends on it (`"recharts": "catalog:"`), never `packages/ui` or `apps/api`. The version is the latest stable at install time that declares React 19 support and is older than the minimum release age.
- **Single entry point.** Feature code MUST NOT import `recharts` directly. All charts go through wrappers in `src/apps/web/src/components/charts/`. A dependency-cruiser rule with its fixture enforces this (Rule 01, mechanical enforcement).
- **Text alternative.** Every chart MUST render inside a `<figure>` with a `<figcaption>`, and MUST offer a "View as table" alternative showing the same data through the shared `DataTable` (WCAG 1.1.1, 1.3.1).
- **No colour-only meaning.** Series MUST be distinguishable by label, marker or dash pattern as well as colour (WCAG 1.4.1). The palette is checked for 3:1 non-text contrast in both themes (WCAG 1.4.11).
- **Money stays strings.** Money values arrive as decimal strings and stay strings for display, formatted by `lib/format-money.ts`. Charts need a numeric value for geometry only. That conversion MUST happen in one helper in `components/charts/` that is used **solely to position marks**, never for arithmetic, totals or displayed values. Labels, tooltips and tables always show the server's string.
- **Lazy loading.** Chart routes SHOULD be lazy-loaded so the customer's first paint does not carry the charting bundle.

## Consequences

- Positive:
  - Accessible, themeable charts with little bespoke code.
  - One wrapper layer keeps the library swappable.
  - Dashboards can show trends and distributions.
- Negative / accepted cost:
  - A sizeable new runtime dependency in the web bundle, mitigated by lazy loading.
  - Numeric conversion for geometry is a narrow, documented exception to "no `Number()` on money", limited to mark positions.
  - Exotic charts such as heatmaps and sankeys are harder, and are not needed now.
- Follow-up work: S4-07 (#164) adds the dependency, wrappers and dependency-cruiser rule. Rule 04 and `technology-choices.md` gain a charts row in that PR.
