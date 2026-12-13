# Technical Design — Single Web ingress and secure private access

**Identifier:** TD-WEB-INGRESS-001

**Artifact status:** In preparation — source-based design dispositions refined; F1 and F2 decisions remain open

**Content status:** Proposed Target (implements an Accepted structural scope;
not effective Current Truth)

**Document type:** Technical Design

**Domain:** Web ingress / Runtime security / Operations

## Work context and authority

[Work #304](https://github.com/Oxelio/nolia-platform/issues/304) —
Architecture Change / Complex. [ADR-0017](../architecture/decisions/0017-single-web-ingress-and-private-access.md)
owns accepted D1–D11 and rationale. Resolve owners through the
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
Do not overwrite current architecture before integration.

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

Use one shared route configuration across local HTTP and HTTPS, with
environment/mode-specific listeners and operator configuration. No
permanent dual proxy. Select a maintained pinned Caddy image after checking
upstream release advisories and its Go toolchain; 2.11.9 is the research
candidate, not a mandated deployment version. Any changed version must
repeat material pinned-image evidence.

## 2. Runtime modes and certificate lifecycle

| Mode | Canonical Web origin | Web listener | Host access | Connector |
| --- | --- | --- | --- | --- |
| Default local | http://localhost:5173 (configurable port) | HTTP 8080 | Loopback mapping | Absent |
| Local secure | Explicit local HTTPS origin (e.g. https://localhost:8443) | TLS 443 | Loopback TLS mapping | Absent |
| Private remote | https://nolia-web.internal (explicit operator hostname) | TLS 443 | No host port required | Explicit opt-in |

Use mutually exclusive HTTP/TLS listener modes. HTTPS-only mode must not
retain a plaintext listener or automatic HTTP redirect listener reachable
by cloudflared. Private routing connects directly to port 443 in Web's
container; a host port mapping cannot translate that connection. Select an
explicit least-privilege non-root bind mechanism (container namespaced
unprivileged-port setting or equivalent minimal capability, subject to
actual image/Compose qualification); do not run privileged or fall back
to root. Support HTTP/1.1 and HTTP/2 inbound initially; do not enable HTTP/3
or TLS early data for this scope. No public ACME or public hostnames.

### Compose composition and mode selection

Use a base Compose model for the standard local stack and explicit,
small, additive overrides for HTTPS and private remote access. The
private override builds on the HTTPS override, not on the plaintext
configuration. Keep one Web service and one shared routing configuration;
do not introduce a second Caddy service or duplicate the whole stack.
The connector and tunnel network belong exclusively to the private
override, not to the base model. Selecting the private override is the
explicit opt-in; a redundant tunnel profile is not needed. Keep the
existing independent MCP profile.

| Composition | Intended use |
| --- | --- |
| Base only | Existing local development and CI default |
| Base + HTTPS override | Local secure mode |
| Base + HTTPS + private override | Controlled private remote mode |

Use descriptive filenames consistent with repository conventions; the
exact names are local implementation choices. Do not retain the
experimental compose.https-test.yml as another supported mode.
The resolved private model must be rejected if its required HTTPS
settings are absent or inconsistent. Explicitly replace or remove port
mappings rather than accidentally append another listener. Compose
interpolates values before merging files, so required remote-only
configuration belongs in the opt-in override; the base model must
remain usable without remote secrets. See
[Compose merge rules](https://docs.docker.com/reference/compose-file/merge/)
and [interpolation](https://docs.docker.com/reference/compose-file/interpolation/).
Use the same Compose project identity and selected file set throughout
a given environment's lifecycle. A mode switch must explicitly stop
the previous connector before changing the configuration; selecting a
different file set is not proof that an old container stopped.
Do not render secret-bearing configuration into terminal logs or CI.

Keep the existing single origin semantics. In HTTPS mode align Web origin,
OAuth issuer/resource configuration when enabled, secure cookies, email
landing URLs, frontend relative API routes and trusted proxy settings.
Reject inconsistent secure-mode configuration before external connection;
do not silently downgrade HTTPS or independently change the issuer.
Do not enable OAuth/MCP merely because HTTPS is selected. If existing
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

Keep the default local Web port 5173 and reserve a configurable
loopback host port for local TLS (8443 is the documented example).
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
Web's management interface on any network. The private override must
not start with default plaintext Web mode; document and enforce coherent
mode selection and fail-closed missing token behavior without making the
default Compose config require tunnel secrets.

Prefer removing Web from the general data/application network and using
one dedicated Web-to-API/OAuth ingress network with a provisioned exact Web
last-hop address. This is a local topology choice under D3/D5/D6, not an
extra application or business boundary. API/OAuth retain their existing
necessary dependency networks. Use the actual fixed IP on each ingress
network; no trust of arbitrary private ranges. Check IPAM collisions and
Docker network selection. In secure mode remove direct host publication
of API and avoid bypassing the trusted ingress. In default local mode
preserve justified loopback tooling. The repository getting-started
guide documents API/Swagger at port 3000, Mailpit at 8025 and a hybrid
development workflow with Docker PostgreSQL, Redis and Mailpit plus
host application processes. The frontend source also defaults to the
host API for non-container development. Therefore retain these local
development contracts; do not remove ports merely because the Web
container does not consume them through the host.

| Published port (default) | Base mode | Secure modes |
| --- | --- | --- |
| Web 5173 | Loopback HTTP | Replace with loopback HTTPS for local secure mode; no publication required for remote mode |
| API 3000 | Keep loopback for documented tooling | Remove direct host publication |
| PostgreSQL 5432, Redis 6379 | Keep loopback for hybrid development | Keep existing loopback operator tooling, not reachable through tunnel |
| SMTP 1025, Mailpit 8025 | Keep loopback | Keep existing loopback operator tooling, not reachable through tunnel |
| OAuth, MCP Gateway, MCP Protocol, Worker | No published ports | No published ports |

This is a local development topology, not a production hosting design.
Further removal of operator ports requires demonstrated lack of use or
an explicit change to the development contract. Keep the connector
off all backend and persistence networks.

Caddy must overwrite forwarding metadata from trusted local context:
actual TLS scheme, preserved canonical Host (including port), and actual
last-hop address. Do not trust client-supplied Forwarded/X-Forwarded-*
or X-Real-IP. Preserve approved Origin and all protocol-relevant end-to-end
header multiplicity, except explicit trusted-generated fields. No
Cloudflare client-IP or IAM identity is inferred from arbitrary headers;
WARP private transport does not establish a trusted HTTP forwarder.

Current API Fastify trustProxy is a boolean and OAuth uses both Fastify
trustProxy and provider.proxy. Merely setting TRUST_PROXY=true in a shared
network does not establish a trusted last hop. In secure mode restrict
Fastify trust to the configured Web peer and ensure OAuth's provider-facing
raw request can consume proxy metadata only after that peer/protocol check.
Preserve the issuer's canonical Host handling. Reject invalid or missing
secure ingress identity rather than infer trust from scheme headers alone.
Make the secure-mode trust configuration explicit and fail closed;
adapt coordinated configuration/tests, with no permissive compatibility
fallback. Keep default local HTTP and legitimate loopback fixtures
functional. Final implementation details belong to the Developer after
F1 confirms this design; no change to IAM admission or Audit semantics.

## 4. Route contract

Preserve current case-sensitive routes using anchored matchers and
explicit ordering. Do not strip or rewrite matched upstream paths or
queries unless the existing contract already does so. Public path
normalization must not create access to internal endpoints.

| Existing route | Destination |
| --- | --- |
| /api/… and /v1/… | API :3000 |
| /auth, /auth/{existing identifier}, /token, /.well-known/oauth-authorization-server | OAuth :3001 |
| /oauth/consent/{existing identifier}/decision | OAuth :3001 |
| /oauth/consent/{existing identifier} | SPA with no-store and no-referrer |
| /mcp and /.well-known/oauth-protected-resource/mcp (exact) | MCP Gateway :3002 |
| Other frontend paths | Static file or existing SPA fallback |

Retain existing identifier constraints and current error/fallback behavior.
No direct route to Gateway health/private consume or protocol runtime.
MCP disabled mode and unavailable upstreams must not cause unrelated Web
or API startup failure. Preserve exact public Host/scheme checks for OAuth
and MCP and the original validated resource URI. Use ordinary Docker DNS
or native Caddy dynamic discovery as appropriate; test missing upstreams
and replacement IPs without Web restart. No balancing configuration
beyond one backend per runtime.

## 5. Safe HTTP parsing and admission

F1 remains a design feasibility finding. Select preservation of the
existing global ingress rejection boundary and Gateway validation as
the preferred placement; do not delegate all global protection to MCP. Caddy v2.11.9
[cloneRequest](https://github.com/caddyserver/caddy/blob/v2.11.9/modules/caddyhttp/reverseproxy/reverseproxy.go#L1642-L1668)
copies header arrays; Go HTTP/1.1 writes separate values. But Caddy removes
fields named by Connection and special protocol headers may normalize
before routing. Gateway's headersDistinct rejects repeated singleton
fields before reservation/admission. Do not rely on that check after
lossy normalization.

Maintain existing global Authorization duplicate rejection (including
API/OAuth and unavailable upstreams) where necessary. Prefer a simple
native ingress guard for global equivalence if needed rather than adding
a second parser to each backend. Candidate: capture an entire individual
Authorization field with header_regexp, compare its value with the joined
header placeholder using CEL, reject when different. Pinned
[header matcher](https://github.com/caddyserver/caddy/blob/v2.11.9/modules/caddyhttp/matchers.go#L1328-L1346)
and [placeholder](https://github.com/caddyserver/caddy/blob/v2.11.9/modules/caddyhttp/replacer.go#L72-L79)
support the underlying operations; this is not executed evidence.
A single malformed field containing a comma is not a repeated field.
Reject unsafe Connection nominations of credential, framing and
security-relevant end-to-end fields before transformations; reject
ambiguous framing, and ensure invalid trailers cannot introduce
credentials or routing metadata. Preserve Gateway's singleton check as
defense in depth. Do not overwrite Authorization through header_up.

If qualified, Gateway-only MCP rejection remains an allowed alternative
under D4 provided global API/OAuth protection and AC-15 are preserved
and the existing Nginx before-forwarding direction is explicitly revised.
A native ingress guard avoids needing that relaxation for Authorization.
Do not choose this alternative in implementation without F1 disposition.
No custom plugin or fragile parsing workaround is authorized by default.

The official [matcher reference](https://caddyserver.com/docs/caddyfile/matchers)
documents header matching, regular-expression captures and CEL, not a
first-class field-occurrence-count contract. This supports further design
assessment of the previously identified native guard, but does not
establish its complete parser semantics. F1's placement is narrowed;
the maintainable native enforcement mechanism remains unresolved.
Do not treat the absence of a documented count operator as proof that
standard Caddy is incapable of the required behavior.

## 6. Resource bounds and no replay

F2 is a material feasibility finding. Preserve baseline body limits
(32 KiB MCP; 56 KiB OAuth; ordinary Nginx default 1 MiB elsewhere),
including actual API/OAuth application-level limits. Bound header size,
read time, request memory and concurrent ingress usage proportionally;
qualify changes to transport deadlines rather than assume that Nginx
inactivity timeout equals Go total read timeout. Use explicit MCP
connect/write/read bounds consistent with the existing 2 s / 8 s / 8 s
upstream values and the authoritative Gateway budget. Do not increase the
Gateway deadline or invocation capacity to accommodate the proxy.

Caddy candidate uses request_body max_size plus bounded request_buffers
at limit + 1 for the MCP path to force EOF for valid maximum-size bodies,
with bounded read time. For known oversized bodies reject before
forwarding. For unknown length, the pinned
[request body implementation](https://github.com/caddyserver/caddy/blob/v2.11.9/modules/caddyhttp/requestbody/requestbody.go#L69-L78)
wraps reads; [bufferedBody](https://github.com/caddyserver/caddy/blob/v2.11.9/modules/caddyhttp/reverseproxy/reverseproxy.go#L1580-L1614)
can retain the underlying reader on errors or limit exhaustion. Therefore
a numerical buffer limit alone does not prove complete upload or 413
behavior. Require complete bounded valid upload before the upstream
occupies a Gateway exchange; malformed/oversize/error streams must never
produce a valid invocation or business effect. Assess whether the
existing rejected-body status and upstream resource bound can be preserved
with the standard runtime. Incremental requests must not bypass buffering;
assess their 501 behavior against the approved protocol profile, not as a
new functional rule. Return to design if equivalence is not maintainable.

### Reception ownership under D10

The documented request_body limit and reverse_proxy buffers bound reads,
but do not establish that every incomplete or failed read stops upstream
processing before Gateway resources are reserved. The current upstream
documentation also describes distinct handling of incremental requests.
See [request_body](https://caddyserver.com/docs/caddyfile/directives/request_body)
and [reverse_proxy](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy).
These are documentation and pinned-source findings, not executed tests.

The integrated Gateway already owns a byte-bounded body collector in
transport.ts and an unambiguous JSON/binding path in ingress.ts. Its
public listener caps connections at 32 and uses an 8 KiB header limit,
2 s header timeout and 6 s request timeout, with periodic timeout checks.
The private listener has its own separate connection/accounting limits.
At present the public exchange reservation precedes body collection;
the invocation reservation follows successful binding. These are three
different resource lifetimes. Node's
[HTTP API](https://nodejs.org/api/http.html) distinguishes whole-request
timeouts, header timeouts and connection checks.

Prefer a bounded reception stage in the existing Gateway HTTP adapter
over introducing a new runtime or requiring the proxy to implement
business admission. Reuse the current body collector and binding logic.
Do not duplicate parsing in another package or introduce a generic
pipeline framework. Reception may hold only bounded HTTP resources and
must not reserve trusted execution capacity. Transfer to the existing
exchange only after complete valid reception; preserve the separately
accounted invocation and admitted-execution lifetimes. No waiting queue
or refreshed authoritative deadline at the transition. Preserve rejection
precedence, cancellation, technical failure classification and all
private callback protections. The existing six-second monotonic Gateway
budget must not be extended by resetting it between stages.

This is a preferred design direction, not yet an executable design:
the public connection cap is shared by reception and processing.
Separate counters alone do not prove protection of available connections,
CPU, memory or the existing public exchange capacity. Resolve the
combined resource envelope and the compatibility of the upload/processing
deadline before selecting D10's alternative. Do not silently introduce
a new externally observable timeout or weaken the current availability
guarantee. If preserving complete bounded reception at Web is simpler,
retain that technical boundary. The decision must be explicit, not two
permanent implementations.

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

F3 is a material feasibility finding. Reuse the confidentiality objective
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
Capture actual policy and effective positive/negative evidence using
synthetic data, including WARP off, unauthorized identity, wrong port/SNI,
untrusted CA, stopped connector and no direct backend reachability.
If denial evidence is unavailable, retain the pilot's restricted,
non-activation status. No real accounts, public ingress or hosted-client
qualification here. External changes require an authorized operator
action, not merely a repository commit.

## 9. Migration and compatibility

No schema change, IAM data reset, OAuth key rotation or workload PKI
migration is required by the ingress change itself. Keep business
volumes and credential identities. Use isolated synthetic Compose
projects for evidence. Preserve the existing experimental commits as
Git history. Replace Nginx in apps/web and remove root experiment
Caddyfile/compose overlay, intermediate network and diagnostic route
once the canonical secure mode is available. Replace Nginx-specific TLS
snippet mounts and fixture logic, and update the existing Web smoke CI
step to target ingress guarantees; do not change unrelated delivery
policy. Inventory references across scripts, guides, Compose and
workflows; retain justified local tool ports. Do not keep old Nginx
configuration or a permanent dual-runtime test dependency after
replacement; a differential reference may use the pinned baseline image
during qualification.

The secure-mode configuration and certificate storage are intentional
operational compatibility changes. Stop the old connector before
switching topology, validate the target with tunnel off, validate private
access only with synthetic data, remove obsolete remote access and
retire obsolete CA trust after confirming the new trust chain. No
unscoped docker compose down -v. Rollback: stop/disconnect tunnel,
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

| Area | Disposition when the qualified replacement is integrated |
| --- | --- |
| apps/web/Dockerfile and nginx.conf | Replace runtime/configuration; remove obsolete Nginx files |
| Root Caddyfile and compose.https-test.yml | Retire the experiment in favor of the single Web runtime |
| apps/web/test/nginx-log-confidentiality.sh and repository-validation workflow | Preserve the confidentiality objective on the actual replacement image; remove the obsolete image-specific harness only after equivalent evidence is available |
| scripts/run-oauth-runtime-smoke.test.ts | Replace the Nginx-specific TLS fixture; retain coordinated runtime behavior and evidence |
| TD-MCP-RUNTIME-001 and TD-HTTP-LOG-REDACTION-001 | Explicitly reconcile scoped ingress implementation constraints after the remaining design findings are resolved |
| Current architecture overview, backend runtime operations and getting started | Synchronize effective runtime and operator instructions only with integrated effect |
| TD-MCP-001, TD-OAUTH-001 and TD-EMAIL-VERIFICATION-001 | Distinguish original scoped evidence and historical references from still-applicable target constraints; reference the replacement where needed |
| SF-EMAIL-VERIFICATION-001 | Its Nginx reference limits historical approval authority; no functional amendment is required |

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
local-only candidate, then qualify the secure mode, then conduct the
separately controlled private-access pilot. Preserve the previous
release and required configuration for rollback. Remove experimental
source files when their replacement is integrated; retire external
routes, experimental volumes and client trust only as explicit
operator actions after confirming the corresponding dependencies.
Changing the Compose project identity or removing volumes is not an
acceptable default migration mechanism.

Update the existing getting-started and backend runtime operations
guides with the new modes, keep local Swagger and hybrid development
instructions accurate, and adapt the existing OAuth runtime smoke
fixture to the new TLS configuration. Keep CI independent of the
private tunnel account and its credentials.

## 10. Validation allocation

Use [testing](../development/testing.md) and the existing candidate-bound
CI. The maintainer discontinued the independent feasibility spike.
This does not waive F1–F3, establish equivalence or authorize a different
execution path for the discontinued experiment. Apply D9: F1/F2's
unresolved design decisions remain pre-Readiness findings; F3's selected
policy carries mandatory candidate-bound evidence. Ordinary candidate
regression, review and operational evidence remain required when the
Work is eligible for those activities. Record exact
image/version information and evidence limitations; a changed image
requires reassessment of material differences.

| Boundary | Candidate evidence |
| --- | --- |
| Ingress image | Configuration validation, static SPA/assets, exact paths and normalization, consent response headers, missing/upstream replacement, no unintended endpoints, non-root and storage/admin restrictions |
| HTTP security | Duplicate/malformed distinction, hostile Connection/framing/trailers, HTTP/1.1 and HTTP/2, trusted peer and generated metadata, no direct-origin spoofing |
| Transport | Limit edges and unknown length, slow upload, bounded upstream occupancy, abort/deadline, no replay, bounded response and resource use |
| Diagnostics | Existing synthetic canary suite adapted to actual image and all sinks, strict safe-field schema and useful failure diagnostics |
| Coordinated behavior | pnpm ci:test:oauth-runtime (adapt the TLS fixture, preserve all journeys), pnpm ci:test:integration as applicable, Gateway and MCP suites, Web/API/OAuth regressions, canonical issuer/cookies/email confirmation |
| Compose / PKI | Default startup without credentials or tunnel, invalid secure/tunnel configuration fails closed, local TLS and private TLS trust, restart/recreation, unchanged data and workload identities |
| Cloudflare | Authorized synthetic access and actual negative network/policy/teardown checks; sanitized operator evidence |
| Integration | Independent Code, Architecture, Functional Compliance and Security/Operational reviews; repository validation and current-state documentation synchronization |

Verify documentation links, formatting and git diff --check per project
policy. No hosted ChatGPT qualification or real-account activation is
satisfied by this plan; Work #302 remains separate.

## 11. Preparation findings and sequencing

| Finding | Design disposition | Execution evidence |
| --- | --- | --- |
| F1 — HTTP forwarding and singleton protection | OPEN: retain global ingress protection and Gateway checks; resolve maintainable native enforcement | NOT RUN |
| F2 — Full bounded reception and no replay | OPEN: D10 preferred reception ownership evaluated; resolve shared connection/resource envelope and deadline compatibility before selecting the executable boundary | NOT RUN |
| F3 — Confidential diagnostics | SELECTED: native safe access projection, separated runtime policy and fail-closed output; carry implementation and evidence to existing candidate Security Review/Validation under D9 | NOT RUN |

The prior dual-proxy test and source inspection cannot establish runtime
equivalence. The independent spike remains discontinued; no substitute
execution is commissioned. D9 permits appropriate evidence allocation,
not a blanket conversion of design blockers to validation risks.
The source-based refinement does not establish a formal Readiness Review
result. Work #304 remains in Preparing until F1 and F2 have a sufficiently
resolved maintainable design. F3 must retain its mandatory evidence gate.

After the remaining design decisions are resolved, reconcile the scoped
ingress-specific directions in TD-MCP-RUNTIME-001 and
TD-HTTP-LOG-REDACTION-001. Then Technical Planner should establish
independently verifiable execution units for (a) Web ingress and related
runtime boundary changes, (b) Compose/TLS/tunnel and operator configuration,
(c) coherent fixture, migration, cleanup and evidence integration.
Final Task boundaries and native dependency relationships follow the
resolved design. Do not start implementation or establish a Ready result
with unresolved design decisions.
