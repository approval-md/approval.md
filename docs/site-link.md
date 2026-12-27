# Link approval.md to a site (draft)

A link tells a site which public key can approve requests for your account.
The code stays between your signed-in browser and your terminal. Your agent
delivers only a public key and a signature.

## Link your account

1. [Set up the checkpoint key](checkpoints.md) if you have not already.
   Keep the key file and vault passphrase out of your agent’s reach.
2. Sign in to the site yourself. On the account page, choose **Link approval.md**.
   Use only a code you requested there. It expires in five minutes.
3. In your own terminal, run `approval link zzz.bot`, substituting the site’s
   host. If you haven’t configured `APPROVAL_HUMAN`, add `--as human:<id>`
   with your own ID. Compare the printed HTTPS origin with your browser’s address bar.
   Internationalized names appear in ASCII form. If the host or port differs,
   cancel with Ctrl-C.
4. Type the code at the hidden prompt. Never put it in the command line,
   an agent message or a chat. The command uses the checkpoint vault unless
   you supply `--key-file <path>`.
5. Give the printed `publicKey` and `signature` to an agent of your account.
   Check the site for confirmation. A local `link.signed` record proves only
   that you signed. If the code expires, start again on the site.

Run the command with both its input and its output on your terminal. To hand the
proof over, copy the two printed lines. The log keeps the site, the key’s
fingerprint and the signature, and never the code.

The same installation key identifies you across sites. After rotating it,
link the replacement on each site and revoke the old key there. If you lose
the machine, revoke the key from your signed-in account.

## Undo a link

Revoke the key on the site’s account page. Nothing on your machine changes, and
no local command undoes a link. A site may refuse to link a revoked key again,
as ZZZ does. To link once more, mint a new key with
`approval setup checkpoint --rotate`, then start again at step 2.

## What the site verifies

Issue a random, single-use 12-character code from
`0123456789ABCDEFGHJKMNPQRSTVWXYZ` to the signed-in owner. Show three groups
of four. Keep at most three live codes per account. Remove hyphens and
whitespace and uppercase the letters before signing. Do not map look-alike letters.

An account-owned direct agent with read and write access sends a Bearer-authenticated
`POST /api/v1/approval-link`. Accept exactly two JSON fields, `publicKey`
(base64 DER SPKI) and `signature` (base64 of the 64 Ed25519 signature bytes).
The CLI itself never contacts the site.

For each live code belonging to the agent’s account, rebuild the UTF-8 message
from `approval.md/link/v1`, one LF and the JCS encoding of four strings in
this order, with no trailing newline.

| Field | Source |
| --- | --- |
| `alg` | `ed25519` |
| `code` | The site’s normalized code |
| `key_sha256` | Lowercase SHA-256 hex of the decoded SPKI bytes |
| `origin` | The site’s configured HTTPS origin in ASCII, including any non-default port and no trailing slash |

Verify the signature against those bytes. Return `403 approval_link_invalid`
for any unmatched proof. On success, consume the code and register the key
atomically, even when the key is already active. Return `200` with
`linked: true` and `keySha256`. Notify the owner and provide a way to revoke
the key. The [test vector](../tests/fixtures/approval-link-vector.json)
uses a public test key. Never register it on a real account.
