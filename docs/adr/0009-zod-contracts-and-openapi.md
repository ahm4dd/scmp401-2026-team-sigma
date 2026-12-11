# 0009 — Zod Contracts, Standard Schema Validation, and OpenAPI

- **Status:** Proposed
- **Date:** 2026-12-10
- **Deciders:** System Architects, UI/UX Developer, Database & Back-End Lead
- **Requirements:** SR-1.x, SR-3.x, SR-4.1 (input validation), DR-1 (money as exact strings), S3-02 (frozen JSON contract), S3-13 (OpenAPI deliverable)

## Context

The earlier plan validated API input with `class-validator` + `class-transformer` DTOs and validated frontend forms with Zod. Every request shape would be written twice, in two libraries, and could drift. `class-transformer` has had no release since 2021.

NestJS 12 added first-class [Standard Schema](https://standardschema.dev/) support: route decorators accept a `schema`, `StandardSchemaValidationPipe` validates it, `StandardSchemaSerializerInterceptor` validates responses, `@nestjs/config` validates environment variables with it, and `@nestjs/swagger` 12 converts Standard Schemas to OpenAPI (Zod 4.2+ implements the Standard JSON Schema extension). The team also prefers Scalar to Swagger UI for reading the API reference.

## Options Considered

1. Keep `class-validator` DTOs for the API and Zod for the web.
2. Zod everywhere through the `nestjs-zod` library.
3. Zod everywhere through NestJS 12's native Standard Schema support, with schemas in a shared workspace package.
4. A contract-first router (ts-rest, oRPC, tRPC) replacing Nest controllers.

## Decision

Option 3.

### `@workspace/contracts`

- New package `src/packages/contracts`. Its only runtime dependency is `zod`. It MUST NOT import NestJS, React, Drizzle, or any app code.
- One folder per bounded context (`auth/`, `accounts/`, `transfers/`, `payments/`, `admin/`), exposed as subpath exports (`@workspace/contracts/transfers`), plus `common/` for shared primitives and the problem-details shape.
- Naming: `transferRequestSchema` and `export type TransferRequest = z.infer<typeof transferRequestSchema>`. Use `z.input`/`z.output` when a schema transforms.
- Request bodies use `z.strictObject(...)`, so unknown keys are rejected (the old `forbidNonWhitelisted`). Response schemas use `z.object(...)`, which strips unknown keys on serialization.
- Money is always `z.string()`: inputs match the ADR 0006 pattern `/^(0|[1-9]\d{0,14})(\.\d{1,2})?$/`; outputs are 4-decimal strings. Never `z.number()` or `z.coerce` for money.
- Field descriptions and examples go in `.meta({ description, examples })` so they reach OpenAPI.
- It is consumed only by API `presentation/` code and the web app. `domain/` and `application/` MUST NOT import it (dependency-cruiser rule); controllers map contract types to commands and results.
- S3-02's frozen JSON field names are implemented here. The `ERR_*` catalog stays where ADR 0002 puts it.

### API (NestJS 12)

- Validation: `@Body({ schema })`, `@Query({ schema })`, `@Param(name, { schema })` with a global `StandardSchemaValidationPipe({ errorHttpStatusCode: 422, exceptionFactory })`. The factory throws `ProblemException` with `422 ERR_VALIDATION_FAILED` and `errors[]` of `{ pointer, detail }`, where `pointer` is an RFC 6901 JSON Pointer built from the issue path. `detail` MUST NOT echo the submitted value.
- Amount codes (amended for issue #71): the SRS requires `ERR_INVALID_AMOUNT` (SR-3.1) and `ERR_INVALID_DEPOSIT_AMOUNT` (SR-3.2, UC-05 1a) for an invalid amount, so the regex alone would make the pipe contradict the SRS. Contract money inputs that need an SRS code use `transactionAmountInputSchema` or `depositAmountInputSchema`, which keep the ADR 0006 regex (and the OpenAPI `pattern`) and are marked in a private Zod registry. The pipe overrides `transform`, because `exceptionFactory` receives only the issues and choosing the code also needs the route schema and the submitted value. When every issue is on a marked field holding a JSON string, it throws `ProblemException(<that code>)` with the catalog detail and no `errors[]`; otherwise `422 ERR_VALIDATION_FAILED` with every issue. A route-level decorator was rejected: a global pipe cannot see the handler, so it would need an extra interceptor and would still have to guess which field is the amount. Making contract money fields shape-only was rejected: it would drop the decimal `pattern` from OpenAPI (Rule 07) and from the schemas the web app reuses (Rule 04).
- Responses: `@ApiResponse({ status, standardSchema })` documents them; `StandardSchemaSerializerInterceptor` with `@SerializeOptions({ schema })` enforces them, so internal fields never leak (OWASP API3).
- Configuration: `ConfigModule.forRoot({ validationSchema })` with a Zod environment schema in `src/apps/api/src/config/`.
- Not used: `class-validator`, `class-transformer`, `ValidationPipe`, the `@nestjs/swagger` CLI plugin, `@ApiProperty` on DTO classes.

### OpenAPI and Scalar

- `@nestjs/swagger` generates the document (`SwaggerModule.createDocument`); it is served with `ui: false` at `/openapi.json` and `/openapi.yaml`.
- `@scalar/nestjs-api-reference` renders it at `/docs` from `/openapi.json`. Pin its `cdn` URL to a version. Both routes are registered only when `NODE_ENV !== 'production'` (guards do not protect them), and the development CSP allows the Scalar CDN.
- `pnpm --filter api openapi:export` writes `docs/ui-ux/openapi.yaml` without needing PostgreSQL or Redis. The committed file is the S3-13 contract.
- Hand-off from S3-13: S3-13 may author `openapi.yaml` by hand before the API can export it; that file is the agreed design. The first PR that exports the document from code replaces it, and every difference is reviewed as a contract change. From then on the file is generated only.
- `@workspace/api-types` is generated from that file with `openapi-typescript`; the web client is `openapi-fetch`. The CI `contract` job re-exports the document, regenerates the types, and fails on any diff.

### Web

- Forms use `zodResolver(<schema from @workspace/contracts>)`; a form MAY `.extend()` a contract schema for UI-only fields (for example, a confirmation checkbox), never loosen it.
- `import.meta.env` is validated with a Zod schema in `config/env.ts` (web-only, not in contracts).

## Rejected Alternatives

- **Option 1:** duplicated shapes in two libraries, a stale transformer dependency, and validation rules that can differ between browser and server.
- **Option 2 (`nestjs-zod`):** its peer range stops at `@nestjs/swagger` 11, and NestJS 12 now provides the same features natively.
- **Option 4:** replaces the controller/Swagger architecture the SAS and standards describe and changes how S3-13 produces OpenAPI; too large a shift for Milestone 3.
- **`drizzle-zod`:** derives API shapes from database tables, coupling the public contract to the physical schema (ADR 0003).

## Consequences

- Positive: one schema per shape, used by the server, the client, the docs, and the generated types; unknown keys rejected and responses stripped by construction; two fewer dependencies.
- Negative: response schemas must be declared per route; Scalar loads from a CDN in development; `openapi-typescript` runs on the TypeScript 6 API (ADR 0008) until it supports TypeScript 7.
- `S3-19` MUST verify on the scaffold: the pipe's error mapping, `.meta()` examples appearing in the document, and `openapi:export` running without infrastructure. Any gap is fixed with `SwaggerDocumentOptions.standardSchemaConverter` and recorded here.
