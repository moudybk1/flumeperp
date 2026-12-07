# Deploying to one VPS

Both apps on one Debian 12 or Ubuntu 24.04 server. Caddy terminates TLS and proxies to the website
(Next.js on `127.0.0.1:3000`) and the terminal (`127.0.0.1:8787`); neither is reachable any other way.
The terminal keeps its database in `/var/lib/flume`, outside the checkout.

Below, `example.com` stands for your domain. Pick the server's region for latency to Pacifica's API and
your Solana RPC, and check the venues accept traffic from that country.

## Once

1. DNS: `A` (and `AAAA`) records for `example.com` and `app.example.com` pointing at the server.

2. Packages, firewall, SSH with keys only (`PasswordAuthentication no` in `/etc/ssh/sshd_config`):

   ```bash
   curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
   sudo apt install -y nodejs git caddy sqlite3 cron ufw unattended-upgrades
   sudo ufw allow OpenSSH && sudo ufw allow 80 && sudo ufw allow 443 && sudo ufw enable
   ```

3. A user and the code:

   ```bash
   sudo useradd --system --home-dir /srv/flume --shell /usr/sbin/nologin flume
   sudo install -d -o flume /srv/flume
   sudo -u flume -H git clone https://github.com/moudybk1/flumeperp /srv/flume
   ```

4. Settings. The terminal reads `apps/terminal/.env`:

   ```bash
   cd /srv/flume/apps/terminal
   sudo -u flume cp .env.example .env && sudo chmod 600 .env && sudo -u flume -H nano .env
   ```

   Set at least `PUBLIC_ORIGIN=https://app.example.com`, `FLUME_MASTER_KEY` (`openssl rand -base64 32`) and
   `SESSION_SECRET` (`openssl rand -base64 48`); leave `HOST` and `DATA_DIR` alone (the unit sets `DATA_DIR`).
   Keep a copy of `FLUME_MASTER_KEY` in a password manager: without it a live database, backups included,
   cannot open the agent keys it holds.

   The website reads `NEXT_PUBLIC_SITE_URL` at build time:

   ```bash
   echo 'NEXT_PUBLIC_SITE_URL=https://example.com' | sudo -u flume tee /srv/flume/apps/website/.env.production
   ```

   and its "open the app" link is `LINKS.app` in `apps/website/lib/site.ts`: set it to `https://app.example.com`.

5. Build (the commands under [Every deploy](#every-deploy), without the restart), then start everything:

   ```bash
   sudo cp /srv/flume/deploy/*.service /etc/systemd/system/
   sudo systemctl daemon-reload && sudo systemctl enable --now flume-terminal flume-website
   sudo cp /srv/flume/deploy/Caddyfile /etc/caddy/Caddyfile   # then put your domain in it
   sudo systemctl reload caddy
   ```

6. Backups, hourly:

   ```bash
   sudo install -d -o flume -m 700 /var/backups/flume
   echo '0 * * * * flume /srv/flume/deploy/backup.sh' | sudo tee /etc/cron.d/flume
   ```

   To copy them off the server, `sudo apt install rclone`, run `sudo -u flume -H rclone config` for your
   storage, and put the remote in the cron line: `0 * * * * flume REMOTE=b2:flume-backups /srv/flume/deploy/backup.sh`.

## Every deploy

```bash
cd /srv/flume
sudo -u flume -H git pull --ff-only
sudo -u flume -H npm ci --prefix apps/terminal && sudo -u flume -H npm run build:web --prefix apps/terminal
sudo -u flume -H npm ci --prefix apps/website && sudo -u flume -H npm run build --prefix apps/website
sudo systemctl restart flume-terminal flume-website
```

The website is down while `next build` runs (it clears `.next`), about a minute. A terminal restart drops
open streams for a few seconds; sessions with running plans come back by themselves.

Logs: `journalctl -u flume-terminal -f` (or `flume-website`, `caddy`).

## Restore a backup

```bash
sudo systemctl stop flume-terminal
gunzip -c /var/backups/flume/flume-live-<stamp>.sqlite.gz | sudo -u flume tee /var/lib/flume/flume-live.sqlite >/dev/null
sudo rm -f /var/lib/flume/flume-live.sqlite-wal /var/lib/flume/flume-live.sqlite-shm
sudo systemctl start flume-terminal
```
