# Automatic updates: design

Decided 2026-12-22 with the operator. Until now `OPS.md` said an upgrade is
"never scheduled": a person pressed the button, and pinned components moved
only when someone edited `worker.env` by hand. Two things changed that. The
box went a month with 83 security updates waiting, and a hand-run Nextcloud
upgrade (35.0.2 to 35.0.4) showed that re-vendoring a component is not safe as
written. This design replaces the rule rather than bending it.

## What runs, and when

| When | What |
|---|---|
| every night, 04:30 | `unattended-upgrades` installs every Debian stable update (stable, stable-security, stable-updates), kernels included, keeping config files, removing nothing, never rebooting |
| every night, 05:00 | `report-unattended-upgrades` reads the night's log and notifies the admins when something was installed or failed; silence when there was nothing |
| every night, 05:40 | `check-package-updates`, unchanged, now shows the state after the night's run |
| Monday, 18:00 | `announce-maintenance` mails every member when a reboot is pending: tomorrow around 05:00, two to three minutes |
| Tuesday, 05:00 | `weekly-maintenance`: upgrade KoBox to `main` when its CI is green, then reboot when one is pending **and** was announced |
| at boot | `post-boot-check` verifies the box came back and notifies the admins either way |
| Sunday (GitHub Actions) | a workflow looks for new releases of the pinned components and opens one pull request per component |

`KOBOX_AUTO_UPDATES=off` in `worker.env` turns the nightly install and the
Tuesday window off; the components then report themselves as skipped.

## Re-vendoring a component into a fresh tree

`kobox install` extracted a new release **over** the old one. Files upstream
had removed stayed behind: Nextcloud found a migration that 35.0.4 no longer
ships and stopped ("Migration step ... is unknown"), and its integrity check
listed 275 extra files. It also never ran `occ upgrade`, so the install failed
on "Nextcloud or one of the apps require upgrade".

A component now never extracts over itself:

1. the verified archive is extracted into `<dir>.next`, empty beforehand;
2. a short, explicit list of paths is copied from the running tree: what KoBox
   or the application writes inside it and cannot render again in the same
   pass (Nextcloud's `config/config.php` and the `user_saml` app; ruTorrent's
   per-member `conf/users`);
3. `<dir>` becomes `<dir>.previous` (replacing an older one) and `<dir>.next`
   becomes `<dir>`, two renames.

The keep list is explicit on purpose. "Keep whatever the archive does not
ship" would keep exactly the stale files this fixes, because nothing tells a
file removed upstream from a file written locally.

For an installed Nextcloud the swap sits inside a maintenance window:
database copied aside, maintenance on, swap, `occ upgrade`, maintenance off.
If `occ upgrade` fails, `<dir>.previous` is put back and maintenance is turned
off before the error is raised, so a failed upgrade leaves the old release
serving.

## The Tuesday window

`weekly-maintenance` runs its steps in order and stops at the first failure,
notifying the admins; nothing is retried before the next Tuesday.

1. If `main` moved past the running release and every check run of that commit
   succeeded (the repository is public: the GitHub API answers without a
   token), `kobox upgrade` stages it, backs the database up, migrates and
   switches, flipping back on its own if the worker does not return; then
   `kobox install` converges, which re-vendors any component whose pin moved.
   Under 30 GB free, the upgrade is skipped and the admins told why.
2. If `/var/run/reboot-required` exists and Monday's mail announced it, the box
   reboots. A reboot that became necessary after the mail waits a week: the
   members are never surprised.
3. At boot, `post-boot-check` looks at failed units, the firewall, the NFS
   exports, one rTorrent per active member and the portal, and sends either
   "back and healthy" or the list of what is not.

## Pinned versions live in the repository

The component pins move from `worker.env` to `kobox/pins.json`, shipped with
each release: a version of Nextcloud becomes a version of KoBox, tested by the
CI and deployed by the Tuesday window. `KOBOX_<COMPONENT>_URL` and `_SHA256`
are no longer read; `kobox install` names any that are still set and ignores
them, so two sources never disagree in silence. Secrets (the Nextcloud admin
password) stay in `worker.env`.

The Sunday workflow downloads each new release, checks its sum against the
published one when upstream publishes it, and opens one pull request per
component, easy to read and to revert alone. Nextcloud moves on its own only
within its major version; a new major opens an issue instead, because it needs
a look at PHP and at `user_saml`'s supported range.

## Delivery

Four pull requests, in this order: the fresh-tree re-vendoring (it threatens
the next component upgrade), unattended-upgrades and its report, the Tuesday
window, then `pins.json` and the workflow.
