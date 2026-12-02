# Deploying the B-Mark Approval Portal

The app is one Docker container plus one persistent disk mounted at `/data`, which holds the SQLite database and the uploads. Production mode (set in the Dockerfile) loads **no demo data**. On first boot it creates a single admin from these secrets:

| Secret | Example |
|---|---|
| `ADMIN_EMAIL` | `you@b-mark.me` |
| `ADMIN_PASSWORD` | 12+ characters. Change it after the first sign-in (sidebar → Change password) |
| `PUBLIC_URL` | `https://approvals.b-mark.me`. Client portal links are built from it |

## Option A — Fly.io (recommended: about $3–5 a month, deploys straight from this folder, no GitHub needed)

```bash
curl -L https://fly.io/install.sh | sh        # installs flyctl into ~/.fly
~/.fly/bin/flyctl auth signup                  # or: auth login (opens the browser)
cd bmark_approval_portal
~/.fly/bin/flyctl launch --copy-config --no-deploy --name bmark-approvals
~/.fly/bin/flyctl volumes create bmark_data --size 3 --region fra
~/.fly/bin/flyctl secrets set ADMIN_EMAIL=... ADMIN_PASSWORD=... PUBLIC_URL=https://bmark-approvals.fly.dev
~/.fly/bin/flyctl deploy
```

**Custom domain:** run `flyctl certs add approvals.b-mark.me`, add the DNS record it prints, then update `PUBLIC_URL`.

**Backups:** run `flyctl ssh console -C "node scripts/backup.js"`. It keeps the 14 latest snapshots on the volume. Fly also takes daily volume snapshots.

## Option B — Render (about $7.25 a month, needs a GitHub repository)

1. Push `bmark_approval_portal/` to a private GitHub repository.
2. In Render, choose **New → Blueprint** and pick the repository. `render.yaml` sets up the web service and a 5 GB disk.
3. Fill in `ADMIN_EMAIL`, `ADMIN_PASSWORD` and `PUBLIC_URL` when prompted.

## Option C — any VPS (Hetzner, DigitalOcean…)

```bash
docker build -t bmark-approvals .
docker run -d --restart=always -p 8080:8080 -v /srv/bmark:/data \
  -e ADMIN_EMAIL=... -e ADMIN_PASSWORD=... -e PUBLIC_URL=https://approvals.b-mark.me bmark-approvals
```

Put Caddy or nginx in front for HTTPS. The app expects HTTPS: it sets secure cookies and HSTS.

## After the first deploy

1. Sign in as the admin and change the password.
2. **Admin → Team & roles:** add the Head of Social Media, the Account Managers and the Creators. Each gets a temporary password.
3. **Clients → Add client:** each new client gets a private link and a password. Send them over two different channels.
4. In Google Drive, share asset files as **Anyone with the link → Viewer**, never Editor.
