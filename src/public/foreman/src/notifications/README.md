# Foreman notification transport

This directory contains a Push Kit v3 sender, a persistent outbox, and a scoped token registration service wired into Foreman's worker. Missing private Push configuration keeps remote sending blocked. `PUSH_ACCEPTED` means that Huawei's API returned business code `80000000`; it does not prove delivery to a device or a tap route.

## Private configuration

Pass an **absolute path outside maintained source** to `new PushSender({ configPath })`. The file is private to the Foreman service account (mode `0600` on Linux) and has this shape:

```json
{
  "version": 1,
  "enabled": false,
  "projectId": "<numeric AGC project ID>",
  "serviceAccountPath": "<absolute path to the original service-account JSON>",
  "category": "<approved notification category>",
  "entitlementConfirmed": false,
  "testMessage": true
}
```

The service-account file must contain Huawei's `project_id`, `key_id`, `sub_account`, and `private_key`. The sender rejects a project mismatch, invalid key, broad Linux file permissions, missing category confirmation, and missing configuration. The existing AGC Connect API `client_credentials` token is **not** Push Kit v3 authorization. No credential or Push Token belongs in source, logs, or an API response.

An integration can construct:

```js
const { PushSender } = require('./push-sender');
const { NotificationOutbox } = require('./notification-outbox');
const sender = new PushSender({ configPath: privateConfigPath });
const outbox = new NotificationOutbox({ filePath: privateStatePath, sender });
await outbox.enqueue({ id: 'task:123', token: registeredPushToken,
  kind: 'task_succeeded', target: { kind: 'app', appId: 'app-id', taskId: 'task-id' } });
// Run drain() in a separate bounded worker, never in the task ACK path.
await outbox.drain(10);
```

The preferred integration is `createNotificationService({ directory, configPath })` from `notification-service.js`. Use a private, absolute `directory` under the Foreman state directory and the private `configPath` above. Pass a **server-verified actor** to `handle(request, actor)`; `actor` has `{ ownerId, deviceId }` and must come from the authenticated Relay/Foreman connection. Supported operations are `notifications.register` with `{ pushToken, enabled: true }`, `notifications.unregister` with `{}`, and `notifications.status` with `{}`. Client-supplied owner/device fields inside `args` are rejected. Responses expose only `tokenStored`, `canAttemptRemotePush`, `code`, and scoped queue counts. `canAttemptRemotePush` means local configuration is structurally complete; delivery remains unverified.

After a persisted terminal task transition, call `queueTask(task)` asynchronously. For chat tasks, the caller must first exclude deleted sessions. The service derives fixed, privacy-safe notice content and a session/app/task target from the persisted task. This queues but does not make an HTTP call. Construct the service with a trusted `getTasks()` snapshot callback and `getTaskSequence()` callback that reads the **current global** `TaskStore.data.seq`, run `start()` as a separate bounded worker, and call `stop()` during shutdown. Every worker tick serially reconciles the latest TaskStore snapshot before draining at most ten notices; overlapping ticks return `PUSH_WORKER_BUSY`. A transient outbox write failure holds the reconciliation cursor, so a later tick can recover without a service restart. A full outbox drains a bounded batch and retries the missed task on the next tick. On token rotation, queued notices are retargeted to the new token; unregister removes them. The worker rechecks the current registration and deleted-session callback before sending.

The worker reconciles at startup and every tick. Registration also requests an immediate reconciliation. A new registration captures the trusted TaskStore sequence baseline for that scope, so a terminal event in the same millisecond but with a later sequence is eligible; token refresh preserves that baseline. Existing version 1/2 registries migrate safely with their stored timestamp boundary. Reconciliation advances a persistent per-scope task sequence cursor only after each eligible terminal notice is queued or already present. `queueTask` suppresses an old event at or below that scope's completed cursor, while a new out-of-order event above it remains eligible. The `isHidden(task)` callback must query current session tombstones; it is checked again before each network send.

