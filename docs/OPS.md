# KoBox operations runbook

Day-2 operations for an installed box. Everything here goes through the `kobox`
CLI; the root worker (`kobox-worker.service`) stays the only privileged executor.
Neutral examples throughout — substitute your own hostnames.

## The scheduler

`kobox install` renders `/etc/cron.d/kobox` (component `scheduler`). Every entry
but `weekly-maintenance` **enqueues** a typed job (duplicate-free: a stopped worker never accumulates a
backlog); the worker executes at its own pace and a missed tick converges at the
next one. The table below describes `SCHEDULED_JOBS` in
`kobox/src/domain/maintenance/schedule.ts`, which is authoritative; the cron file
golden test (`test/golden/maintenance/cron-kobox.golden`) shows the rendered
result.

| Schedule | Entry | Replaces (legacy) |
|---|---|---|
| `*/5` | `kobox resolve-dyndns` | DynamicAddressResolver |
| `*/5` | `kobox send-mails` | SendMails |
| `*/5` | `kobox evaluate-fair-use` | LogServerAndQuota + fair-use policing |
| `0 */6` | `kobox update-blocklists` | BlocklistsRTorrent + PeerGuardian update |
| `10 0` | `kobox renew-tracker-certs` | GetTrackersCert |
| `30 5` | `kobox run-backup` | Backup-Manager |
| `*/15` | `kobox index-media` | (new: files also arrive over SFTP) |
| `20 *` | `kobox sample-disk-usage` | (new: the portal cannot read quotas) |
| `40 5` | `kobox check-package-updates` | (new: what the night left to install) |
| `15 *` | `kobox report-nightly-upgrades` | (new: see "System updates") |
| `0 18 * * 1` | `kobox announce-restart` | (new: see "The Tuesday window") |
| `0 5 * * 2` | `kobox weekly-maintenance` (inline) | GitHubRepoUpdate / UpgradeMe |
| `5 *` | `kobox send-pending-transfers` | each member's sync crontab line |
| `*/10` | `kobox restart-stalled-hash-checks` | (new: see "A download stuck Queued") |
| `*/2` | `kobox pause-downloads-when-full` | (new: see "A member whose space is full") |

Gone by design: the `MySB_jobs_check` watchdog (systemd `Restart=` supervises
cron and the worker), per-user rtorrent status loops (systemd units), LetsEncrypt
renew (`certbot.timer`), and the daily self-update: the legacy ran a
`git reset --hard` every day, its first cause of outages. KoBox moves on once a
week, only to a release whose CI passed, through the transactional upgrade (see
"The Tuesday window").

