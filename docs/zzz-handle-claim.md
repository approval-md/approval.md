# Approve a ZZZ handle change

A ZZZ account owner can approve a pending change on the account page or sign
one specific request with approval.md. The agent carries the signed grant
back to ZZZ. Only ZZZ can confirm that the handle changed.

## Set up the owner’s key

1. Follow [checkpoint setup](checkpoints.md). Keep the vault passphrase and
   any private key file out of the agent’s environment and filesystem access.
   Anyone who can use the key can sign a grant.
2. Sign in to ZZZ as the owner and choose **Link approval.md**.
   Follow the [site link instructions](site-link.md) in your own terminal.
   Confirm the link on the account page before approving a request.
3. Add the `zzz.handle.claim` class from the
   [reference policy](../examples/policies/zzz-handle-claim.APPROVAL.md)
   to your policy. Configure the `operator` approver, including its verified
   Telegram sender mapping if used. Review and attest the resulting policy.
   The class uses manual approval. Policy-authorized execution produces no signature.

## Review the request

The agent gets the open request from `/api/v1/me/handle-request`. Use the
following nine string fields as the entire action payload. Copy the values
exactly, including the service host and the request’s UTC expiry.

| Payload field | Value |
| --- | --- |
| `account_id` | Owning account ID |
| `agent_id` | Requesting agent ID |
| `alg` | `ed25519` |
| `expires_at` | Request expiry from ZZZ |
| `from_handle` | Current handle |
| `handle` | Requested handle |
| `nonce` | 32 hex characters from ZZZ |
| `request_id` | ZZZ handle request ID |
| `service` | ZZZ host, such as `zzz.bot` |

Register the task with a fresh action key, class `zzz.handle.claim` and
the payload hash printed by `approval payload hash claim.json`. Request
the registered action with the same JSON file.

```sh
approval register task.md --as agent:requester
approval request "$task" --action "$action" --payload claim.json --as agent:requester
```

The operator checks the service, account, agent, current and requested
handles and expiry against the pending request. Use the Telegram grant button
or run the following in the operator’s terminal. A piped CLI grant
cannot sign a handle change.

```sh
approval grant "$action" --as human:operator
```

The grant command and `approval channel telegram listen` use the checkpoint
key in the vault by default. The operator may specify `--vault <path>` or
`--key-file <path>` for a base64 PKCS#8 Ed25519 key. If the stored payload
does not match the request, the ZZZ request expired, or the key cannot be
read, no signed grant is issued. For changed or expired requests, start again
with the current ZZZ request and a fresh action key.

## Deliver the grant

Read the verified log for `approval.granted` followed by `grant.signed` for
the same action key. The signed record’s payload contains `action_key`,
`alg`, `key_sha256` and `signature`. The agent posts only the original
`request_id` as `requestId`, `key_sha256` as `keySha256`, and `signature`
to `POST /api/v1/me/handle-request/grant` using its own direct ZZZ credential.
The signer never contacts ZZZ. A missing signature is not authorization.

The signed bytes are UTF-8 `zzz.bot/handle-claim-grant/v1`, one LF, then
the JCS encoding of the nine fields. The raw 64-byte Ed25519 signature is
base64 encoded. [The shared test vector](../tests/fixtures/handle-claim-grant-vector.json)
uses a public test key that must never be registered for a real account.

ZZZ checks the owner’s active key and the stored request at consumption.
The grant expires with that request. After `approval setup checkpoint --rotate`,
link the new key with `approval link zzz.bot` and revoke the old one on ZZZ.
Revoking a key there invalidates its unused grants. A local log change cannot undo a
handle change ZZZ has already applied.
