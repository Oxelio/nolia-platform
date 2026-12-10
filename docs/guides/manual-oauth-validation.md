# Local delegated authorization validation

This disposable environment runs the Architecture Web UI, its API, an
independent OAuth issuer process, PostgreSQL, Redis and Mailpit for direct IAM
mail. The test client uses
Authorization Code with PKCE S256 and holds credentials in the launcher's
memory. Its admission buttons use an in-process fixture for the synthetic
resource `https://resource.example.test/account`. The fixture composes the
shared IAM admission contract with a separate Gateway-role connection.

Use Docker Compose, the repository’s Node and pnpm versions, and `mkcert`. Run these PowerShell commands from the repository root. Use this environment only with disposable `@example.test` accounts and passwords.

## Start

```powershell
mkcert -install
New-Item -ItemType Directory -Force .env.manual-oauth | Out-Null
mkcert -cert-file .env.manual-oauth/cert.pem -key-file .env.manual-oauth/key.pem 127.0.0.1 localhost
$env:NODE_EXTRA_CA_CERTS = Join-Path (mkcert -CAROOT) 'rootCA.pem'
pnpm install --frozen-lockfile
pnpm --filter api... --filter oauth... build
$env:VITE_API_BASE_URL = '/v1'
pnpm --filter web exec vite build --outDir ../../.env.manual-oauth/web --emptyOutDir
Remove-Item Env:VITE_API_BASE_URL
docker compose -f compose.manual-oauth.yml up -d --wait
pnpm --filter api exec tsx test/manual-oauth/start.ts
```

The launcher applies the real database migrations and routes issuer requests
to the child process. The API and OAuth use separate restricted PostgreSQL
logins. The issuer and synthetic admission fixture receive the disposable
access-token ring. The issuer alone receives private protocol keys. Use the
[coordinated runtime suite](../development/testing.md#coordinated-oauth-and-mcp-runtimes)
to exercise production MCP routing and the separate executables. Keep the launcher running for the entire
session. Restarting it loses the client's stored families and rotates the
disposable keys.

| Surface                           | URL                               |
| --------------------------------- | --------------------------------- |
| Architecture Web and OAuth issuer | <https://127.0.0.1:5443>          |
| Browser test client               | <https://localhost:5444>          |
| Registered OAuth callback         | <https://localhost:5444/callback> |
| Mailpit                           | <http://127.0.0.1:58025>          |

Use these exact hostnames. They keep issuer cookies separate from the test client’s cookie. Keep normal browser and Node TLS verification enabled.

## Configure accounts and applications

1. At [Sign up](https://127.0.0.1:5443/signup), create `admin@example.test`. Open its verification message in Mailpit and follow the link.
2. Run the following in a second PowerShell window at the repository root. Sign out and back in after the promotion.

   ```powershell
   $adminId = docker compose -f compose.manual-oauth.yml exec -T postgres psql -U iam_manual -d iam_manual_oauth -Atc "select user_id from iam_login_identities where normalized_value = 'admin@example.test'"
   pnpm --filter api exec tsx test/manual-oauth/promote-admin.ts $adminId
   ```

3. Open Administration → Configuration → Approved third-party applications. Register `manual-client-a` and `manual-client-b` with the exact callback above. For each app, edit the declared configuration, require **Read** and make **Write** optional, review and confirm the configuration, then enable the app. Complete the existing password and factor confirmation flow when prompted. Both apps may use the same display name to exercise the public identity distinction.
4. In a separate browser profile, create and verify `reader@example.test`. Use a third profile for a second member if needed. Each profile has its own issuer session and client slots. Several private windows in the same browser can share one private session.

## Use the client

- Enter an enabled application’s public ID, choose **Old family**, and start authorization with **Authorize read**. Accept in Architecture Web. The actual callback exchanges the code and reports the issued scope. **Test read** succeeds and **Test write** is denied for this slot.
- For the same application and account, choose **New family** and **Request read and optional write**. Opt into Write at consent, then compare admission and refresh across both slots. Re-authorizing into an occupied slot replaces only that slot after a successful exchange. Use one in-progress authorization per browser profile.
- Withdraw Write, disconnect one application, or disconnect all applications in [Connected applications](https://127.0.0.1:5443/profile/connected-applications). Probe the retained slots immediately after each action. The page distinguishes allowed admission, denied admission, and service failure. A failed refresh leaves the slot available for inspection.
- Use the second enabled client for account-wide revocation or public identity checks. For sign-out and MFA continuation, begin from a profile signed out of Architecture Web, then complete the real sign-in and MFA flow when prompted. The client reports denial or cancellation when the issuer returns that outcome.
- Use Mailpit for direct IAM email, and the account profile for export and
  erasure. The launcher leaves asynchronous Audit and Notifications work in
  the Outbox. Use the [coordinated runtime suite](../development/testing.md#coordinated-oauth-and-mcp-runtimes)
  for Worker and asynchronous delivery checks.

## Run the browser form regression

The automated browser test clicks the harness forms over loopback HTTPS. It
checks the exact Origin on authorization, admission, and refresh requests and
verifies that a cross-origin form receives HTTP 403. Repository CI uses Chrome.
To run it locally with Brave and the OpenSSL bundled with Git for Windows, set
the paths to those executables and run the focused test from the repository root.

```powershell
$env:MANUAL_OAUTH_BROWSER = 'C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe'
$env:MANUAL_OAUTH_OPENSSL = 'C:/Program Files/Git/usr/bin/openssl.exe'
pnpm --filter api test test/manual-oauth/browser.spec.ts
Remove-Item Env:MANUAL_OAUTH_BROWSER, Env:MANUAL_OAUTH_OPENSSL
```

The test starts its own fixture and browser profile. It requires neither
the Compose services nor a change to the OS trust store.

## Clean up

1. Stop the launcher with **Ctrl+C**.
2. From the repository root, remove the disposable services, the fixture Web build, and the leaf certificates. This removes the fixture database, Redis state, and captured mail. The `mkcert` root remains available for subsequent local development.

   ```powershell
   docker compose -f compose.manual-oauth.yml down --volumes
   Remove-Item -LiteralPath .env.manual-oauth -Recurse
   Remove-Item Env:NODE_EXTRA_CA_CERTS -ErrorAction SilentlyContinue
   ```

3. Clear site data for the two HTTPS origins or close the disposable browser profiles.

The [Functional Specification](../specifications/SF-DELEGATED-AUTHORIZATION-001.md) governs behavior. This guide describes setup and controls for the maintainer’s manual scenarios.