`enqueue()` persists before returning; `drain()` makes at most the requested number of sends. The outbox deduplicates exact task sequence IDs with persistent compressed ranges and retains a bounded recent ID list for other notices. The per-scope reconciliation cursor prevents old replay at or below its completed scan point when a version 1 outbox has trimmed its recent IDs. An old version 1 send that was already evicted while the scan cursor still lagged cannot be reconstructed exactly; a crash after Huawei accepts a send but before the local completion record is durable can also cause a retry. A global observed high-water sequence does not suppress a new lower sequence event. It retries transient network/5xx responses at most three times with delay and keeps permanent rejection as a dead item for review. It stores the Push Token in the private outbox file. The sender uses generic titles and bodies, validates navigation IDs, and never accepts arbitrary message text. The HTTP endpoint is fixed to Huawei Push Kit v3; configuration cannot redirect credentials to another host.

Registry and outbox loads reject symlinks, hardlinks, broad Linux file permissions, and a file identity change between `lstat`, `O_NOFOLLOW` open, and `fstat`. Writes use a private temporary file, sync its bytes, atomically rename it, then sync the containing directory on Linux. A sync failure before rename is retryable; a failure after rename is an uncertain commit and blocks that process's remote sends until a fresh load. A failed token rotation leaves older pending notices blocked for an explicit registration retry instead of discarding them. None of these failures changes the durable task ACK path.

The service compares the current global TaskStore sequence with the highest registry cursor, registration baseline, sent sequence range, observed outbox sequence, and pending sequence before registration, queueing, and sending. If TaskStore has moved behind any durable notification marker, it persists a divergence latch in `token-registry.json`, returns `E_PUSH_STATE_DIVERGED` in status, and blocks remote sends even if TaskStore later catches up. Task persistence and ACK remain independent. Never clear the outbox or dedup ranges to bypass this state. Stop Foreman and restore `tasks.json` together with the entire `notifications/` directory from the **same verified personal-node archive**, then check their sequence consistency before restarting. If no consistent archive exists, preserve the old notification state for review and require an explicit owner-approved notification epoch migration. Sequence comparison detects rollback but cannot prove that two snapshots with the same sequence share the same history; restore the whole verified `jobs-v2` directory as one unit. An older full archive may still replay a remote send already accepted after its capture, so device delivery is not exactly once across restore.

Before production activation, the owner must confirm Push Kit is open for the existing AGC project and that the **existing Courier signing identity** has an appropriate Push-enabled Profile. Do not use an automatic-signing operation that regenerates the installed Courier key. A real token must come from the app's Push Kit API after suitable user privacy and notification authorization, then be registered to the paired owner/device over the existing authenticated channel. Remote delivery and click data still require device verification.

Official references: [Push Kit getting started](https://developer.huawei.com/consumer/cn/doc/doccenter-capabilities/push-gettingstart), [Push service activation and signing](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/push-config-setting), [v3 request structure and JWT requirement](https://developer.huawei.com/consumer/cn/doc/doccenter-references/api/push-scenariozed-api-request-struct), [response codes](https://developer.huawei.com/consumer/cn/doc/doccenter-references/api/push-scenariozed-api-response), [service account JWT](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/push-jwt-token).

## Setup CLI (node owner)

Create an empty, dedicated 0700 directory owned by the existing Foreman OS user, and place the official Huawei service-account JSON in a private, owner-readable file outside the repository. Run the CLI as that same user; it never prints the account contents and never overwrites existing configuration:

```sh
node src/public/foreman/src/notifications/setup-cli.js install --directory /absolute/private/push --account /absolute/private/download/service-account.json --project 123456789 --category YOUR_APPROVED_CATEGORY --mode test --confirm-entitlement
node src/public/foreman/src/notifications/setup-cli.js doctor --config /absolute/private/push/push-config.json
```

Use the actual Huawei project ID and the notification category approved for the app. `--confirm-entitlement` records the operator's confirmation; it does not query Huawei. `--mode production` opts out of Huawei test-message mode and should be selected only after test delivery is checked. The account project ID is checked against `--project`; the service-account JSON does not establish the Courier app identity. Confirm the existing Courier bundle, app and Push-enabled Profile in AGC separately. Local doctor makes no network call and does not establish entitlement or device delivery.

The existing Foreman service must be configured separately with `FACTORY_PUSH_CONFIG=/absolute/private/push/push-config.json` through its existing service configuration, then restarted only under an authorized maintenance plan. Installing files alone does not activate an already running service. The CLI preserves existing files; if an interrupted setup leaves `service-account.json` without a config, inspect and recover it explicitly before retrying. The downloaded original must remain private and should be handled by its owner. Do not put credentials in command arguments, environment variables, source control, or browser logs.
