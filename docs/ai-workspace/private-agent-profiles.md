# Private agent profiles

Sign in to the existing Nolia Web app and open **My agent profiles** (`/ai/profiles`).
The four common starters are protected. Choose **Copy as draft** or **New blank draft** to create your own configuration.
A draft can be incomplete. Before activation, set the activity, destination and location, exact execution environment and model, reasoning choice, persona, instructions and capabilities. Do not enter credentials or private task text in reusable instructions.

Active declarations belong to your account, including when another person is an administrator. Saving does not establish access to a model.
A material change returns an active profile to draft and requires a new activation; a display-name-only change does not. Archiving removes it from future catalogues, and restoring returns it to draft. Reload before reapplying a conflicting concurrent change.

In management select **Use my catalogue in the router** for a fresh `/ai/router` interaction. Loading is explicit. The four starters remain available without this step. On load failure, retry or explicitly choose the starters; an empty catalogue is a successful result, not a read error. The private form never fetches profiles while you type. A loaded catalogue is kept only in the current interaction for at most 15 minutes; the five environment observations expire within five minutes. Reopening, changing identity, editing a task or a known material change can invalidate earlier choices. Manual handoff preserves your original text; the router does not call or open the recommended agent.

Account archive format v4 adds `agent-profiles.json` for current definitions in all states. A previously generated account archive stays unchanged. Existing IAM erasure deletes the account’s profile rows in the same transaction. No marketplace, key management, execution, notification or public MCP endpoint is included.

## Operational rollback

Migration `016_create_private_agent_profiles` can be rolled back only before any declarations remain in its table. The downgrade locks the table, checks it is empty, and refuses without changing data or migration history if it finds even one draft, active, or archived declaration. A fresh, empty installation can downgrade and reapply the migration. To withdraw the feature, roll forward with management writes and personal catalogue admission disabled while retaining the profile schema and the existing account export and erasure integrations. The common starters remain independent. Do not reset the database or revert to an export implementation that omits saved declarations.
