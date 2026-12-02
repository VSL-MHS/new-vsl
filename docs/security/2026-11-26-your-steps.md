# Security fixes — the steps only you can do (26 Nov 2026)

Some fixes need a value that a person must know, or a setting in an outside dashboard. Claude must never see or
handle these values, so you do these. Every new value goes **straight into your password manager** — never into
chat, a file or a message.

Already done by Claude on prod (26 Nov):
- `STAFF_TOKEN_SECRET` and `VSL_ADMIN_TOKEN_SECRET` → 64 random characters each (were 6 digits). Everyone signs in again once.
- `ADMIN_TOKEN` (your super-admin password) in admin-backend → rotated to 48 random characters, then (user's
  request, 26 Nov ~12:40 UTC) set to a value the user chose and typed in chat. **Still to do (you): change it again
  to a strong, private value** — it was shared in chat and follows a guessable pattern; until the code release adds
  guess limits, the admin sign-in has no lockout. Backups: `~/apps/vsl/admin-backend/.env.bak-20261126*`.

---

## 1. Super-admin password (#5)

You set your own value on 26 Nov. To change it later to a strong one privately (20+ characters, no `|` or `&`),
run this and type it at the prompt (not shown, not saved in history):

```bash
ssh -t -i ~/.ssh/vsl-mhs-key.pem ubuntu@3.7.61.33 'read -rsp "New admin password (20+ chars): " S; echo; [ ${#S} -ge 20 ] || { echo "Too short — not changed"; exit 1; }; f=~/apps/vsl/admin-backend/.env; cp -p $f $f.bak-admin-pw-$(date +%Y%m%d%H%M); sed -i "s|^ADMIN_TOKEN=.*|ADMIN_TOKEN=$S|" $f; unset S; pm2 restart vsl-admin-api --update-env >/dev/null && echo "Changed — admin backend restarted"'
```

To read the current value (only in your own terminal):

Run this in **your own** Mac terminal. It shows the value only to you:

```bash
ssh -i ~/.ssh/vsl-mhs-key.pem ubuntu@3.7.61.33 "grep '^ADMIN_TOKEN=' ~/apps/vsl/admin-backend/.env | cut -d= -f2-"
```

Copy it into your password manager, then use it in the admin sign-in box ("admin password"). Clear the terminal
afterwards (`clear`, and Cmd+K).

## 2. Reset staff passwords (#1) — admins and managers first

Every one of the 37 accounts still has the old default password. Until the code fix is deployed (it will force
everyone to choose a new password at their next sign-in), do this now in the admin panel → Settings → All Users:
1. The 2 **admin** and 2 **manager** accounts: set a new, unique password (12+ characters) for each and give it to
   that person privately (in person / their own password manager), not in a group chat.