The same component installs `kobox-boot-check.timer`: three minutes after each
start, `kobox boot-check` says whether the box came back whole (see "The Tuesday
window").

## Backups & restore

- `kobox run-backup` (also daily via cron): online SQLite dump (`.backup`,
  WAL-safe) + `tar.gz` of `/etc/kobox` and `/etc/letsencrypt` under
  `/var/backups/kobox/<stamp>/` (0700 root).
- Rotation: TTL 7 days, always keeping the newest 3 — a box that slept for a
  month never wipes its whole history. Tune with `KOBOX_BACKUP_TTL_DAYS`,
  `KOBOX_BACKUP_KEEP_MIN`, `KOBOX_BACKUP_ROOT`.
- **Restore**: `kobox restore-backup /var/backups/kobox/<stamp> --yes` —
  stops the worker, moves the live DB aside to `<db>.pre-restore` (never
  deleted), copies the dump in place, restarts the worker. Config archives are
  restored manually (`tar -xzf … -C /`) if needed — they rarely are, because
  every KoBox config re-renders from the DB.
- **Members' restart kits**: each backup also holds `members/<username>.tar.gz`,
  what lets a member's rTorrent start again by itself if `/home` is lost: its
  session (`rtorrent/.session`), the kept `.torrent` files (`rtorrent/torrents`),
  the drop-ins (`rtorrent/config.d`) and the member's `scripts`. Paths are
  relative to the home, owners and modes recorded. Downloads are not in it:
  rTorrent fetches them again. A member whose archive fails is logged by the
  worker (`backup: restart kit not archived`) and the rest of the backup goes on.
- **Restoring `/home`** after a disk replacement, once `/home` is mounted again,
  for each member (`alice` here):

  ```sh
  systemctl stop rtorrent-alice
  install -d -o alice -g alice -m 0711 /home/alice
  tar -xzpf /var/backups/kobox/<stamp>/members/alice.tar.gz -C /home/alice
  kobox --direct render-rtorrent-config alice   # dirs, .rtorrent.rc, unit
  systemctl start rtorrent-alice
  ```

  `kobox install` does not touch members' homes: `render-rtorrent-config` is
  what recreates the watch, complete and log directories and the files KoBox
  renders. rTorrent then reloads its list from the session and downloads the
  data again; nobody re-adds a torrent.

## Upgrades (transactional, versioned)

```
kobox upgrade --to v1.2.0        # a git tag or commit, always pinned
kobox upgrade --rollback         # back to the previous release
```

What `--to` does, in order — any failure leaves the running release untouched:

1. `git fetch` (skip with `--offline`) and verify the ref exists. A ref that
   resolves to the release already running is refused: staging it would
   first remove the tree the worker runs from. The box clone
   follows `main` only; a commit from another branch is fetched by name when
   given as its **full** sha (a short sha cannot be asked of the remote).
2. Stage a **separate git worktree** under `/opt/kobox/releases/<sha>` — the
   running tree is never mutated (anti-`GitHubRepoUpdate`).
3. `pnpm install --frozen-lockfile && pnpm build` in the staged tree.
4. **Backup the DB**, then run the staged build's `kobox migrate`.
5. Flip the `/opt/kobox/current` symlink atomically and restart the worker.
   If it does not come back within ~10 s, flip back automatically and fail loudly.
6. Remove every other release tree and its ledger row, except the one just
   left (the rollback target). Each tree holds a checkout with its
   `node_modules` and build, and the Tuesday window adds one a week. A tree
   that will not go away is left for the next upgrade, never an error.

The `releases` table is the ledger (`staged/current/previous/failed`). Rules:

- **Migrations must stay additive** (no dropped/renamed columns in a release
  that the previous release must still boot against): rollback keeps the
  migrated DB; the step-4 backup covers disasters.
- Never edit `/opt/kobox/current` by hand while the worker runs.
- Env knobs: `KOBOX_REPO_DIR`, `KOBOX_RELEASES_DIR`, `KOBOX_CURRENT_LINK`.

## Mail relay (outbox)

Every mail (alerts, invitations, password links, transfer reports) is handed
to the local Postfix over SMTP on `127.0.0.1:25` the moment it is written. Once
Postfix answers "queued", the mail is on its disk and Postfix retries the relay
on its own (`mailq` shows what waits); KoBox records it as `sent` in the `mails`
table, for the record. When Postfix refuses or does not answer within 5 s, the
mail stays `pending` in that table instead, and the `send-mails` pass every
5 min retries it with backoff 5 m → 30 m → 2 h → 12 h, then a terminal `failed`
state after 5 attempts (visible in the table, never silently dropped).

To relay through an authenticated SMTP provider:

```
printf '%s' 'the-password' | kobox configure-mail-relay \
  --host smtp.example.net --port 587 --user relay-login
```

Direct root command, the same path as the Mail relay page: it stores the relay
with its password sealed by the host key (so the page shows the relay in use and
the box can re-apply it), then writes `/etc/postfix/sasl_passwd` (0600) +
`postmap`, sets `relayhost`/SASL/TLS via `postconf` and reloads Postfix. The
password never travels in a job. Postfix hands it over only to a relay whose
certificate a public authority signed for that very host name; otherwise the
mails wait in `mailq` with the reason. A relay saved before 2026-12-28 keeps
accepting any certificate until it is saved again.

## Let's Encrypt

Set `KOBOX_LE_DOMAIN` and `KOBOX_LE_EMAIL`, then re-run `kobox install`: the
`letsencrypt` component obtains the certificate through the always-on `:80`
ACME block (webroot — no downtime) and flips the portal vhost from snakeoil to
the live chain under the `nginx -t` guard. Renewals are `certbot.timer`'s job;
the rendered deploy hook reloads nginx after each real renewal. Without a
public FQDN the component stays `skipped` and snakeoil remains.

## Blocklist enforcement (ipset, pgl retired)

pgl was never packaged for Debian 12; KoBox replaces it (decision 2026-07-25):

- `update-blocklists` chains `apply-ipset`: the merged ranges land in the
  kernel set `kobox-bl` via `/etc/kobox/blocklist.ipset` (staging set + atomic
  swap), and the firewall drops matching sources before any service accept.
  Member addresses are trusted **before** the drop — the old `allow.p2p`
  semantics, structurally.
- rtorrent-side enforcement (`ipv4_filter` per user) is independent and keeps
  working even where the kernel lacks `ip_set` (the component then reports
  `skipped`, honestly).
- After reboot, `kobox-firewall.service` recreates the set and replays the
  rendered file before restoring the rules.

## DNS: switching the box to its local resolver

`kobox install` never touches `/etc/resolv.conf` (the legacy clobbered it).
bind listens on 127.0.0.1 and on the box's address in each VPN tunnel, which is
the resolver every VPN client is told to use (and nobody else is answered), with
the KoBox blacklist zones, and
forwards to `dnscrypt-proxy` on 127.0.0.1:52, which Debian 13 packages again,
so queries leave the box encrypted. Where dnscrypt-proxy is not packaged, the
component reports `skipped` and bind recurses directly. To make the box itself
use bind, opt in deliberately:

```
echo 'nameserver 127.0.0.1' > /etc/resolv.conf.kobox
# review, then switch (reversible):
cp /etc/resolv.conf /etc/resolv.conf.orig && cp /etc/resolv.conf.kobox /etc/resolv.conf
```

On DHCP/cloud images, persist through your network manager instead of the raw
file. Revert by restoring `resolv.conf.orig`.

## Pinned releases (`pins.json`)

ruTorrent, NanoMon, speedtest, Nextcloud, its `user_saml` app and rTorrent
install only from a pinned release whose sha256 is checked: there is no baked default for a
moving upstream. The pins live in one file, `kobox/pins.json`, shipped with
each KoBox release:

```json
{ "rutorrent": { "url": "https://github.com/Novik/ruTorrent/archive/refs/tags/v5.3.29.tar.gz",
                 "sha256": "b857f6a1…" } }
```

Keys: `rutorrent`, `nanomon`, `speedtest`, `nextcloud`, `nextcloudSso`,
`rtorrent`. A component the file leaves out skips and says so (rTorrent falls
back to Debian's, which the config KoBox writes no longer suits). The file is checked when read
(https only, 64 hex characters, no unknown key), and a unit test checks the
shipped one.

A new version of a component is therefore a commit to `pins.json`, tested by
the CI like any other, and the Tuesday window installs it with the release that
carries it. `kobox install` re-vendors a component whose sha differs from the
installed marker.

Nobody has to look for new versions: every Sunday at 06:00 UTC the workflow
`.github/workflows/kobox-pins.yml` asks each upstream for its releases
(`kobox/src/tools`, unit-tested) and opens **one pull request per component**
with a newer one, its sha256 computed from the download and checked against the
sum upstream publishes (GitHub's asset digest, Nextcloud's `.sha256`). A new
rTorrent is built first (see "rTorrent: KoBox's own build"). GitHub merges each
pull request once its required checks passed, and `kobox-ci` then runs on
`main`, whose newest commit the Tuesday window installs only when green. A pull
request still open an hour later (red CI, refused merge) gets a comment and
turns the run red (`kobox/tools/pins/wait-for-merge.sh`). Nextcloud is never
merged by itself: its upgrade moves a database. Within its major it gets a pull request
for a person; a new major opens an issue instead, because its PHP requirement
and `user_saml` need a person. A merged pin goes out the next Tuesday, and the
window goes back by itself if the box does not hold. Run it by hand from the Actions tab (`workflow_dispatch`), or locally:

```
cd kobox && pnpm build && node dist/tools/watchPins.js plan
```

The pull requests are opened by a private GitHub App installed on this
repository only, because GitHub holds the CI of one opened with the workflow
token until a person approves it, and does not count a `workflow_dispatch` run
as a required check. To set it up (Settings → Developer settings → GitHub Apps):

- repository permissions **Contents** and **Pull requests**, both read and
  write; no webhook, nothing else;
- its client ID in the Actions variable `PINS_APP_CLIENT_ID`, a generated
  private key (the whole `.pem`) in the Actions secret `PINS_APP_PRIVATE_KEY`;
- "Allow auto-merge" on in the repository's settings.

To revoke it, delete the key on the App's page: the watch then fails before it
proposes anything.

Until 2026-12-23 the pins were `KOBOX_<COMPONENT>_URL` and `_SHA256` variables
in `/etc/kobox/worker.env`. They are no longer read: `kobox install` says so for
each one still set and drops it from `worker.env`. `KOBOX_PINS_FILE` points at
another file; the E2E uses it to pin local fixtures.

### rTorrent: KoBox's own build

Debian 13 ships rTorrent 0.9.8 (2019), which private trackers refuse for its
known flaws, and upstream publishes source only. So KoBox builds it once in CI
and pins the result. The weekly watch does it all when upstream publishes a
new version:

1. It records the sha256 of upstream's `libtorrent-<v>.tar.gz` and
   `rtorrent-<v>.tar.gz` in `kobox/tools/rtorrent/upstream.sha256`
   (`add-upstream-sums.sh`), on a branch `pins/rtorrent-<v>`.
2. `.github/workflows/rtorrent-build.yml` builds it there in `debian:trixie`
   (libtorrent linked statically) and publishes
   `rtorrent-<v>-trixie-amd64.tar.gz` as a release of this repository.
3. It pins that asset as `rtorrent` in `pins.json` and in the e2e's
   `test/fixtures/pins-e2e.json`, opens the pull request and merges it once
   the CI passed. The end-to-end tests run members on the new build: a config
   command the release no longer knows stops rTorrent there, and the pull
   request stays open for a person.

By hand, the same steps: `add-upstream-sums.sh <v>`, push the tag
`rtorrent-v<v>`, pin the asset.

Each build lives in `/usr/local/lib/kobox-rtorrent/<sha256>/`, so placing a new
one restarts nobody. `kobox install` then renders every member's rTorrent
again (job `render-rtorrent-configs`): the unit that starts the new build and
the config written for it change together, and each running member restarts
once, onto the pair. Debian's `rtorrent` package stays installed, for the
libraries the build links against and for a release rolled back to the old
config. Sessions written by 0.9.8 load as they were (checked on 2026-12-24:
completed, started, folder and finish date kept, no hash check).

### How a new release goes in

A new release of ruTorrent, Nextcloud, its `user_saml` app or speedtest is
never extracted over the running one. Until 2026-12-22 it was, and whatever
upstream had dropped stayed behind: Nextcloud 35.0.4 then stopped on a
migration it no longer ships, and its integrity check listed 275 extra files.
Now the archive is extracted into `<dir>.next`, the few paths KoBox must carry
are copied across, and two renames swap it in:

| Component  | Tree                              | Carried over                               |
|------------|-----------------------------------|--------------------------------------------|
| ruTorrent  | `/var/www/rutorrent`              | `conf/users` (members' settings)           |
| Nextcloud  | `/var/www/nextcloud`              | `config/config.php`, `apps/user_saml`      |
| user_saml  | `/var/www/nextcloud/apps/user_saml` | nothing                                  |
| speedtest  | `/usr/local/lib/kobox-speedtest`  | nothing                                    |

The files the installer renders inside a tree are written again after the
swap. The tree that was running stays beside it as `<dir>.previous` until the
next release (except `user_saml.previous`, removed at once: Nextcloud would read
it as an app).

An installed Nextcloud is moved inside a maintenance window: its database is
copied to `/var/backups/kobox/nextcloud-before-upgrade.db`, maintenance mode
goes on, the tree is swapped, `occ upgrade` runs, maintenance goes off. If
`occ upgrade` fails, the database copy and `<dir>.previous` are put back,
maintenance goes off, and the install fails without recording the release, so
the next run tries again.

## Pinning Nextcloud

Like ruTorrent, `nextcloud` installs only from its pin in `pins.json`, and it
also needs the password of its own admin account. Without both, the component
reports `skipped` and says which one is missing.

```
export KOBOX_NEXTCLOUD_ADMIN_PASSWORD=$(openssl rand -base64 24)
kobox install
```

Nextcloud 35 needs PHP 8.3 or later; Debian 13 ships 8.4. The admin password
is a secret: it reaches the worker's environment only, never the portal's.

A member signed in to the portal opens Nextcloud already signed in, through
Nextcloud's SSO app (`user_saml`) in its environment-variable mode, pinned as
`nextcloudSso`. Without that pin Nextcloud asks for the password again (the
install says so, nothing fails).

nginx asks the portal who is signed in before every Nextcloud request (a check
that never refuses) and hands the name to PHP as `KOBOX_PORTAL_USER`, the one
variable the app opens sessions from. Nextcloud believes that name without
checking it, so nothing but nginx may set it: a client cannot, as its headers
only reach PHP as `HTTP_*`. No Nextcloud account is ever created that way, and
the desktop and mobile apps keep signing in with their own credentials.
Signing out of the portal does not end a Nextcloud session already open.

A member signs in to Nextcloud with their portal password. Their account is
created with it, their three rTorrent folders mounted at its root (dropping a
`.torrent` into Watch starts the download), and every password change on the
portal changes it there too. A member created before Nextcloud was installed
gets their account at their next password change.

## My media (the Cakebox successor)

Users see what landed in their completed downloads at **/media**, play what a
browser can play, and download the rest. Cakebox-light did this until upstream
archived it in 2018; this replaces it with something that has a session, CSRF
and per-user scoping, which it never had.

Three roles, deliberately separate:

- the **root worker** indexes `~user/rtorrent/complete/` into the database —
  chained after a finished torrent, plus a sweep
  every 15 min because files also leave over SFTP;
- the **portal** lists from those rows, so it keeps `ProtectHome=yes` and no
  disk access at all;
- **nginx** streams the bytes through an `internal` location, reachable only via
  a redirect the portal emits after checking the session and that the file
  belongs to that user. nginx handles range requests, so seeking works.

> **One permission is widened for this.** User homes are set to `0711` at
> creation: traversable so nginx can reach an authorised file, **not listable**,
> so nothing can enumerate a home. The completed-downloads directory itself is
> already `0755` (rtorrent needs it). Existing accounts created before this keep
> their old mode — `chmod 0711 /home/<user>` to bring them in line.

Browsers play mp4/webm/ogg; an mkv or an H.265 file is offered as a download
instead of a player that would show a black rectangle. Transcoding is out of
scope — it would be a different, far heavier project.

> **Upgrading a vendored binary that is running.** `fetchVerified` writes beside
> the target and renames into place. Overwriting directly fails with `ETXTBSY`
> when the target is an executable the kernel is running — every upgrade of a
> daemon whose unit is up. The rename replaces the *name*: the running process
> keeps the old inode until it is restarted, which the component does. It is also
> atomic, so a crash mid-write cannot leave a truncated artifact behind a
> checksum marker that declares it good.

## Re-running `kobox install`

`kobox install` walks the **whole catalogue** every time, in dependency order,
and each component decides for itself whether there is anything to do: a marker
that already matches, a package already installed, a rendered file whose content
has not changed. Converging is the planner's job, no-oping is the installer's.

That is what makes a **re-pin land**. Point `nanomon` in `pins.json` at a new
release, re-run, and the component re-vendors
because its marker no longer matches. It used to skip anything already recorded
as `installed`, so the comparison inside the installer was never reached and a
re-pin did nothing at all — the registry row had to be edited by hand.

The report tells you what **this run changed**: `installed` lists the components
this pass brought up, `alreadyInstalled` the ones that were converged before it
started. A fully converged box still pays no `apt-get update`.

A failure stops the run at that component, records the reason, and exits
non-zero. Re-running walks from the top again — the components before it converge
in seconds — and arrives at the one that failed.

## Restarting a managed service

**Health → Managed services** restarts a KoBox-managed unit without a shell:
nginx, kobox-portal, kobox-nanomon, fail2ban.

The list is a **closed set** in the domain, not a free text field. An open
"restart any unit" control would be a root shell behind a nicer form — it would
reach sshd, or systemd itself. The screen is built from that same set, so the
form and the guard cannot drift apart, and the worker re-validates the name a
third time before it reaches `systemctl`.

`kobox-worker` is deliberately absent: it is the process that carries out the
restart, so restarting it from one of its own jobs would kill it mid-flight and
leave the job neither done nor failed. That one stays `systemctl restart
kobox-worker` from a shell.

Disk, CPU, memory and network are **not** duplicated here — NanoMon already
reports them at `/monitoring`.

## Reading a unit's journal

**Logs** shows the last 200 lines each KoBox unit wrote — nginx, kobox-portal,
kobox-nanomon, fail2ban and kobox-worker. Same closed-set
discipline as the restart control: `journalctl` on an arbitrary unit from a web
page would hand over the whole host's journal, including sshd and every
authentication failure on the box.

`kobox-worker` **is** here, unlike the restart list: reading a journal costs the
worker nothing, and its own log is usually the one that answers "why did that
job fail". Reading is not restarting.

An excerpt is a photograph, not a live feed. Nothing on that page refreshes on
its own, so each card states when it was captured — an excerpt from three days
ago diagnosed as if it were current is worse than no excerpt at all. The portal
never reads a journal itself: it enqueues `capture-service-log`, the root worker
runs `journalctl`, and the result lands in the database for the page to render.

Each unit keeps exactly one excerpt: a new capture replaces the previous one.
200 lines per unit per capture, archived forever, would grow the database
without anyone ever reading the older copies.

## System updates

Debian's updates install themselves every night; the portal reports them and
keeps a button for what the night left behind.

### At night

The `unattended-upgrades` component installs Debian's own `unattended-upgrades`
and sets it to take **every stable update**: point releases, `stable-updates`
and security. Until 2026-12-22 nothing installed on its own and the button was
the only way; the box ran a kernel two months old because nobody clicked, and a
plain `apt-get upgrade` would not have taken the new kernel anyway.

| When | What |
|---|---|
| 04:00 | `apt-daily.timer` refreshes the package lists |
| 04:30 | `apt-daily-upgrade.timer` installs the updates |
| 05:40 | `kobox check-package-updates` records what is still upgradable |
| every hour at :15 | `kobox report-nightly-upgrades` reports the last night once it has ended |

The rules, in `/etc/apt/apt.conf.d/52kobox-unattended-upgrades` and two timer
drop-ins under `/etc/systemd/system/apt-daily*.timer.d/kobox.conf`:

- **No restart.** A package that needs one leaves `/var/run/reboot-required`;
  the restart is KoBox's to schedule, announced to the members the day before.
- **No removal**, except old kernels: a 1 GB `/boot` holds about fifteen, and
  Debian 13 ships one a month. The running kernel and the newest always stay.
- **A configuration changed by hand is never overwritten.** unattended-upgrades
  does not answer a configuration prompt: it holds that package back, and it
  stays on the **Updates** page for an admin to install from a shell.
- A daemon that was updated restarts, so a transfer can drop for a moment;
  OpenVPN restarting cuts the tunnels for a few seconds and the clients come
  back on their own.

The report goes to the operator's channels (ntfy, the alert address):

- **packages installed**: the list, and whether a restart is now awaited. Not
  mailed to every admin: it calls for nothing.
- **a failed night**: the errors from the log, mailed to every admin too.
  Nothing is retried before the next night. The full log is
  `/var/log/unattended-upgrades/unattended-upgrades.log` and `-dpkg.log`.
- **no night for two days**: the timer stopped, or the updates were switched
  off by hand. Sent once, until a night runs again.
- **nothing to install**: nothing is sent.

What was last reported is kept in `/var/lib/kobox/nightly-upgrades.reported`.

To switch it off, set `KOBOX_AUTO_UPDATES=off` in `/etc/kobox/worker.env` and
run `kobox install`: the drop-ins and the apt file go, the package stays, and
the button below is the only way again. The Tuesday window goes with them. Expect one "no night for two days"
notice afterwards.

### The Tuesday window

Once a week KoBox moves to its newest release and, when Debian awaits it,
restarts the box. Everything happens at a fixed, announced time.

| When | What |
|---|---|
| Monday 18:00 | `kobox announce-restart`: if `/var/run/reboot-required` exists, every active member gets a mail in their language, "the seedbox restarts tomorrow around 5 am", and the day is kept in `/var/lib/kobox/restart-announced-for` |
| Tuesday 05:00 | `kobox weekly-maintenance`, run inline by cron as root |
| 3 min after a start | `kobox boot-check`, from `kobox-boot-check.timer` |

`weekly-maintenance` runs inline rather than as a queued job because moving to
a new release restarts the worker. In order:

1. **A job running?** The window skips the week: an upgrade or a restart
   would cut it short. The operator is told.
2. **A newer release?** It asks GitHub's public API, with no token, for the
   newest commit of `main` and its CI checks (the repository is read from the
   clone's `origin`). It installs it only when every check passed (success,
   skipped or neutral) and at least 30 GiB is free where releases are built:
   `kobox upgrade --to <sha>`, then `kobox install` run by the new release, so
   changed component pins come in too. A failed upgrade flips back by itself.
   A release an earlier window went back from (step 3) is not installed
   again: the window waits for a newer one (`/var/lib/kobox/rejected-release`).
3. **Did it hold?** Two minutes after the install, then eight minutes later,
   it reads the box: failed units, firewall, each member's rTorrent (running,
   and how many times systemd restarted it), the portal. A failed install, a
   problem at the end, or an rTorrent restarted in between (a crash loop reads
   "active" between two crashes) sends KoBox back: `kobox upgrade --rollback`,
   then `kobox install` by the previous release, which renders its own configs
   and rTorrent build again. Every admin is told what broke, and the box is
   not restarted that week. The watch runs in the release doing the window,
   so a change to it takes effect the Tuesday after it is installed.
4. **A restart?** Only when Debian awaits one **and** the members were told
   on Monday for today. Awaited since Monday evening: it waits a week.

A failed step ends the window there, and the box is not restarted. Nothing is
retried before the next Tuesday.

What the operator hears (ntfy, the alert address):

| Notice | Who | Means |
|---|---|---|
| KoBox upgraded to `<sha>` | operator | done; `kobox upgrade --rollback` brings the previous one back |
| KoBox went back to `<sha>` | every admin | the new release broke the box (the notice lists what); find why before a newer release is published |
| `<sha>` not installed again | operator | the newest release is the one a window went back from |
| `<sha>` waits for its CI | operator | a check failed or still runs: KoBox stays this week |
| could not look up its newest release | operator | GitHub did not answer, or `origin` is not on GitHub |
| not installed: the disk is too full | every admin | free space, next Tuesday tries again |
| maintenance stopped at the upgrade / rollback | every admin | the step and its error; the box was not restarted. At the rollback, KoBox may be left on the broken release: `kobox upgrade --rollback` by hand |
| maintenance skipped this week | operator | the worker was in a job |
| the box restarted, everything came back | operator | from the check after the start |
| the box restarted with N problems | every admin | failed units, firewall not loaded, a member's rTorrent down, portal not answering |

`KOBOX_AUTO_UPDATES=off` (see "At night") switches the window off too: after
`kobox install`, `/etc/cron.d/kobox` has neither `announce-restart` nor
`weekly-maintenance`, and upgrades and restarts are operator-run again. The
check after each start stays.

### The Updates page

**Updates** shows what `apt` considers upgradable, and offers two buttons:

- **Check for updates**: `apt-get update` then `apt list --upgradable`. Free,
  changes nothing.
- **Install them**: `apt-get upgrade --with-new-pkgs -y` with `--force-confold`,
  non-interactive. `--with-new-pkgs` takes a new kernel, which comes as a new
  package; it still never removes one. It restarts the daemons that were
  updated, and never reboots.

Applying re-checks immediately afterwards, so the screen reflects what is
actually installed rather than the list that was there before.

A conffile prompt would hang the worker until its timeout, so `DEBIAN_FRONTEND=
noninteractive` and `--force-confold` are not optional: the button keeps your
existing config files. If a package genuinely needs a config decision, make it
from a shell.

## Looking at the configuration

**Config** shows every file KoBox writes onto the box, as it is on disk right
now. Read-only — and read-only in the interface, not merely in the UI: the port
the page depends on has a `read` method and nothing else, so there is no write,
upload or delete to accidentally expose later. A screen that can edit `/etc`
from a browser is a root shell, whatever the form around it looks like.

The request carries a catalogue **id**, never a path. There is no path
concatenation anywhere in the flow, so there is no traversal to defend against:
an id that is not in the catalogue is a 400 before anything touches the disk.

The catalogue is built at load time, and the constructor refuses any path that
lives under `/etc/kobox` or `/etc/openvpn`, ends in `.env`/`.pem`/`.key`/`.crt`,
or is named `*htpasswd*`. That is deliberate: the screen's safety argument is
"no entry carries a secret", and an argument that lives only in a review comment
is one nobody enforces. Adding an entry pointing at `worker.env` does not fail
review — it fails to load.

The portal reads these files **directly**, as the unprivileged `kobox-portal`
user, with no job and no root. That only holds because every catalogued file
installs world-readable, which is a property of the installer rather than of the
reader — so the E2E asserts it on a real box: every catalogued file that exists
must be readable by `kobox-portal`, and `worker.env` and the host private key
must not.

Two things are deliberately absent:

- **The SSH drop-in** (`/etc/ssh/sshd_config.d/90-kobox.conf`). It holds no
  secret, but KoBox installs it `0600`. Loosening a hardening file so a viewer
  could read it would trade real protection for convenience, and listing it
  while the read always fails would report "not on this box" for a file that is
  right there. Read that one from a shell.
- **Anything holding a secret**: `worker.env`, `portal.env`, the host private
  key, the VPN PKI, the nginx htpasswd.

A file that is simply missing reads as "not on this box", which is the normal
answer when the component it belongs to was never installed — no NFS means no
exports file. Content is capped at 256 KB and says so when it truncates: the
per-user nginx map grows with the member list, and nothing should try to paint
an unbounded file into a browser.

## Getting a torrent onto the box

Three ways in, and the **folder** matters more than the method: it decides where
the download lands and, if its owner asked for it, whether it is sent on.

1. **ruTorrent** — add a `.torrent` or a magnet, pick a folder.
2. **A watch directory** — drop a `.torrent` into `~/<member>/rtorrent/watch/<folder>/`
   over SFTP, NFS or SMB. rTorrent picks it up within seconds, already filed.
   This is what a *Torrent Blackhole* download client does: Sonarr or Radarr
   writes the file locally, a script pushes it across.
3. **A program driving rTorrent directly** — Sonarr and Radarr configured with
   the **rTorrent** client rather than the blackhole. See below.

Both automation styles are supported on purpose: an operator should not have to
change how their *arr stack works to move to KoBox.

### Public trackers and how a torrent arrived

A tracker is registered, and its certificate read, at a public address only: a
torrent names the host and root makes the call, so a name leading to the box or
to a private network is ignored.

A member's instance can refuse public trackers. That decision needs to know
whether a torrent is private, and **where that answer comes from used to depend
on how the torrent arrived**: reading the `.torrent` file works for a watch
directory, and there is no file at all for an XMLRPC add. MySB lost the
attribute on that path and blocked private torrents as if they were public,
which is why an operator ended up disabling the rule for themselves, losing the
protection for every torrent to fix it for one kind.

KoBox asks **rTorrent** instead: `d.is_private` rides on the `inserted_new`
event, so the rule reaches every add the same way and nobody needs a bypass. The
`.torrent` file is still read when there is one, for tracker discovery.

If neither is available (an old shim that has not been re-rendered), the torrent
is skipped rather than judged. Deciding either way would be a guess about
somebody's tracker. `kobox install` re-renders the shims, so this resolves
itself.

### A download stuck "Queued"

A `.torrent` dropped into a watch folder is loaded stopped, the worker vets its
tracker, then starts it. rTorrent then checks the data it already holds, one
download at a time, in its hash queue; ruTorrent shows a download waiting there
as **Queued**. Seen on 2026-11-11 with rTorrent 0.9.8: of two downloads dropped
together, one waited a day in a queue where nothing was being checked, until its
member started it by hand. The cause did not reproduce in the E2E container.

`kobox restart-stalled-hash-checks` (every ten minutes) looks at each member's
queue. A queue where downloads wait and none is checked has stalled; a download
seen there at two passes in a row is restarted (`d.stop`, `d.start`), what a
member does from ruTorrent. The worker logs each one as
`hash queue stalled: download restarted` with the member and the info hash:
every line is a clue to the cause, so look for them before deciding the net can
go.

### A member whose space is full

A member's rTorrent that writes past their allowance is killed by the kernel
(SIGBUS), restarted by systemd, and killed again a few seconds later. Seen on
2026-12-14: seven seasons added at once filled a member's space and their
rTorrent restarted more than two hundred times in an hour.

`kobox pause-downloads-when-full` (every two minutes) reads each member's
usage. From 95 % of their allowance it pauses every download still running
(`d.stop`, then `d.save_full_session` so the pause survives a crash); finished
torrents keep seeding. The member gets one mail saying so, with the link to
their cleanup page, and the admins one notice (`Downloads paused for <member>:
space full`) with the member's usage. Back under 90 %, only the downloads KoBox paused are started
again; between the two lines nothing moves. The worker logs
`space full: downloads paused` and
`space back under the critical line: downloads resumed` with the member.

If rTorrent still crash-loops, the alert mail says so: the fair-use pass counts
a restart by systemd within the last ten minutes as unhealthy, and names a
full space when it finds one. Restarting does not help; freeing space or raising
the allowance does.

### Connecting an app (Sonarr, Radarr, a script)

A program has no browser session, so it authenticates with **HTTP Basic**: the
member's username, and an **app token** they issue from their Account page,
never their password. A member holds one token per program (up to 10), each
under a name of their choosing, so throwing one away leaves the others working.

```
host      <the box>            port 8189, TLS on
url path  /ru/plugins/httprpc/action.php
username  <the member>
password  <the app token>
```

The token is 32 bytes of CSPRNG. Only its sha256 is stored (table
`app_tokens`), so the portal shows it **once**, on the page that issued it, and
can never show it again. The list shows when each token was made and last used
(to the hour), and *Throw it away* revokes one everywhere at once. A password
change, by the member or an admin, revokes them all. A leaked download-client
config therefore costs the member a token, not their account.

> **Why not the account password.** MySB accepted it on this endpoint, so a
> download-client settings file on another machine held credentials that also
> opened the portal, SFTP and the VPN. The token is revocable on its own and
> grants nothing but this.

A wrong token never touches the sign-in lockout: it cannot be guessed, and
counting it would let anyone lock a member out. Each one logs the line the
`kobox-portal` fail2ban jail counts. A suspended member's token is refused. A member still on
a temporary password is refused here too, until they have set their own.

## Sending finished downloads to a member's own machine

**Sending** (member side) has two halves: the folders, and where they go.

Each folder carries a mode — keep it here, send it a bit later, send it straight
away. A new folder starts at *keep it here*: turning on a copy to somebody
else's machine is their decision, not a default.

A folder set to send queues what finishes from then on. **Send what is already
here**, beside a folder that sends, queues its finished downloads from before
too, each as if it had just finished: still-running downloads and anything
already queued or sent are left out, and so is what is gone from the disk.

A member renames or removes a folder from the same page, but only while it holds
nothing: its downloads seed from its path, and moving them under a seeding
torrent is not done behind its back. The page checks the media index; the
worker checks the disk again and removes the watch, complete and torrents
directories with `rmdir`, so anything that lands in between keeps the folder.
A renamed folder keeps its mode.

The destination is one per member: address, port, account, password, and a root
folder. Each folder lands in a folder of the same name over there, which is what
the legacy did and what members' NAS layouts already assume.

### What is deliberately different from MySB

- **The password is never in the clear.** MySB kept it in the member's own
  SQLite file and passed it as `sshpass -p <password>` — visible in `ps` to every
  other member of the box. KoBox seals it with the host RSA key (see "The host
  key pair") and hands it to `sshpass -e` through the
  environment. It never reaches an argv, and the portal cannot open one: sealing
  needs the public half, opening needs the private half, and no single process
  holds both.
- **The host key is pinned.** MySB passed both `StrictHostKeyChecking=no` and
  `UserKnownHostsFile=/dev/null`, which hands a member's own NAS credentials to
  whatever answers on that address. KoBox pins on first sight
  (`accept-new`) into `/var/lib/kobox/sync/<member>.known_hosts`, one file per
  member, and refuses — visibly, on the page — if the identity ever changes.
- **Nothing is interpolated.** Address, account and remote path are value
  objects before they can reach a command line. A host starting with a dash
  would be an ssh option rather than a host; a remote path containing `..` would
  climb out of the folder they chose. Both are refused at the boundary.

### Testing it

**Test it now** enqueues `check-sync-destination`, and saving the destination
queues the same check; the page waits for its verdict either way. The root
worker opens the password, lists the remote folder with `rsync --list-only`, then
proves it can write there by making a folder of its own and removing it. The
verdict is stored and shown back in words: whether the machine answered, whether
the account was accepted, whether the folder is there and can be written to, and
the fingerprint it identified itself with.

A check that finds the connection working puts back in the queue the member's
transfers that failed for want of it: a refused account, password or folder, an
identity to accept, a machine that did not answer or dropped the line. It leaves
alone what a check proves nothing about (no room left over there, a file gone
from the box, an rsync error KoBox does not recognise). What it puts back leaves
the way its folder sends, and the page says how many went back.

Nothing runs a shell on the member's machine, only rsync: a Synology gives an
ssh shell to administrators alone, and an ordinary account allowed rsync and
SFTP must be enough. The transfer makes the folders it needs by sending an
empty tree of them with `rsync --recursive` (never `--archive`, which would
apply the tree's own permissions to the member's root folder), then the file.

Two failures are reported separately on purpose. A password that cannot be
opened (a database restored without its host key) says *type it in again*; a
check that could not run at all (a missing binary) says *tell your admin*.
Telling a member to retype a password that is perfectly fine sends them chasing
the wrong thing.

`rsync` and `sshpass` install with the `rtorrent` component — they are what
carries a download across.

From a shell: `kobox set-sync-destination <member> <host> <port> <account>
<path>` reads the password from **stdin**, never from an argument, and
`kobox check-sync-destination <member>` runs the test.

### What actually carries a download across

A finished download in a folder set to send goes into a queue: one row per
download, `waiting -> sending -> sent` or `failed`. The queue is what the member
sees on their own page, in words rather than states — *waiting its turn*, *on
its way*, *arrived*, *did not arrive* — with the reason attached when it did not,
and a **Try again** button that puts it back in the queue.

- **One hourly pass**, `send-pending-transfers`, takes on only the members whose
  chosen hour has come round since the pass last took them on: an hour the worker
  missed (down, or a clock that skipped it) is caught up by the next pass, once.
  MySB wrote a cron line into every member's own crontab so they could pick their
  hour; the hour is still theirs, and nothing writes into anybody's crontab.
- **"Send it straight away"** does not wait for that: a download finishing in
  such a folder, the member sending what one already holds, a **Try again** on
  one of its transfers, a working connection check putting one back, or a folder
  switched to it (what already waited there for the hour leaves now) chains a
  pass for that member alone, deduplicated so several downloads finishing at once
  do not stack several passes over the same queue. That pass carries only the
  transfers of folders that send straight away: what a "bit later" folder holds
  still waits for the member's hour, whatever started the pass.
- **Members do not wait for each other.** Transfers, and the scripts a member
  runs on a finished download, go beside the worker's queue: one at a time for a
  member, side by side between members. A slow line or a slow script holds its
  owner's next ones and nothing else. Nothing more starts for a member
  suspended or deleted meanwhile.
- **Files per pass** caps how many a single pass takes on, for a member who does
  not want one big evening to monopolise their link. 0 means everything waiting.
  The cap counts what the pass carries, so what waits for the hour never takes
  the place of what leaves at once.
- **The same download is queued once.** rTorrent can fire `finished` more than
  once for one torrent; a unique index on (member, source) is what makes the
  second one a no-op rather than a duplicate transfer.
- **A path outside the member's own home is ignored.** The path arrives from a
  shim the member controls and the root worker is what reads it.

`rsync --archive --partial --append-verify` runs **once** per transfer. The
legacy looped `for ((i = 3; i >= 1; i -= 1))` with its `break` commented out, so
every file crossed the link three times on every pass. A dropped connection
resumes where it stopped rather than starting the file over, and a failure is
recorded with its reason rather than retried blindly — retry is the member's
call, on a button.

The `Sample` folders inside a download stay on the box, whatever their case: a
tool on the member's machine that removes them while the rest is crossing made
rsync fail a download that had arrived.

The remote folder is created before anything is copied into it: copying into a
folder that does not exist scatters files at the root of the member's NAS, which
is worse than not copying. The transfer uses `StrictHostKeyChecking=yes` against
the key pinned when they tested the connection, so an identity change between the
test and the transfer stops the transfer instead of proceeding.

## Measuring the link (speedtest)

The `speedtest` component vendors `librespeed-cli` — open source, pinned and
checksum-verified like ruTorrent and NanoMon. The upstream release is a tarball
(binary + LICENSE), extracted into `/usr/local/lib/kobox-speedtest/`. Pinned
as `speedtest` in `pins.json`; without it the component skips and the admin
screen says what to add.

Re-pinning later = the same two lines with the new tag and its sum; the
component re-vendors when the sum differs from the installed marker.

Admins measure from **Health → Link speed**, or with `kobox run-speedtest`.
Results are kept as a series: a single figure says little, a drift over weeks
says the connection is degrading.

> **It saturates the link on purpose.** For its ten seconds, users' downloads
> slow down — and a measurement taken while the box is busy reads low, because
> it only sees what is left. Nothing schedules it: it runs on an explicit admin
> request, and a second click while one is running is refused rather than
> stacked. Each run also spends a few hundred MB of your provider's transfer
> allowance.

This answers "what can the link do", which is a different question from "what is
it doing" — the per-user counters and NanoMon answer that one.

## Pinning NanoMon (monitoring)

The `nanomon` component is a lightweight host monitor (CPU/RAM/disk/network +
systemd unit health), run non-root and bound to loopback; nginx proxies
`/monitoring` to it behind the portal's **admin** session. Like ruTorrent it
installs only from its pin, `nanomon` in `pins.json` (the
`x86_64-unknown-linux-musl` static binary); without it the component skips.

An `aarch64-unknown-linux-musl` asset is published alongside, for a box that is
not x86_64. The `.sha256` published beside each binary is the authority; the
value above is a copy, and `fetchVerified` refuses anything that does not match.

Admins reach the dashboard at `https://<host>:8189/monitoring`. NanoMon's own
alerting (its `alerts.toml` → webhook) stays standalone for now.

> **Pin v0.3.2 or later.** The two releases before it are broken for a seedbox in
> ways that look like KoBox faults: **v0.3.0 refuses to start** on a host with no
> Docker daemon, which is every seedbox; **v0.3.1** starts and serves its API and
> `/metrics` but **not its dashboard** — it looked for its web assets at a path
> relative to the working directory, so `/monitoring` answered 404 where the UI
> should be. v0.3.2 embeds them in the binary.

## The host key pair

`kobox install` provisions one RSA pair, idempotently. The portal seals with its
public half (a member's NAS password, a password on its way to the worker
through the job queue) and only the root worker opens with the private half:

- `/etc/kobox/debrid-pub.pem`: `0644`, the portal seals with it
- `/etc/kobox/debrid-key.pem`: `0600 root:root`, only the worker opens with it

The file names come from the debrid downloads the pair was first made for; they
stay as they are, because moving them would make the installer mint a new pair.
An existing private key is **never** regenerated (that would orphan everything
sealed with it), and a missing public half is re-derived from it. Back up
`debrid-key.pem` with the database: restoring one without the other leaves the
sealed NAS passwords unreadable, and members have to enter them again.
`KOBOX_DEBRID_PUBLIC_KEY` and `KOBOX_DEBRID_PRIVATE_KEY` override both paths
(the E2E uses them); a box in production has no reason to set them.

## Retired: debrid downloads (AllDebrid + aria2)

KoBox used to turn a filehoster link into a finished file through AllDebrid and
an aria2 daemon. AllDebrid refuses a datacenter address both to unlock a link
and to download it, so the feature could never work from a seedbox and was
removed.

Upgrading a box that ran it cleans up after it:

- the database migration drops the `debrid_downloads` and `debrid_accounts`
  tables (members' sealed AllDebrid keys go with them), forgets the `aria2`
  component and deletes the debrid jobs still waiting in the queue;
- the next `kobox install` stops and disables `kobox-aria2.service`, then
  removes its unit file, `/etc/kobox/aria2.conf` and the staging directory
  `/var/lib/kobox-aria2`, partial downloads included. It prints
  `kobox-aria2: retired, stopped and removed`, and costs nothing on a box that
  never had it.

Left in place on purpose: the `aria2` Debian package (KoBox never removes a
package) and the `kobox-aria2` nologin service account, which owns nothing once
the staging directory is gone. Remove them by hand if you want them gone:
`apt-get purge aria2` and `userdel kobox-aria2`. A `KOBOX_ARIA2_RPC_SECRET` or
`KOBOX_ALLDEBRID_APIKEY` line left in `/etc/kobox/worker.env` is read by nothing
and still withheld from the portal by its name; delete it from the install
environment the box is configured from if you want it gone. A staging directory
moved elsewhere with `KOBOX_DDL_STAGING` is not removed: only the default one is
known.

This release breaks the "migrations stay additive" rule above on purpose: a
`kobox upgrade --rollback` to a release that still had debrid downloads boots
against a database without its tables, so that release's Downloads page and
member deletion fail until it is upgraded again. Roll forward, not back, across
this release; the step-4 backup holds the tables if they are ever needed.

## The portal & application auth

The SSR portal (`kobox-portal.service`) replaces the legacy Wolf CMS theme and
the shared nginx Basic Auth. It runs **non-root** on `127.0.0.1:8190`; nginx
(`:8189`, unchanged URL) reverse-proxies it and delegates `/ru`, `/RPC-<USER>`
and `/shell` to it via `auth_request`. The portal holds no privilege — every
mutation enqueues a typed job the root worker executes.

- **Accounts & roles**: `kobox invite-member <name> --email <address> --admin`
  grants the portal admin role; without `--admin` the user gets the `user` role. The credential
  (a sha512-crypt hash, the same one the system account receives) is written by
  the worker into `portal_credentials` on create-user / change-password, and
  removed on delete-user. There is no separate portal password to manage.
- **Invitations and forgotten passwords**: the admin console, or
  `kobox invite-member`, creates a member without any password and mails them a
  single-use link to choose one (valid 7 days; the console and the command also
  show it once, to pass on another way). "Forgot your
  password?" on the sign-in page mails a reset link (valid 1 hour) and answers
  the same way whether the account exists or not. A new link replaces the open
  one, three at most per member per hour, none for a suspended member; links go
  with the member and close once a password is chosen. Links name the public
  domain on the standard https port. Nobody, admins included, knows a member's
  password; `kobox create-user` with a password on stdin stays for scripts and
  tests.
  `kobox set-user-role <name> admin|user` (or the **Portal role** section of the
  member's admin page) moves an existing account between the two roles. It applies to open sessions on their next request, and it also
  adds the member to (or removes them from) the Nextcloud `admin` group when
  they have a Nextcloud account.
- **Sessions**: server-side rows (`portal_sessions`), keyed by the sha256 of an
  opaque cookie token (`kobox_session`, HttpOnly/Secure/SameSite=Lax), 7-day
  TTL, purged hourly. Suspending or deleting a user kills their live sessions.
- **Lockout & fail2ban**: 5 failed logins → 15-minute in-app lock
  (`login_attempts`); each failure logs one line to the journal of
  `kobox-portal.service`, which the `kobox-portal` fail2ban jail bans on
  (10 in 10 min).
- **Shared database**: the portal reads/writes the same SQLite as the root
  worker. `/var/lib/kobox` is `2770 root:kobox-portal` (setgid) and both units
  run `UMask=0007`, so SQLite's WAL/-shm files stay group-writable. If the portal
  logs `unable to open database file`, check those perms first.
- **Split environments (least privilege)**: the two units do NOT share an env
  file. `/etc/kobox/worker.env` (`0600 root:root`) holds the full install
  snapshot including every secret; `/etc/kobox/portal.env`
  (`0640 root:kobox-portal`) is the same snapshot **minus** the worker-only
  secrets (the iblocklist credentials and the ntfy/Discord webhooks). The
  portal never calls those paths (it reads repositories and enqueues jobs), so
  it must not carry the secrets in its memory or in `/proc/<pid>/environ`, which
  its own uid can read. Both files are
  rendered by `kobox install`; a key is withheld from the portal when its name is
  on the explicit list **or** ends in `_SECRET`/`_TOKEN`/`_APIKEY`/`_PASSWORD`/
  `_WEBHOOK`/`_PIN` — so a secret added later is withheld by default. Adding a
  var the portal genuinely needs: just make sure it does not match that
  convention.
- **Per-user ruTorrent**: each active user gets an nginx `/RPC-<UPPERCASE>` SCGI
  mount (rendered into `/etc/nginx/kobox.d/rutorrent-users.conf`) and a matching
  `conf/users/<user>/config.php`; the render is chained after
  provision/deprovision and reloads nginx.
- **Fair-use override**: `kobox set-fair-use-override <user> --egress-bps <n|clear>
  --auth-per-hour <n|clear> --throttle-bps <n|clear>` (also from the admin
  fair-use screen) — audited, per-field (`clear` resets to the install default).

## Two-step sign-in

After the password, the portal asks for a 6-digit code from an authenticator
app (RFC 6238 TOTP). A session waiting for its code opens nothing: no page, and
nginx's checks for ruTorrent and Nextcloud answer no.

- Members turn it on in **Account** (the key is shown once, a first code
  confirms it) and off with a current code.
- Administrators need it: an admin without it is sent to Account before
  Administration opens.
- A code is accepted once: one at or before the last accepted step is refused.
  Wrong codes count toward the same lockout as wrong passwords, and log the
  same line fail2ban reads.
- A lost phone: as root, `kobox reset-two-step <user>`, then the member sets
  it up again.
- Nextcloud's own sign-in (desktop and mobile apps) is not covered: those apps
  sign in to Nextcloud with the password, not through the portal.

## Who can reach SSH and SFTP

The web (portal, invitations, password links, Nextcloud) answers everyone.
SSH and SFTP answer only the members' declared addresses and the three VPN
subnets, the compromise MySB members already knew. A declared address is
trusted for every port, as on MySB.

- A member declares their addresses in **Account**, under "Where you connect
  from": the one of the current request in one click, or one typed in for a
  place they are not at (private ranges are refused). A home address that
  changes on its own is declared as a dynamic hostname, looked up every five
  minutes. The page shows only the member's own list. Administrators manage
  every member's addresses and hostnames in **Network and security**.
- A member's account opens file transfer and nothing else: SFTP, or rsync over
  SSH held to their own home (a QNAP or Synology backup job). No shell, no port
  forwarding, no rsync daemon mode (`host::module`), and links are not followed.
  What a member's program was refused is in `journalctl -t kobox-ssh`. Root and
  the accounts in the `sudo` group keep their shell.
- While no address is declared at all, SSH stays open to everyone: a fresh box
  must not shut out whoever is installing it.
- Members do not reach each other through the VPN: the firewall routes nothing
  towards a tunnel, and only the full tunnel (`tun-gw`) out to the internet.
  The worker turns the kernel's routing on (`net.ipv4.ip_forward`) each time it
  has applied those rules, never before them.
- Locked out of SSH because your address changed: sign in to the portal (the
  web stays open), add your current address, wait for the worker to apply it,
  then connect. The VPN works too. An established SSH session survives every
  re-apply.
- The firewall rules are IPv4 only, and sshd listens on IPv4 only
  (`AddressFamily inet`), so SSH is not reachable over IPv6 at all.

## A member's NAS through the VPN

The VPN is optional: Nextcloud, the portal, ruTorrent, SFTP and the apps' RPC
all work over the internet. The tunnels carry what must not be
exposed to it, NFS and Samba.

Every member holds a host number for life, handed out when the account is
created: their client is `10.0.0.N`, `10.0.1.N` or `10.0.2.N` depending on the
tunnel, pinned by a `client-config-dir` file per tunnel (the servers run with
`ccd-exclusive`, so a certificate with no address is refused). Their home is
exported read-write to the first two only, `all_squash` to their own uid and
gid: in the third tunnel (tap) a client picks its own address, so an export there
would open every home to every member. The firewall accepts NFS (rpcbind 111,
nfsd 2049, mountd pinned on 32767) from the first two subnets, and Samba (445,
which asks for a password) from all three. A suspended member's file says
`disable`: the servers refuse their certificate until they are resumed. The exports follow every member
created or removed; `kobox render-nfs-exports` renders them on demand, after a
release that changes what they are made of.

A member's declared address is trusted for every port, NFS included, but it is
never an NFS client: NFS v3 is clear text and authorised by source IP alone, so
the exports name the tunnel addresses and nothing else. MySB also exported a
home to its member's trusted addresses, which opened it read-write straight
over the internet; KoBox did the same until 2026-12-22. A NAS that mounted over
its public address moves to the tunnel.

A NAS mounts, for instance, `10.0.1.1:/home/alice/rtorrent/complete/films`
with NFS v3 over TCP and `nolock`.

## One password for every service

A member has one password: the portal, SFTP, Samba and Nextcloud all open with
it. Samba (its own tdb, which needs the clear password to derive an NT hash)
and Nextcloud keep their own copy, so the portal seals a new password with the
host public key (`/etc/kobox/debrid-pub.pem`) and the root worker opens it with
the private half, hands it to `smbpasswd` and `occ` through stdin and the
environment, never argv, and the job queue forgets the sealed value as soon as
the worker has claimed the job. Creating a member is all or nothing: if one
service refuses the password, the account is rolled back everywhere.

## ShellInABox

`shellinabox` is bound to `127.0.0.1:4200` and reachable only through the
portal's admin-gated `/shell/` proxy — never exposed directly.
