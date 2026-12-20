# Reference policy for a ZZZ handle claim

The operator decides each handle change. Configure Telegram sender identity
separately if using the listener. Keep your existing checkpoint keys and
other policy rules when adding this class.

```yaml approval-policy
version: "0.1"
defaults:
  autonomy: manual
approvers:
  operator:
    channels: [cli, telegram]
classes:
  zzz.handle.claim:
    autonomy: manual
    approvers: [operator]
```
