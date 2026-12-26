# Optional intent analysis on a Nolia installation

Manual routing is always available on **/ai/router**, inside the signed-in Web app. Its original request and questionnaire do not leave the tab. Installation-managed classification is opt-in. It sends a separate owner-selected excerpt and never starts an executor, admits a profile or enables a cloud fallback.

## Installation authority (operator)

Leave `managedAnalyzer` absent for the usual installation. `desiredAnalyzer: { "kind": "ollama", "model": "..." }` is **only a preference**, not permission or capability. Use the existing managed installation reconfiguration procedure. When explicitly enabling the service, provide these additional settings:

- `managedAnalyzer`: `imageDigest` and `modelDigest` (full `sha256:` digests), `backend` (`cpu`, `amd` or `nvidia`), `generation`, `issuer`, and the installation issuer's raw Ed25519 `publicKey` in unpadded base64url. Key and recipient changes require a fresh generation.
- Optional `qualification`: `installation` (the installation project), canonical HTTPS `origin`, exact `model`, both digests, `backend`, `generation`, `issuer`, `publicKey` and `until` (Unix **milliseconds**). Supply this only after separate qualification of this exact runtime and backend. A missing, stale or nonmatching qualification does not present a sender. No real model or GPU is qualified by this change.
- Before enabling, provide the pinned image **offline**, and populate the installation’s `<compose-project>_ollama_models` external named volume under a separate mandate. Compose does not create, modify or delete this volume. The operator must mark the local volume with labels `nolia.managed-analysis.project=<compose-project>` and `nolia.managed-analysis.purpose=model-files`; bind-backed volumes and storage owned by another installation are rejected. The Compose runtime mounts it read-only. There is no model download on installation start or request. The service has a dedicated internal network shared only with API, no published port and no cloud features. CPU is independent of GPU support. The AMD overlay requests Linux ROCm device access; the NVIDIA overlay requests the NVIDIA container runtime. They do not establish device compatibility. Provision read access to required devices/weights; never use a privileged container.

Create the installation’s `managed-analysis/` directory, containing `records.json` readable by the API user. Keep signing keys **elsewhere**, offline; never mount them. The file is a revocable non-content list, with no excerpt, hash, signature, cookie or result:

```json
{
  "installation": "example",
  "generation": "g1",
  "qualifiedUntil": 2000000000000,
  "grants": [
    {
      "ref": "12345678-1234-4123-a123-123456789012",
      "subject": "owner-id",
      "scope": "owned-material",
      "expiresAt": 1999999999000
    }
  ]
}
```

These example times/identities do not qualify anything. Atomically replace this file in the same directory to revoke a grant or invalidate qualification; the API reopens it before forwarding. To disable the service, follow the ordinary stopped-runtime/reconfigure/update process and remove `managedAnalyzer`. This removes the sender and service from the active model; it does not delete the models volume or other installation data.

## Issue a receipt, off the network

1. Independently identify the owner of the source and verify their specific decision for the material, purpose and both recipients. This helper cannot decide ownership. Do not issue a receipt for third-party or unverified material.
2. On the offline issuer host, prepare the descriptor JSON (the same public fields as the initial Web document: installation, origin, model, generation, issuer, publicKey, qualifiedUntil) and a grant JSON containing **only** `ref` (random UUIDv4), `subject` (Nolia account ID), `scope`, `issuer`, `issuedAt`, `expiresAt` (at most 15 minutes). Protect the private Ed25519 PEM key. Keep the owner’s original UTF-8 bytes, including whitespace, in a temporary private file.
3. Build the public contract once (`pnpm --filter @nolia/managed-analysis build`). Run `node scripts/managed-analysis-receipt.ts descriptor.json authorized-grant.json excerpt.txt offline-key.pem unused-receipt.json`. It never uses the network, excludes text from its output, refuses an existing output, and does not print contents. Deliver the short-lived receipt to the owner through an approved out-of-band channel. Remove temporary input using the operator’s normal private-data procedure.
4. In the signed-in router, the owner pastes the exact excerpt and receipt. **Verify and preview** is local only. Only affirmative confirmation sends the shown first message to that Nolia installation. If session and grant are still current, API sends just the shown second message to its private Ollama decision endpoint. Cancelling beforehand sends nothing. Cancelling afterwards discards advice; already delivered data cannot be recalled.

Ordinary status does not establish a model is qualified. A refused, expired or failed attempt returns to the manual questions; it never retries or switches providers. See [the decision and acceptance contract](../technical-designs/TD-AI-ROUTING-002.md).

## Reproduce the isolated transport witness

Build the candidate Web and API with the repository's locked pnpm dependencies. On a non-root Linux test host with Bash, NSS `certutil`, sandboxed Chromium headless shell, Redis and Caddy, set `NOLIA_TEST_CHROMIUM`, `NOLIA_TEST_REDIS` and `NOLIA_TEST_CADDY` to their absolute executable paths. From the repository root run:

```sh
pnpm --filter web... run build
pnpm --filter api... run build
pnpm --filter api exec vitest run test/managed-analysis/transport.spec.ts
```

Before enabling the synthetic analyzer, the same signed-in built page is exercised in French and English. Choose private exploration or planning, attest the two roles independently on each permitted destination, verify ties require a selection, and reveal the unchanged original only for a current recommendation. Neither catalogue declarations nor these synthetic checks qualify a real account or model.

The witness creates an ephemeral private CA, closed-loop synthetic session, loopback HTTP choice stand-in, Redis process and temporary browser profile. It verifies both send counts and actual request bodies using the built page and repository Caddyfile. The first minute exercises the replay guard's real continuity quarantine. Absent tools cause an explicit skip, not green end-to-end evidence. No model or real account is needed.