2. Then every other active user. The 9 switched-off users too (or delete them if they've left).

## 3. Razorpay webhook secret (#3)

Order matters: Razorpay must have the secret **before** the server requires it.
1. In your password manager, generate a 40-character secret using **only letters and digits**.
2. Razorpay Dashboard → Settings → Webhooks → open each VSL webhook (consult.doctorfarmer.org, doctorfarmer.org,
   the /support funnel, 1to1consult) → set that secret → Save.
3. Put the same secret on the server — this asks for it without showing it or saving it in history:

```bash
ssh -t -i ~/.ssh/vsl-mhs-key.pem ubuntu@3.7.61.33 'read -rsp "Razorpay webhook secret: " S; echo; for d in admin-backend funnel-backend funnel2-backend 199-funnel-backend; do f=~/apps/vsl/$d/.env; cp -p $f $f.bak-webhook-20261126; if grep -q "^RAZORPAY_WEBHOOK_SECRET=" $f; then sed -i "s|^RAZORPAY_WEBHOOK_SECRET=.*|RAZORPAY_WEBHOOK_SECRET=$S|" $f; else echo "RAZORPAY_WEBHOOK_SECRET=$S" >> $f; fi; done; unset S; pm2 restart vsl-funnel-api vsl-funnel2-api vsl-consult-api vsl-admin-api --update-env'
```
4. Tell Claude "Razorpay secret done" — Claude then checks (length only) and confirms a real test webhook passes.

## 4. WATI webhook token (#20)

1. Generate a 40-character letters+digits token in your password manager.
2. WATI dashboard → Webhooks → the VSL inbox webhook URL → change it to end with `?token=<that token>`.
3. Put it on the server (the code reads the name `WATI_WEBHOOK_TOKEN`) — asks without showing it:

```bash
ssh -t -i ~/.ssh/vsl-mhs-key.pem ubuntu@3.7.61.33 'read -rsp "WATI webhook token: " S; echo; for d in admin-backend funnel-backend funnel2-backend 199-funnel-backend; do f=~/apps/vsl/$d/.env; cp -p $f $f.bak-wati-20261126; if grep -q "^WATI_WEBHOOK_TOKEN=" $f; then sed -i "s|^WATI_WEBHOOK_TOKEN=.*|WATI_WEBHOOK_TOKEN=$S|" $f; else echo "WATI_WEBHOOK_TOKEN=$S" >> $f; fi; done; unset S; pm2 restart vsl-funnel-api vsl-funnel2-api vsl-consult-api vsl-admin-api --update-env'
```

**Order matters for the code release:** the new code refuses Razorpay webhooks without `RAZORPAY_WEBHOOK_SECRET`
and WATI webhooks without `WATI_WEBHOOK_TOKEN` in production. Do steps 3 and 4 BEFORE the security code goes to
prod, otherwise payment webhooks get 503 and customers' WhatsApp replies stop reaching the inbox.

## 5. GitHub settings (#45, CI-1) — only you can change these

MyHealthSchool/Mhs-vsl-app → Settings:
- **Branches → add a rule for `main` and `staging`:** require a pull request before merging (at least 1 review), no force pushes.
- **Actions → General:** "Fork pull request workflows" → require approval for all outside collaborators; disable running workflows from fork PRs.
- **Actions → Runners:** the self-hosted prod runner should only be usable by this repo's `deploy.yml`.
- Remove repo write access from anyone who no longer needs it.

## 6. Needs the database/AWS owner (#16, #17, #19)

- **DB backups:** confirm the DB host 172.31.9.159 (or AWS snapshots) has a daily backup and that a restore was
  tested. Turn on WAL archiving (point-in-time recovery). Claude cannot reach that host.
- **DB TLS:** turn on `ssl` in that Postgres and then Claude switches the apps to `sslmode=require`.
- **SMS-CRM CI key on the VSL box:** `github-actions-prod-sms-crm` logs in as `ubuntu` (passwordless sudo) on the
  VSL prod box. Checked 26 Nov: it IS in use — the SMS-CRM's GitHub Actions deploy logged in with it at 11:58 UTC
  (the SMS-CRM app runs on the same server). So it can't simply be removed. Safer: give SMS-CRM its own Linux user
  (no sudo) that owns only `~/apps/sms-crm`, move that key there, and let its deploy restart only its own pm2 app.
  Agree this with the SMS-CRM owner first — a leak of that repo's CI secrets today means root on the VSL box.

## Done by Claude (no action needed)
- Daily DB backup from the app box (02:30 IST): read-only `pg_dump` → 7 days on the box + encrypted copy in S3
  (`db-backups/`, 30 days). First run 26 Nov 11:57 UTC: 110 MB, 89 tables; **restore tested** (all tables, 13,476
  leads, 37 users). Script `~/vsl-db-backup/backup.mjs`, log `~/vsl-db-backup/backup.log`. Point-in-time recovery
  (WAL archiving) still needs the DB host owner.
- Security headers (HSTS, nosniff, X-Frame-Options, Referrer-Policy) on all 7 VSL sites; nginx version hidden.
