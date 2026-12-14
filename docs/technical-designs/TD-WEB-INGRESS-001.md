# Technical Design — Single Web ingress and secure private access

**Identifier:** TD-WEB-INGRESS-001

**Artifact status:** Integrated implementation design

**Content status:** Retained implementation design (integrated source
architecture owned by current architecture documentation)

**Document type:** Technical Design

**Domain:** Web ingress / Runtime security / Operations

## Work context and authority

[Work #304](https://github.com/Oxelio/nolia-platform/issues/304) —
Architecture Change / Complex. [ADR-0017](../architecture/decisions/0017-single-web-ingress-and-private-access.md)
owns accepted D1–D26 and rationale. Resolve owners through the
[Project Method Profile](../project/project-method-profile.md); follow the
adopted Method `703051af50189a70399d82c82ca0f2b17c35f998`.
Main baseline `d0745554ece752d31d6dee09db88730d57c64a07`; experiment
head `feb35e9582b9793d545f3656cbbf5903d01de8fe`.

### Focused context

- Current [architecture overview](../architecture/overview.md),
  [principles](../project/architecture-principles.md) and
  [dependency rules](../architecture/dependency-rules.md).
- [ADR-0015](../architecture/decisions/0015-independent-oauth-runtime-and-credential-isolation.md),
  [ADR-0016](../architecture/decisions/0016-request-bound-mcp-runtime-isolation.md),
  [TD-MCP-RUNTIME-001](TD-MCP-RUNTIME-001.md) (ingress, singleton and transport
  constraints) and [TD-HTTP-LOG-REDACTION-001](TD-HTTP-LOG-REDACTION-001.md)
  (confidential diagnostics). [TD-EMAIL-VERIFICATION-001](TD-EMAIL-VERIFICATION-001.md)
  establishes fragment/POST verification.
- Functional owners: [SF-MCP-001](../specifications/SF-MCP-001.md),
  [SF-DELEGATED-AUTHORIZATION-001](../specifications/SF-DELEGATED-AUTHORIZATION-001.md),
  [SF-SECURITY-AUDIT-001](../specifications/SF-SECURITY-AUDIT-001.md),
  [SF-EMAIL-VERIFICATION-001](../specifications/SF-EMAIL-VERIFICATION-001.md),
  [SF-ACCOUNT-RECOVERY-001](../specifications/SF-ACCOUNT-RECOVERY-001.md),
  [SF-ACCOUNT-DATA-001](../specifications/SF-ACCOUNT-DATA-001.md),
  [SF-SESSION-001](../specifications/SF-SESSION-001.md) and
  [SF-PASSWORD-001](../specifications/SF-PASSWORD-001.md).
- Baseline Compose, apps/web Dockerfile and nginx.conf, actual
  nginx-log-confidentiality.sh, apps/mcp-gateway/src/ingress.ts and
  binding.ts, API/OAuth trust settings and OAuth routes,
  scripts/run-oauth-runtime-smoke.test.ts and repository-validation workflow.
- [Operations](../development/backend-runtime-operations.md),
  [testing](../development/testing.md), [delivery](../project/delivery-pipeline.md).
  Upstream source and research references are scoped evidence, not owners.

No new functional scope. Preserve the existing HTTP and security behavior;
no new Functional Specification or Functional Approval is triggered by an
equivalent implementation. Any difference that changes an approved outcome
returns to its functional owner. Historical Nginx-specific directions in
TD-MCP-RUNTIME-001 and TD-HTTP-LOG-REDACTION-001 describe their original
qualified scope. This design does not silently waive them. Under accepted D9, distinguish
unresolved design choices from candidate-bound proof of selected choices;
link the replacement from the affected owners with exact applicability
once the scoped design is sufficiently resolved.
[PR #310](https://github.com/Oxelio/nolia-platform/pull/310) integrated
this scope at `f9ea4e6ddd2c8df2fe261e6603eb404ea57093ad` following the
[accepted pre-integration Validation](https://github.com/Oxelio/nolia-platform/issues/304#issuecomment-7706787267).
The preparation checkpoints below describe their historical state.
The [architecture overview](../architecture/overview.md) owns current
architecture; deployment and broader activation remain separate.

## 1. Responsibilities and boundaries

Keep apps/web as one deployment unit containing the compiled React output
and a pinned official Caddy runtime. Web owns TLS, static serving, exact
routing, safe forwarding, transport protection and technical diagnostics.
Cloudflared owns optional private connectivity; IAM and OAuth retain
authentication/authorization responsibilities. Gateway owns admission,
binding and authoritative MCP execution; protocol host retains isolated
SDK and presentation. No new domain model, application port, event,
transaction store or service abstraction. No new HTTP access to private
Gateway callback, protocol host, database, Redis or Worker.

Use one shared HTTPS route configuration across local and private
access, with environment-specific origin and operator configuration. No
permanent dual proxy. Select a maintained pinned Caddy image after checking
upstream release advisories and its Go toolchain; 2.11.9 is the research
candidate, not a mandated deployment version. Any changed version must
repeat material pinned-image evidence.

## 2. Runtime modes and certificate lifecycle

D12–D13 and D16 supersede the earlier three-mode design. HTTPS is
mandatory for platform client access, including local development.

| Mode           | Canonical Web origin                                    | Web listener | Host access           | Connector       |
| -------------- | ------------------------------------------------------- | ------------ | --------------------- | --------------- |
| Default local  | https://localhost:5173 (configurable port)              | TLS 443      | Loopback TLS mapping  | Absent          |
| Private remote | https://nolia-web.internal (explicit operator hostname) | TLS 443      | No host port required | Explicit opt-in |

No plaintext Web listener and no HTTP-to-HTTPS redirect listener.
Disable automatic redirects without disabling certificate management.
Private routing connects directly to port 443 in Web's container;
a host mapping cannot translate that connection. Select an explicit
least-privilege non-root bind mechanism subject to image/Compose
qualification; do not run privileged or fall back to root. Support
HTTP/1.1 and HTTP/2 over TLS initially; do not enable HTTP/3 or TLS
early data for this scope. No public ACME or public hostnames.

### Compose composition and mode selection

Use the base Compose model for the standard HTTPS local stack, with
one explicit private access override. Keep one Web service and shared
routing configuration. The connector and tunnel network belong
exclusively to the private override. Retain the independent MCP
profile; no redundant tunnel profile or HTTPS enablement overlay.

| Composition             | Intended use                           |
| ----------------------- | -------------------------------------- |
| Base only               | Local HTTPS development and CI default |
| Base + private override | Controlled private remote mode         |

Use descriptive filenames consistent with repository conventions.
Retire compose.https-test.yml, the root experimental Caddyfile, and
any plaintext Web configuration. Reject inconsistent origin, TLS
and tunnel selections. Explicitly replace or remove port mappings
rather than append listeners. Required remote-only settings belong
in the opt-in override; the base model must run without tunnel
secrets. See [Compose merge rules](https://docs.docker.com/reference/compose-file/merge/)
and [interpolation](https://docs.docker.com/reference/compose-file/interpolation/).
Use the same Compose project identity and selected file set throughout
a given environment's lifecycle. Explicitly stop a previous connector
before changing configuration; changing file sets is not proof that
its old container stopped. Do not render secret-bearing configuration
into terminal logs or CI.

Keep the existing single origin semantics. Always align the HTTPS Web origin,
OAuth issuer/resource configuration when enabled, secure cookies, email
landing URLs, frontend relative API routes and trusted proxy settings.
Reject inconsistent TLS/origin configuration before accepting clients;
do not silently downgrade HTTPS or independently change the issuer.
Use secure cookies by default. HTTPS does not enable OAuth/MCP. If existing
issuer credentials would become invalid by changing origins, use an
isolated fixture or explicitly authorized operator migration, not
destructive reset or a second issuer.

Persist Caddy data (including CA private key) in an environment-scoped,
access-controlled volume; keep configuration reproducible and autosave
unnecessary. Do not persist private keys in source, environment examples,
logs or images. Disable admin API and unnecessary dynamic configuration
endpoints, skip automatic installation of trust in the container. Run
non-root with only necessary writable locations. Export only the root
certificate through a documented authenticated local operator procedure;
verify its fingerprint out of band before installing trust. Private CA
trust extends beyond one hostname; install only on intended test devices.
Use normal chain, SAN and expiry checks; no insecure TLS switch or permanent
revocation-check bypass. Qualify Windows/browser trust, leaf renewal across
restart/recreation, backup/recovery and CA replacement/removal. Do not
reuse this CA for MCP workload identity.

### Configuration and persisted state

Treat the externally visible Web origin as an operator-selected value
for the whole environment. The internal listener and published host
port are deployment details, not alternate application origins.
Use existing NOLIA_WEB_ORIGIN semantics for email URLs and the browser
API origin; derive related settings consistently rather than maintain
independent host strings. Preserve existing explicit issuer and MCP
configuration requirements. Do not regenerate credentials or enable
delegated authorization as a side effect of selecting HTTPS.

Keep the existing default local host port 5173, now mapped to TLS 443. Allow an explicitly configured alternative HTTPS host port.
The private origin has no required host publication. Its hostname is
operator configuration, not a hardcoded product domain. Reject
incoherent origin/listener/port selections.

The Web CA data volume is a durable environment asset, unlike
disposable fixture certificates. Keep it across rebuilds and restarts;
use a distinct Compose project and storage for fixtures. Do not
implicitly adopt the experimental CA volume or automatically install
trust on the host. A clean target CA is the default for this pilot;
only a separately planned transfer of existing CA storage may retain
that identity. Root replacement requires an explicit trust migration,
and ordinary leaf renewal does not. The root private key must never be
exported for client trust. See [Caddy automatic HTTPS](https://caddyserver.com/docs/automatic-https).

## 3. Network and forwarding contract

Keep the existing fixed Web identity on mcp-ingress and all current
mcp-exchange/mcp-database isolation. Only Web and cloudflared join a
dedicated opt-in tunnel-ingress network; cloudflared needs outbound
connectivity, no Docker socket, host networking, backend network or
published port. Configure the exact private hostname alias. Avoid exposing
Web's management interface on any network. The private override must preserve the base TLS-only listener and
fail closed on invalid remote configuration without making the base
Compose model require tunnel secrets.

Prefer removing Web from the general data/application network and using
one dedicated Web-to-API/OAuth ingress network with a provisioned exact Web
last-hop address. This is a local topology choice under D3/D5/D6, not an
extra application or business boundary. API/OAuth retain their existing
necessary dependency networks. Use the actual fixed IP on each ingress
network; no trust of arbitrary private ranges. Check IPAM collisions and
Docker network selection. Remove direct host publication of the API in both modes to avoid
bypassing the platform ingress. Existing getting-started instructions
document API/Swagger on port 3000 and hybrid source development.
These plaintext platform client entry points must be migrated,
not maintained as legacy. Preserve legitimate tooling through the HTTPS boundary without
inventing public diagnostic routes.

### Local developer workflow

Select the base HTTPS Compose stack as the supported interactive
end-to-end development environment. Use the existing build/recreate
workflow for changed services. Keep the existing source-process
commands where useful for isolated component debugging, tests and
maintenance; do not retain the old browser-to-plaintext-host-API
workflow as a supported platform entry point. A separate hot-reload
topology is not required for #304. This intentionally changes the
previous hybrid workflow: interactive integrated changes may need
a container rebuild. Docker Compose Watch can be considered later
if needed, without opening another client ingress.

Use the same relative API base in the browser in all supported
platform modes. Remove the hardcoded plaintext localhost API fallback
and update affected examples, origin/cookie settings and email URLs.
Do not start a development server in the deployed Web image.

Retain the existing Swagger UI only for the loopback local HTTPS
stack, using its current /docs prefix, associated specification and
asset paths through the same Caddy ingress. Set the OpenAPI server
to the same origin (relative URL or validated canonical origin).
The current API registers Swagger UI unconditionally and advertises
http://localhost:3000; change that behavior for the target. Disable
Swagger UI registration and its ingress route in private mode; do not
make diagnostic routes remotely reachable merely because Access
restricts enrollment. Keep application route authorization unchanged.
Use one explicit local tooling setting with a safe disabled default
outside the local stack; no new public API or second listener.
The API's OpenAPI generation can remain available to necessary
internal tests/tools. See the upstream
[Swagger UI documentation](https://github.com/fastify/fastify-swagger-ui)
and [Compose Watch](https://docs.docker.com/compose/how-tos/file-watch/).
The exact local build commands and plugin route list belong to
implementation and candidate validation.

| Published port (default)                 | Local HTTPS                     | Private HTTPS                |
| ---------------------------------------- | ------------------------------- | ---------------------------- |
| Web 5173                                 | Loopback HTTPS                  | No host publication required |
| API 3000                                 | No direct publication           | No direct publication        |
| PostgreSQL 5432, Redis 6379              | Keep loopback development tools | Keep loopback operator tools |
| SMTP 1025, Mailpit 8025                  | Keep loopback development tools | Keep loopback operator tools |
| OAuth, MCP Gateway, MCP Protocol, Worker | No published ports              | No published ports           |

D15 does not impose TLS on isolated internal application transport
or isolated operator tools and fixtures. Retain private HTTP between
Web and the appropriate backends and existing MCP workload mTLS.
These networks are not encrypted; the single-host trust assumption
must be revisited for distributed deployment. Do not make any
operator tooling available to cloudflared or to public clients.

Caddy must overwrite forwarding metadata from trusted local context:
actual TLS scheme, preserved canonical Host (including port), and actual
last-hop address. Do not trust client-supplied Forwarded/X-Forwarded-*
or X-Real-IP. Preserve approved Origin and protocol-relevant end-to-end
field semantics, including multiplicity where required, except explicit
trusted-generated fields and the D23–D24 MCP field contract. No
Cloudflare client-IP or IAM identity is inferred from arbitrary headers;
WARP private transport does not establish a trusted HTTP forwarder.

Current API Fastify trustProxy is a boolean and OAuth uses both Fastify
trustProxy and provider.proxy. Merely setting TRUST_PROXY=true in a shared
network does not establish a trusted last hop. Restrict
Fastify trust to the configured Web peer and ensure OAuth's provider-facing
raw request can consume proxy metadata only after that peer/protocol check.
Preserve the issuer's canonical Host handling. Reject invalid or missing
secure ingress identity rather than infer trust from scheme headers alone.
Make trusted-peer configuration explicit and fail closed;
adapt coordinated configuration/tests, with no permissive compatibility
fallback. Preserve legitimate isolated fixtures without making their
transport a supported platform client entry point. Final local implementation details belong to the Developer within
this design; no change to IAM admission or Audit semantics.

## 4. Route contract

Preserve current case-sensitive routes using anchored matchers and
explicit ordering. Do not strip or rewrite matched upstream paths or
queries unless the existing contract already does so. Public path
normalization must not create access to internal endpoints.

| Existing route                                                                      | Destination                          |
| ----------------------------------------------------------------------------------- | ------------------------------------ |
| /api/… and /v1/…                                                                    | API :3000                            |
| /docs and required existing /docs/… routes                                          | API :3000, local HTTPS mode only     |
| /auth, /auth/{existing identifier}, /token, /.well-known/oauth-authorization-server | OAuth :3001                          |
| /oauth/consent/{existing identifier}/decision                                       | OAuth :3001                          |
| /oauth/consent/{existing identifier}                                                | SPA with no-store and no-referrer    |
| /mcp and /.well-known/oauth-protected-resource/mcp (exact)                          | MCP Gateway :3002                    |
| Other frontend paths                                                                | Static file or existing SPA fallback |

Retain existing identifier constraints and current error/fallback behavior.
No direct route to Gateway health/private consume or protocol runtime.
MCP disabled mode and unavailable upstreams must not cause unrelated Web
or API startup failure. Preserve exact public Host/scheme checks for OAuth
and MCP and the original validated resource URI. Use ordinary Docker DNS
or native Caddy dynamic discovery as appropriate; test missing upstreams
and replacement IPs without Web restart. No balancing configuration
beyond one backend per runtime.

## 5. Safe HTTP parsing and admission

D14 assigns generic HTTP transport protection to Web and authoritative
input/protocol/business validation to the owning application boundary.
Neither trusted transport nor proxy validation authorizes an operation.
Overlapping checks protect distinct boundaries; do not duplicate
business or protocol rules in Web.

### Selected enforcement placement (F1)

Retain strict generic rejection for routed Web requests, including
repeated Authorization before forwarding, and authoritative application
checks at each receiving boundary. The Gateway retains raw singleton
validation for the relevant fields (excluding Cookie under D23) and
protocol binding. This is defense in depth,
not a second implementation of MCP or authentication in Caddy.
Use native Caddy matching and ordered routing only. The previously
identified full-field capture and joined-value comparison is the initial
native implementation candidate; the Developer may simplify the local
configuration with equivalent native functionality. Do not normalize
ambiguous credentials, conflate one malformed value with repetition,
or rely on backend behavior after information has been lost.

Source basis: pinned
[header matcher](https://github.com/caddyserver/caddy/blob/v2.11.9/modules/caddyhttp/matchers.go#L1328-L1346),
[placeholder](https://github.com/caddyserver/caddy/blob/v2.11.9/modules/caddyhttp/replacer.go#L72-L79),
[reverse proxy request cloning](https://github.com/caddyserver/caddy/blob/v2.11.9/modules/caddyhttp/reverseproxy/reverseproxy.go#L1642-L1668),
and [official matcher documentation](https://caddyserver.com/docs/caddyfile/matchers).
The current documentation supports native regex capture, placeholders
and CEL; it does not promise a dedicated occurrence-count operator.
The reverse proxy copies header arrays but also processes hop-by-hop
fields. The selected placement and native mechanism are a design choice,
not verified parser equivalence. Preserve the existing early rejection
and safe forwarding contract, canonical Host/scheme and exact trusted
peer rules of section 3; do not weaken API/OAuth protection.

### Native server-only operation disposition (D17–D19)

The [Task #306 candidate evidence](https://github.com/Oxelio/nolia-platform/issues/306#issuecomment-7675002148)
recorded F1 FAIL on Caddy 2.11.9 compiled with Go 1.27.3 under the
previous global rejection requirement. Routed controls rejected repeated
Authorization, including with an absent MCP upstream. Server-wide
OPTIONS * instead returned 200 without a routed access record, whereas
the Nginx baseline returned 400. Go's native server handler processes
that operation before Caddy's configured routes. See
[RFC 9110 section 9.3.7](https://www.rfc-editor.org/rfc/rfc9110.html#section-9.3.7).
The accepted amendment permits that server-only outcome, not application
access with ambiguous credentials. Verify the selected candidate maintains
the server-only boundary and confidentiality; no application dispatch,
credential selection, authentication challenge, admission or business
effect is permitted on this path. Retain all routed-request protection
and approved protocol behavior. The historical failure is not a pass
on the revised contract; a new candidate requires evidence.

### Protocol-aware field semantics and MCP Cookie exclusion (D23)

The [renewed Task #306 candidate evidence](https://github.com/Oxelio/nolia-platform/issues/306#issuecomment-7677610357)
recorded F1 FAIL on the earlier Cookie singleton contract. The candidate
preserved two Cookie fields over HTTP/1.1 but combined them over HTTP/2.
Gateway accepted the combined representation and rejected repeated
lines on public metadata. The revised Authorization and native
server-only controls passed focused checks, not overall qualification.
[RFC 9113 section 8.2.3](https://www.rfc-editor.org/rfc/rfc9113.html#section-8.2.3)
requires coalescing Cookie for generic application or HTTP/1.1 delivery.

Under accepted D23, retain both listener protocols. On the exact
MCP resource and protected-resource metadata routes, remove ordinary
Cookie headers before forwarding to Gateway (trailers follow D24). Gateway ignores any
received Cookie without parsing or selecting it and removes Cookie
alone from its singleton set. Cookie confers no MCP authority and
must not enter the private protocol request or diagnostics.
Do not attempt to reconstruct HTTP/2 Cookie line count. Keep generic
HTTP validity and resource bounds, exact trusted-peer/origin checks,
the other applicable singleton fields, protocol binding and strict
Authorization rejection. API/OAuth cookie transport and existing
session/consent handling remain unchanged.

Qualify the revised candidate with ordinary regression evidence:
otherwise valid MCP requests retain the same outcome regardless of
irrelevant Cookie representation; no cookie-derived credential or
authority, private propagation or log leakage; existing Authorization,
other boundary and approved admission/Audit checks remain effective;
API/OAuth session/consent behavior is preserved. Use both supported
client protocols and the existing candidate test infrastructure.
The previous F1 failure remains a failure of its prior contract,
not a PASS on D23.

### Separate initial-header and trailer authority (D24)

The [D23 candidate evidence](https://github.com/Oxelio/nolia-platform/issues/306#issuecomment-7678010010)
recorded scoped PASS for ordinary Cookie exclusion, retained API/OAuth
cookies and Gateway credential/projection checks, but F1 FAIL on the
previous Web exclusion contract: an HTTP/1.1 Cookie trailer reached
the isolated upstream. The corresponding HTTP/2 fixture delivered
no trailer. Native reverse-proxy header filtering is not a universal
trailer filter. See
[RFC 9110 section 6.5](https://www.rfc-editor.org/rfc/rfc9110.html#section-6.5).

Retain ordinary-header Cookie removal on both exact MCP routes.
Standard intermediaries may discard or transport trailers without
promoting them into initial headers. Do not promise that arbitrary
trailer bytes never reach the Gateway transport. No trailer value may
provide credentials, routing, protocol binding, private projection,
persistence or diagnostics. On supported MCP POST, after complete
bounded reception and before trusted exchange/invocation or dispatch,
reject a nonempty trailer section actually received with a sanitized
protocol rejection, without admission, challenge or denial fact.
Preserve existing initial-header checks and trust/readiness/method/
content/body/error precedence, generic framing and resource limits,
original deadline and capacity. Otherwise valid bounded unknown-length
bodies without trailers remain supported. Public metadata remains
non-dispatching and independent of body collection; it must not
derive authority from or reflect trailers. No extra metadata buffering
stage merely to detect irrelevant trailers. API/OAuth behavior remains
unchanged.

Ordinary candidate evidence must demonstrate complete bounded reception,
no trailer-derived authority or private propagation, rejection at the
receiving boundary when trailers are present on a supported POST,
confidential diagnostics and unchanged supported header/body behavior.
Do not infer original trailer multiplicity after legitimate intermediary
discard or demand identical rejection status for unsupported trailer
representations. Retain AC-14/15 and the earlier F1 regression checks.
The three prior F1 failures are not passes on this revised contract.

Under D9, qualify the actual selected image/configuration in normal
candidate implementation and independent review/validation. Retain the
existing regression assertions for distinction between duplicate and
single malformed Authorization, early rejection even when an upstream
is unavailable, trusted forwarding and the approved MCP AC-14/15.
No standalone experiment, custom plugin, second proxy, or ad hoc
application-level reconstruction of information lost at Web.
If the native guard cannot satisfy the contract cleanly, stop and return
to Architecture Design under D11; no silent change of enforcement
placement or acceptance criteria. No security-sensitive configuration
is considered qualified from documentation alone.

## 6. Resource bounds and no replay

Preserve baseline body limits
(32 KiB MCP; 56 KiB OAuth; ordinary Nginx default 1 MiB elsewhere),
including actual API/OAuth application-level limits. Bound header size,
read time, request memory and concurrent ingress usage proportionally;
qualify changes to transport deadlines rather than assume that Nginx
inactivity timeout equals Go total read timeout. Use explicit MCP
connect/write/read bounds consistent with the existing 2 s / 8 s / 8 s
upstream values and the authoritative Gateway budget. Do not increase the
Gateway deadline or invocation capacity to accommodate the proxy.

### Selected reception design (F2)

Retain Caddy's native bounded body limit and finite request buffering
for ordinary MCP uploads; do not introduce unlimited buffering.
The upstream [reverse proxy documentation](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy)
describes finite buffering and special incremental delivery behavior.
Pinned [body limit](https://github.com/caddyserver/caddy/blob/v2.11.9/modules/caddyhttp/requestbody/requestbody.go#L69-L78)
and [buffering source](https://github.com/caddyserver/caddy/blob/v2.11.9/modules/caddyhttp/reverseproxy/reverseproxy.go#L1580-L1614)
show why buffering alone does not establish a complete-valid-body
boundary on every failed or interrupted read. Do not make trusted
processing capacity depend on that assumption.

Select D10's bounded reception stage in the existing Gateway HTTP
adapter, in addition to generic Web transport protection. Reuse
transport.ts body collection and ingress.ts binding; no additional
runtime, generic pipeline, protocol parser or queue. Separate
reception from exchange/invocation accounting. The Web buffer remains
a transport protection, not the authority for request validity.

| Resource                                | Initial target                                                                                   |
| --------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Public Gateway connections              | Retain existing cap 32                                                                           |
| Public header limit / header timeout    | Retain 8 KiB / 2 s                                                                               |
| External body                           | Retain 32 KiB maximum                                                                            |
| Concurrent receiving/binding requests   | At most 8, separately accounted within the existing connection cap                               |
| Concurrent trusted public exchanges     | Retain 8                                                                                         |
| Concurrent invocations / execution      | Retain existing contract and execution limits                                                    |
| Gateway budget                          | Retain original 6 s monotonic budget from entry to the Gateway transport; no reset at transition |
| Private exchange / workload / DB limits | Unchanged                                                                                        |

Eight receiving buffers of 32 KiB are 256 KiB of raw body storage,
not a heap/RSS estimate. Account for retained data at transition,
parser objects, sockets and proxy buffers. Keep the existing Gateway
container resource envelope and explicit timeout/connection bounds;
qualify actual consumption and overload behavior on the candidate.
The public connection cap, CPU and memory are shared. This design
protects the trusted exchange/invocation counters from incomplete
uploads but does not promise dedicated physical connections or
absolute availability under overload. Preserve the existing bounded
temporary-failure outcome rather than queue or grant extra capacity.
If material availability/resource regression remains, return to
Architecture Design; do not merely increase limits.

Keep trust, singleton and readiness/overload precedence of the
current HTTP adapter. Reserve bounded reception capacity before
reading a supported request; release only once its reception work
has actually settled. A complete valid bounded body and binding,
including the D24 received-trailer disposition, must exist before
transferring to a trusted exchange. Check remaining
budget, readiness, cancellation and exchange availability at the
transition. Transfer accounting without a gap or duplicate ownership;
when unavailable return the existing sanitized temporary failure.
Public metadata remains independent of body collection and retains
its bounded exchange accounting. Invalid, incomplete, oversized or
cancelled reception must not reserve an invocation or dispatch
business work. Preserve existing status and protocol semantics,
including accepted finite MCP request profile; do not create a new
business rule from Caddy incremental behavior. Preserve independent
execution settlement after disconnect and callback isolation.
No extension of the authoritative request deadline; transport
receipt and final socket accounting remain bounded. Node
[HTTP API](https://nodejs.org/api/http.html) documents separate
request/header timeouts and connection checks; retain an explicit
monotonic budget rather than relying solely on periodic HTTP timeouts.

This is the selected technical boundary within accepted D10, not
evidence that the new envelope meets runtime requirements. There is
one target implementation, not a Web-only and Gateway-reception
fallback pair. The precise local counter and lifecycle implementation
belongs to the Developer. The real candidate must demonstrate
bounded reception, accepted profile compatibility, resource limits,
deadline/cancellation, and no regression of trusted execution isolation
before integration. Failure or unavailable material evidence stops
the migration under D11.

### Upstream delivery

Use HTTP/1.1 upstream with zero load-balancer retries. Select upstream
keepalive off initially for MCP (and mutating API/OAuth paths; simplest
coherent initial policy is no upstream reuse), removing the reused
connection condition for Go transport retries. Do not let untrusted
Idempotency-Key/X-Idempotency-Key create retry authority; strip them on
MCP if unused by the approved contract. See
[Go Transport](https://pkg.go.dev/net/http#Transport) and
[Caddy transport](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy).
No automatic replay after an uncertain result. Single-use invocation
references do not provide cross-request idempotency. Validate actual
upstream attempt counts after pre-write failures, partial writes and
post-admission disconnects, including adversarial idempotency headers.

Preserve finite Gateway response handling and avoid additional full
response buffering. Do not use flush_interval -1 merely to emulate
Nginx proxy_buffering off: it can suppress cancellation
([upstream #6666](https://github.com/caddyserver/caddy/issues/6666)).
Keep normal cancellation and bounded delivery; test client disconnect
before/after commit, slow responses and Gateway capacity release.
Do not claim exactly-once execution for repeated client requests.

## 7. Confidential diagnostics

D19 permits native server-only operations without a routed access record.
It does not waive confidentiality for any sink or safe diagnostics for
routed requests. Reuse the confidentiality objective
of TD-HTTP-LOG-REDACTION-001, not its Nginx configuration. Verification
links use a fragment today, but arbitrary request input, OAuth state,
consent identifiers, credentials and response headers remain sensitive.
Use one safe runtime configuration in local and remote modes.

Native Caddy access log filters must remove entire raw request,
resp_headers, user_id, write_error and other unreviewed fields.
Preserve safe timestamp, status, duration, request correlation,
constant route classification, allowlisted method and safe upstream
diagnostic information where available. No raw URI, referrer, arbitrary
method, client IP, body or arbitrary error text. Derive fields from
trusted route/response context, not client identifiers. If an exact safe
upstream timing field is unavailable, choose an equivalent bounded
diagnostic rather than copy a raw object.

Pinned Caddy
[FilterEncoder](https://github.com/caddyserver/caddy/blob/v2.11.9/modules/logging/filterencoder.go)
cannot filter the fundamental msg field directly. HTTP error messages can
include arbitrary underlying error text. Candidate: separate access and
runtime namespaces, explicitly suppress unsafe request-associated error
messages/sinks or omit the message at the wrapped JSON encoder level
([encoder configuration](https://github.com/caddyserver/caddy/blob/v2.11.9/modules/logging/encoders.go)),
remove request-bearing structured error fields and preserve safe outcome
and process diagnostics. Do not enable debug/trace/log_credentials.
Do not assume the access filter applies to runtime/parser/startup logs.
Verify actual logger routing, all sinks, malformed early requests and
error paths; strict schema checks prevent new arbitrary fields entering
access output. No post-write secret scrubbing or generic redactor.

### Selected diagnostics policy under D9

Select native structured access records with a closed safe-field schema,
a named access logger and independent runtime logging policy. Prefer
constant route labels rather than reconstructing routes from client
input. Suppress request-associated diagnostics whose fields or messages
cannot be made safe before emission; retain reviewed process and
lifecycle diagnostics and safe status/duration records. Unreviewed
logger namespaces must not inherit unrestricted output. Keep one policy
for all operating modes. No additional logging service, custom encoder,
or post-write cleanup.

The [logging pipeline](https://caddyserver.com/docs/logging) documents
logger namespace selection, encoders and writers;
[log](https://caddyserver.com/docs/caddyfile/directives/log) documents
native filter encoding and output configuration; [log_append](https://caddyserver.com/docs/caddyfile/directives/log_append)
supports static fields. The latter's body placeholders are diagnostic
features, not an acceptable production source of log data. Selecting
a filtered access logger alone is insufficient because default/runtime
routing can be separate. Use the existing pinned-source observation
about fundamental message fields when selecting safe runtime output.
These are supported native mechanisms, not a proof of the resulting
configuration.

F3's design policy is selected. Allocate actual native configuration
and mandatory confidentiality/diagnostic usefulness evidence to the
ordinary candidate Implementation, independent Security Review and
Validation gates under D9, consistent with the scoped precedent in
TD-HTTP-LOG-REDACTION-001. This disposition does not establish F3 PASS,
authorize implementation before overall Readiness, or permit unsafe
logs. If the selected policy cannot be realized cleanly, return to
Technical Design; no integration on missing or failed material evidence.

## 8. Private access and operations

Reuse the named tunnel only with explicitly selected TLS mode, dedicated
network and environment-supplied token. Avoid echoing secrets in commands,
Compose output, process arguments, CI or issue comments. Use secret
storage appropriate to local Docker; document start, stop, connector
restart, token rotation, revoke and teardown. No Docker API access or
public hostname route. Document operator preflight, not automatic
management of a personal Cloudflare account from repository code.

Preserve owner-only WARP enrollment/profile and Access policy on the
exact private hostname TCP 443, with TLS inspection disabled for the
pilot. Cloudflare Access is not Nolia IAM. A private Access application
does not by itself deny destinations outside that application. Default
private traffic deny was observed disabled; assess the actual account
policy order and scope before connection. Establish scoped denial
outside the approved route/port without changing unrelated account
policy; if an account-wide deny is necessary, obtain separate authority.
See [private application](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/non-http/self-hosted-private-app/)
and [private hostname routing](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/private-net/cloudflared/connect-private-hostname/).
The Cloudflare SNI selector alone does not cover arbitrary non-TLS ports;
origin listener/network restriction is mandatory. Remove remote TCP 8080
after HTTPS is qualified and verify there is no alternate route to it.
Under revised D21–D22, Work #304 retains actual private development
qualification and controlled activation of the existing named tunnel.
Validate local configuration and topology first with isolated fixtures.
Then obtain actual owner-only WARP/Access, trusted HTTPS, effective
positive/negative isolation and lifecycle evidence using synthetic data
and explicitly authorized operator actions. Confirm the intended
private hostname and port, enrolled identity/device, denial outside
scope, connector stop/restart behavior and absence of direct backend
exposure. Do not infer effective policy from configuration alone.
The specifically accepted residual risks under D21/D25 and D26 do not
by themselves postpone the bounded pilot; section 11 records the separate
artifact dispositions and remaining evidence. No public ingress,
production use, real-account MCP exposure or hosted-client qualification.
Do not place live tunnel credentials in CI or qualification artifacts.
If the private boundary cannot be established, stop under D11.

## 9. Migration and compatibility

No schema change, IAM data reset, OAuth key rotation or workload PKI
migration is required by the ingress change itself. Keep business
volumes and credential identities. Use isolated synthetic Compose
projects for evidence. Preserve the existing experimental commits as
Git history. Replace Nginx in apps/web and remove root experiment
Caddyfile/compose overlay, intermediate network and diagnostic route
once the canonical HTTPS replacement is available. Replace Nginx-specific TLS
snippet mounts and fixture logic, and update the existing Web smoke CI
step to target ingress guarantees; do not change unrelated delivery
policy. Inventory references across scripts, guides, Compose and
workflows; retain justified local tool ports. Do not keep old Nginx
configuration or a permanent dual-runtime test dependency after
replacement; a differential reference may use the pinned baseline image
during qualification.

Mandatory HTTPS and certificate storage are intentional
operational compatibility changes. Stop the old connector before
switching topology, validate the target with tunnel off, then validate
private configuration/lifecycle in isolated fixtures and conduct the
authorized private development qualification in #304. Associated
operator route/trust changes remain explicit actions; production
artifact remediation belongs to #309. No unscoped docker compose
down -v. Rollback: stop/disconnect tunnel,
restore a coherent prior image/configuration and compatible origin/keys;
restore only necessary operator routes/trust after authorization. Do
not revert a confirmed business effect. Document separate operator
actions for removing the experimental Caddy volumes and root trust.
Synchronize current-state owners only with integrated effect.

### Clean replacement and test ownership

The maintainer reaffirmed that permanent legacy compatibility is not a
goal and internal breaking configuration changes are acceptable within
the authorized scope. Do not retain obsolete runtime branches, adapters,
configuration keys or alternative ingress implementations merely to
avoid changing their consumers. Update affected consumers together.
This does not authorize removal of approved product behavior, existing
credential/data guarantees or independently required validation.

Remove the experimental ingress artifacts and Nginx-specific
implementation once their replacement is qualified. Preserve the
confidentiality and runtime regression requirements in tests of the
actual replacement, not a second permanently maintained proxy.
Retain rollback through Git/release history rather than parallel
production paths. Test code has engineering value independently of
whether it executes in a production container.

For this Work, audit affected Compose files, Docker build inputs,
runtime image contents, configuration examples, guides, test fixtures,
dependencies and CI references. Remove superseded artifacts together
with their consumers and unused dependencies; consolidate redundant
tests only when their material assertions remain covered at the
appropriate boundary. Verify the production image excludes unnecessary
test and development artifacts. Do not infer this property merely
from a multi-stage build or a production-only dependency install.

Repository-wide retirement of historical feasibility probes, unrelated
test infrastructure and coverage accounting is owned by
[Work #305](https://github.com/Oxelio/nolia-platform/issues/305). In
particular, the current repository-validation workflow still executes
the historical delegated-authorization and MCP spikes and merges their
coverage. Removing their directories alone would break validation.
Assess evidence equivalence against current runtime tests, historical
references and the current quality gate before retiring them. Preserve
durable rationale and necessary evidence references through Git history
and authoritative documentation. Do not delete effective validation
merely because it does not ship in production.

### Affected ownership and migration inventory

The focused main search at the preparation baseline identifies the
following affected owners and implementation consumers. Refresh this
inventory against the actual candidate, including references missed by
search indexing.

| Area                                                                          | Disposition when the qualified replacement is integrated                                                                                                       |
| ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| apps/web/Dockerfile and nginx.conf                                            | Replace runtime/configuration; remove obsolete Nginx files                                                                                                     |
| Root Caddyfile and compose.https-test.yml                                     | Retire the experiment in favor of the single Web runtime                                                                                                       |
| apps/web/test/nginx-log-confidentiality.sh and repository-validation workflow | Preserve the confidentiality objective on the actual replacement image; remove the obsolete image-specific harness only after equivalent evidence is available |
| scripts/run-oauth-runtime-smoke.test.ts                                       | Replace the Nginx-specific TLS fixture; retain coordinated runtime behavior and evidence                                                                       |
| TD-MCP-RUNTIME-001 and TD-HTTP-LOG-REDACTION-001                              | Explicitly reconcile scoped ingress implementation constraints after the remaining design findings are resolved                                                |
| Current architecture overview, backend runtime operations and getting started | Synchronize effective runtime and operator instructions only with integrated effect                                                                            |
| TD-MCP-001, TD-OAUTH-001 and TD-EMAIL-VERIFICATION-001                        | Distinguish original scoped evidence and historical references from still-applicable target constraints; reference the replacement where needed                |
| SF-EMAIL-VERIFICATION-001                                                     | Its Nginx reference limits historical approval authority; no functional amendment is required                                                                  |

Do not mechanically replace every mention of Nginx with Caddy. A reference
to an original approval or historical implementation is not a dependency
on the previous technology. Do not retain obsolete executable artifacts
merely to keep a historical link valid; use exact Git references when
needed. The unrelated historical OAuth/MCP spike CI and coverage
retirement belongs to #305, not to this ingress migration.

### Rollout allocation

Separate repository integration from local operator changes. The
repository change delivers the replacement configuration and documents
its supported modes; it must not contact the personal Cloudflare account
or modify device trust automatically. First establish a coherent
local HTTPS candidate and isolated private configuration fixtures,
then conduct actual private-development qualification and controlled
activation within #304 after the applicable evidence and operator
authorization. #309 owns production artifact remediation only.
Preserve the previous
release and required configuration for rollback. Remove experimental
source files when their replacement is integrated; retire external
routes, experimental volumes and client trust only as explicit
operator actions after confirming the corresponding dependencies.
Changing the Compose project identity or removing volumes is not an
acceptable default migration mechanism.

Update the existing getting-started and backend runtime operations
guides with the new modes, keep local Swagger and supported source-debugging
and Compose development instructions accurate, and adapt the existing OAuth runtime smoke
fixture to the new TLS configuration. Keep CI independent of the
private tunnel account and its credentials.

## 10. Validation allocation

Use [testing](../development/testing.md) and the existing candidate-bound
CI. The maintainer discontinued the independent feasibility spike.
This does not waive F1–F3, establish equivalence or authorize a different
execution path for the discontinued experiment. Apply D9: F1–F3 have
selected design dispositions with mandatory candidate-bound evidence.
The selected design does not establish runtime equivalence. Ordinary candidate
regression, review and operational evidence remain required when the
Work is eligible for those activities. Record exact
image/version information and evidence limitations; a changed image
requires reassessment of material differences.

| Boundary             | Candidate evidence                                                                                                                                                                                                                                                    |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ingress image        | Configuration validation, static SPA/assets, exact paths and normalization, consent response headers, missing/upstream replacement, no unintended endpoints, non-root and storage/admin restrictions                                                                  |
| HTTP security        | Duplicate/malformed distinction, hostile Connection/framing/trailers, HTTP/1.1 and HTTP/2, trusted peer and generated metadata, no direct-origin spoofing                                                                                                             |
| Transport            | Limit edges and unknown length, slow upload, bounded upstream occupancy, abort/deadline, no replay, bounded response and resource use                                                                                                                                 |
| Diagnostics          | Existing synthetic canary suite adapted to actual image and all sinks, strict safe-field schema and useful failure diagnostics                                                                                                                                        |
| Coordinated behavior | pnpm ci:test:oauth-runtime (adapt the TLS fixture, preserve all journeys), pnpm ci:test:integration as applicable, Gateway and MCP suites, Web/API/OAuth regressions, canonical issuer/cookies/email confirmation                                                     |
| Compose / PKI        | Default HTTPS startup without tunnel credentials, no plaintext listener or redirect, secure cookies, no direct API publication, invalid origin/tunnel configuration fails closed, local/private TLS trust, restart/recreation, unchanged data and workload identities |
| Private connectivity | Local configuration, topology and lifecycle with isolated synthetic fixtures; actual owner-only WARP/Access and HTTPS trust, positive/negative policy and lifecycle evidence, authorized private-development activation in #304                                       |
| Integration          | Independent Code, Architecture, Functional Compliance and Security/Operational reviews; repository validation and current-state documentation synchronization                                                                                                         |

Verify documentation links, formatting and git diff --check per project
policy. No hosted ChatGPT qualification or real-account activation is
satisfied by this plan; Work #302 remains separate.

## 11. Preparation findings and sequencing

| Finding                                       | Design disposition                                                                                                                                     | Execution evidence                                                |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| F1 — HTTP forwarding and singleton protection | D17–D18/D23–D24: routed guard, independent receiving checks, bounded server-only exception, ordinary Cookie exclusion and trailer authority; section 5 | Three prior contract FAIL results retained; D24 candidate NOT RUN |
| F2 — Full bounded reception and no replay     | Selected finite proxy buffering and bounded existing Gateway reception stage with independent accounting; section 6                                    | NOT RUN                                                           |
| F3 — Confidential diagnostics                 | D19: native safe access projection and separate runtime policy; no universal native-operation access record; section 7                                 | NOT RUN                                                           |
| Local HTTPS tooling                           | Selected Compose interactive development and local-only HTTPS Swagger; section 3                                                                       | NOT RUN                                                           |

### Image eligibility (D20)

Assessment on 2026-12-13 (documentary/source evidence, not a new
runtime test):

- The [failed Task #306 candidate](https://github.com/Oxelio/nolia-platform/issues/306#issuecomment-7675002148)
  identifies Caddy 2.11.9, Go 1.27.3 and the official image index
  `sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0`.
- The upstream [latest release](https://github.com/caddyserver/caddy/releases/tag/v2.11.9)
  is still 2.11.9 (2026-11-05). The official
  [image definition](https://github.com/caddyserver/caddy-docker/blob/d322e6686bbce5622d98a04c84fadd43b5eb8c58/2.11/alpine/Dockerfile)
  installs the checksummed precompiled release binary, rather than
  compiling Caddy using a current Go toolchain. The current
  [Docker Official Images manifest](https://github.com/docker-library/official-images/blob/master/library/caddy)
  maps the Linux stable tags to that same packaging commit.
  Updating the Alpine base or changing among those tags does not,
  by itself, replace Go's compiled standard library.
- Go's [release history](https://go.dev/doc/devel/release#go1.27.0)
  records security releases 1.27.4 (2026-11-10) and 1.27.5
  (2026-12-08). The [Go advisory GO-2026-6859](https://pkg.go.dev/vuln/GO-2026-6859)
  (CVE-2026-97054) covers HTTP/1 server availability and body-limit
  handling in the tested Go version. The selected design uses
  HTTP/1 and Caddy's
  [request body limiter](https://github.com/caddyserver/caddy/blob/v2.11.9/modules/caddyhttp/requestbody/requestbody.go),
  which uses the affected standard-library API. This is a material
  applicability concern; exact exploitability of Nolia is not
  established. No safe exclusion is demonstrated. Other December
  fixes concern JSON, MIME and HTTP processing; their detailed
  reachability depends on the actual binary and configuration.
- No current registry digest or replacement binary has been
  independently obtained in this preparation activity. The official
  manifest/source and the Developer's artifact evidence do not
  establish a patched eligible Linux artifact. A fully current image
  and dependency advisory assessment remains necessary.

### Accepted disposition under revised D21–D22 and D25

The pre-amendment official artifact policy was BLOCKED. The maintainer
has accepted a temporary exception limited to the exact official Caddy
2.11.9 image index and the two separately accepted advisories
GO-2026-6859 and GO-2026-7051, for loopback
development, disposable synthetic CI/validation and the intended
owner-only private WARP/Access development environment. The
[scope correction](https://github.com/Oxelio/nolia-platform/issues/304#issuecomment-7675524196)
supersedes the previous local-only allocation. No general production
eligibility has been established. No custom build is authorized.
Assess other applicable findings; reassess on artifact, advisory or
exposure changes. Pin version and digest and verify actual build
metadata. Do not treat other known or new findings as accepted.

Retain HTTPS-only ingress and all mandatory F1–F3 candidate evidence,
CI and independent reviews. Keep cloudflared opt-in; validate the
private configuration with isolated fixtures before actual owner-only
private development qualification and controlled activation in #304.
Apply D3 and section 8, including effective private access restrictions,
trusted TLS, synthetic qualification and authorized operator actions.
No default active connector, public exposure, broader enrollment,
production use or deployed real-account MCP access under this
exception. Document the restriction and both tracked residual risks in
developer/operator instructions and effective architecture at integration.

[Work #309](https://github.com/Oxelio/nolia-platform/issues/309) owns
tracking and remediation of production artifact eligibility. Prefer
an eligible updated official image; if none is available when
production becomes necessary, return to Architecture Design for a
separately accepted decision on delaying production or building
unmodified standard Caddy. #309 is not a prerequisite to qualified
private development activation. No vulnerability-specific reproduction
is required to establish that the two known advisories remain tracked.
Preserve ordinary candidate validation and existing repository quality
requirements. Source integration and publication remain separate from
actual deployment and activation authority.

### Renewed preparation — advisory triage and evidence boundary

Documentary triage on 2026-12-13 confirms the upstream release remains
Caddy 2.11.9. The initial exception was GO-2026-6859 only; D25 separately
extends it to GO-2026-7051 as recorded below. The Go team
[November security announcement](https://www.openwall.com/lists/oss-security/2026/11/10/28)
also identifies toolchain/build-input fixes; the selected official
precompiled distribution does not compile untrusted Go sources in
the Nolia runtime. This is a scope distinction, not a provenance audit.

The [December security announcement](https://www.openwall.com/lists/oss-security/2026/12/08/7)
identifies additional issues in HTTP client proxy handling, hostname
processing, JSON decoding, MIME/form parsing and the standard-library
reverse proxy. The intended configuration uses fixed internal
upstreams, no external forward proxy, no externally writable admin
configuration and Caddy's own HTTP routing/reverse proxy. These
constraints narrow potential applicability; they do not prove that
every affected code path is absent from the actual image. No additional
advisory is accepted by implication.

### Candidate artifact assessment and D25 risk acceptance

The [D23 implementation evidence](https://github.com/Oxelio/nolia-platform/issues/306#issuecomment-7678010010)
identifies the same pinned official Caddy 2.11.9 image index, Go 1.27.3,
x/net v0.60.0, CertMagic v0.25.6 and Alpine 3.24.4. The Developer
queried OSV against 149 Go inventory entries and 20 Alpine source
package versions. The reported separate
[GO-2026-7051 / CVE-2026-97044](https://pkg.go.dev/vuln/GO-2026-7051)
availability issue has source reachability in the TLS path; the
reported fixed x/net version is v0.64.0. No measured exploitability
or verified mitigation is established. The other version-match
dispositions in that evidence remain conditional on the assessed
configuration and require independent Security Review.

The [human acceptance relay](https://github.com/Oxelio/nolia-platform/issues/304#issuecomment-7678357101)
records D25 as a separate temporary risk acceptance for GO-2026-7051
on this artifact, in exactly the D21–D22 bounded development scope.
GO-2026-6859 remains separately accepted. Preserve actual private
isolation, trust, resource bounds, normal recovery and all applicable
reviews. These controls do not establish remediation or guarantee
availability. No production or public use, blanket waiver or custom
compilation. #309 tracks both findings for remediation before production.
Reassess if artifact, advisories or exposure change.

The Developer must identify the actual pinned runtime and assess
applicable Caddy, Go, dependency and base-image advisories as part of
ordinary candidate implementation and independent Security Review.
Record applicability and outstanding material findings, without
vulnerability-specific reproduction. The #309 record carries production
remediation of the two specifically accepted residual risks, not all unknown
security findings. Other material unresolved security findings stop
qualified integration/private activation and return to the proper
owner if a new risk disposition is required. No additional build
strategy or architecture decision is delegated to the Developer.

At the earlier D24–D25 preparation checkpoint, the execution scope and
evidence destinations were selected.
All three prior F1 failures remain historical. The latest candidate has
scoped passing ordinary D23 headers, Authorization, Gateway reception
and Web diagnostics checks. D24 candidate F1, complete F2/F3,
independent reviews and actual private development qualification remain
outstanding.
Readiness determines permission to implement, not eligibility for
unqualified external activation.

The prior dual-proxy test and source inspection cannot establish runtime
equivalence. The independent spike remains discontinued; no substitute
execution is commissioned. D9 permits candidate evidence for these
selected designs. If a candidate cannot implement them cleanly, or
requires a new material structural/functional decision, stop and return
to the owning activity under D11. No unauthorized workaround or
reduction of evidence is permitted.

The scoped ingress-specific directions in TD-MCP-RUNTIME-001 and
TD-HTTP-LOG-REDACTION-001 have been reconciled. The authorized execution
plan is recorded in the native Task Sub-issues of Work #304. Readiness
and execution authority remain with the applicable Method gates and
operational owners, not this Technical Design. At that earlier preparation checkpoint, F2/F3 and the revised candidate
were unqualified and the Developer's candidate was still uncommitted.
The subsequent implementation and review evidence is recorded in #308
and #304; the D26 amendment requires renewed Readiness.

### Renewed preparation — D26 connector eligibility and diagnostics

The [D26 human acceptance relay](https://github.com/Oxelio/nolia-platform/issues/304#issuecomment-7686522498)
records the separate bounded connector risk disposition. The
[Developer artifact inventory](https://github.com/Oxelio/nolia-platform/issues/308#issuecomment-7685612954)
and [renewed independent review](https://github.com/Oxelio/nolia-platform/issues/304#issuecomment-7685824869)
provide candidate-bound evidence and its limitations.

- Official cloudflared 2026.12.0 image index:
  `sha256:cfe98613e211b393c5dd7dfd7adc4d302a16d87d7601b5f193edf343cc1e0254`.
- Qualified scope candidate platform: Linux/amd64, manifest
  `sha256:a6be94f4f1c8099e26560097c16155037e23764ac60c1bfb1274a1bf3a01a096`.
  Compiled Go 1.27.4, x/net v0.62.0. The inventory records source revision
  and dirty build marker; source inspection is not complete binary
  provenance. No patched official artifact was established on 2026-12-14.
  Linux arm64 is outside this assessed exception.
- [GO-2026-7038](https://pkg.go.dev/vuln/GO-2026-7038):
  standard-library JSON decoding in configuration update remains
  reachable through the authenticated edge. Actual adversarial input
  constraints are unverified. Not all JSON paths use that decoder.
- [GO-2026-7051](https://pkg.go.dev/vuln/GO-2026-7051):
  the private TCP origin path conditionally avoids the HTTP/IDNA client
  path; whole-binary non-applicability is not established.

Only these two connector risks receive D26 disposition. The other
inventory findings remain subject to the assessed configuration and
independent Security Review. No measured exploitability or verified
mitigation is asserted. Recheck official artifact availability and
material advisory matches at candidate qualification and before
activation; reassess on changes. Prefer a patched eligible official
artifact with applicable requalification.
[Work #311](https://github.com/Oxelio/nolia-platform/issues/311) tracks connector
findings and remediation separately from #309's existing Caddy scope.

The selected local correction is the native cloudflared metrics bind
option, explicitly restricted to container loopback (for example
`--metrics 127.0.0.1:20241` in the tunnel invocation). No published
diagnostics port, additional proxy or service. Preserve the dedicated
tunnel network, token-file secret, non-root and capability restrictions.
The [official metrics documentation](https://developers.cloudflare.com/tunnel/observability/)
and [recorded source revision](https://github.com/cloudflare/cloudflared/blob/735442ba3f83806cb7e9c350d94b1b3904de1638/metrics/metrics.go)
explain the default container listener and native binding mechanism.
The correction does not remediate edge configuration decoding.

In Task #308, use the actual pinned image and isolated synthetic
fixtures to establish effective listener binding, absence of host
publication and denial from an adjacent container while retaining
ordinary startup/secret handling evidence. Do not equate a failed
startup or absent listener with proof of an effective loopback bind.
If positive bind evidence needs an authorized live connection,
record the limitation and retain that obligation for the controlled
qualification; do not introduce a real credential into CI. Inspect
effective proxy environment and management boundary, without disclosing
tokens or raw secret-bearing configuration. No vulnerability
reproduction or custom build is required.

Apply section 8 and D26 during separately authorized private
qualification: approved enrolled device, trusted HTTPS (including
intended Windows/browser trust without bypass), effective allow and
deny evidence, no direct backend or remote diagnostic reachability,
and connector stop/restart/recovery and rollback evidence. A profile
or unpublished port alone is insufficient. Do not infer activation
authority from the risk decision. Preserve all prior review and
validation requirements and stop on missing essential isolation
evidence or new material risk. Work #304 retains the private pilot;
the Caddy exceptions and #309 allocation are unchanged.

The prior candidate `290eddb45abcefce79bb5dacbbc5037e0f3767e7`
passed the five scoped review corrections and coordinated CI, but
SEC-01 remained open. The D26 implementation delta was reviewed and validated on the integrated
candidate. The [final qualification record](https://github.com/Oxelio/nolia-platform/issues/308#issuecomment-7706765380)
records the actual bounded private-development and local-mode return
evidence and its limitations. The [pre-integration Validation](https://github.com/Oxelio/nolia-platform/issues/304#issuecomment-7706787267)
was accepted. No earlier F1 failure is overwritten. The accepted residual
risks remain open; this is not production eligibility.
