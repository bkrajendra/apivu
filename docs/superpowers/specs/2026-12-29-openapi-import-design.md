# OpenAPI import: design (approved 2026-12-29)

## Intent
Turn an OpenAPI spec file into requests that can be sent from apiVU.

## Goals
- Import OpenAPI 3.0/3.1 and Swagger 2.0 from `.json`, `.yaml` or `.yml` through the existing Collections import button. File contents decide the type.
- Parse locally; upload nothing.

## Non-goals
- Import from a URL, response examples, `$ref`s to other files, OAuth2/OpenID Connect flows, updating an earlier import in place.

## Anti-goals
- Losing existing saved requests, or silently dropping content.

## Approaches
1. **Own converter plus the `yaml` package (chosen).** Small, and mirrors `parse-postman.ts`.
2. Convert to Postman with a library, then reuse that import. Adds a lot of weight to the extension.
3. Hand-written YAML parser. Breaks on real specs.

## Design
- `src/domain/parse-openapi.ts`: pure function returning `{ collection, skipped, variables }`, the same shape as the Postman import.
- Collection is named after `info.title`; one request per operation, prefixed with its first tag (`Users / Create user`).
- URLs are `{{baseUrl}}/users/{{id}}`. The environment holds `baseUrl` (first server) and path parameters (example or blank).
- Required query parameters and headers are included; optional ones are left out.
- Bodies: JSON, urlencoded, multipart. Uses spec examples, otherwise a sample generated from the schema.
- Auth: bearer and basic use `{{token}}`, `{{username}}`, `{{password}}`. API keys become a header, query parameter or cookie. Unsupported schemes are reported.
- Storage and merging reuse `mergeImportedCollection` and `mergeImportedEnvironment`.
