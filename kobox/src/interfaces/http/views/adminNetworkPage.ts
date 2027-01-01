import type { DynDnsBinding } from '../../../domain/security/ports.js';
import type {
  FairUseLevel,
  SignInState,
  FairUseAuditEntry,
  UsageSample,
  UserHealthState,
} from '../../../domain/security/ports.js';
import type { UserAddress } from '../../../domain/tracker/ports.js';
import { html, type RawHtml } from '../html.js';
import { formatBytes } from './bytes.js';
import { explained, flash, page, sentence, type Viewer } from './layout.js';
import { formatMoment } from './moment.js';
import type { Translate } from './messages.js';

export function adminAddressesPage(
  addresses: readonly UserAddress[],
  hostnames: readonly DynDnsBinding[],
  viewer: Viewer,
  message?: string,
): string {
  const addressRows = addresses.map(
    (address) => html`<tr>
  <td>${address.username.value}</td>
  <td class="mono">${address.ip.value}</td>
  <td>
    <form class="inline" method="post" action="/admin/addresses/remove">
      <input type="hidden" name="_csrf" value="${viewer.csrfToken}">
      <input type="hidden" name="username" value="${address.username.value}">
      <input type="hidden" name="ipv4" value="${address.ip.value}">
      <button type="submit" class="ghost danger">${viewer.t('Remove')}</button>
    </form>
  </td>
</tr>`,
  );
  const hostnameRows = hostnames.map(
    (binding) => html`<tr>
  <td>${binding.username.value}</td>
  <td class="mono">${binding.host.value}</td>
  <td class="mono">${binding.resolvedIp?.value ?? viewer.t('unresolved')}</td>
  <td>
    <form class="inline" method="post" action="/admin/addresses/remove-hostname">
      <input type="hidden" name="_csrf" value="${viewer.csrfToken}">
      <input type="hidden" name="username" value="${binding.username.value}">
      <input type="hidden" name="hostname" value="${binding.host.value}">
      <button type="submit" class="ghost danger">${viewer.t('Remove')}</button>
    </form>
  </td>
</tr>`,
  );
  return page(
    'Addresses',
    html`<h1>${viewer.t('Member addresses')}</h1>
<p>${sentence(viewer.t, "The portal, ruTorrent, Nextcloud and the VPN are open to all, behind each member's username and password. SSH and SFTP answer only the addresses and hostnames below and the VPN, as soon as one address is declared. Members declare their own addresses and dynamic hostnames in {account}; add one here for them when they ask.", {
  account: html`<a href="/access">${viewer.t('Account')}</a>`,
})}</p>
<p class="muted">${viewer.t("An address listed here is a member's own fixed connection, such as their home, trusted beyond that: the firewall accepts it on every port of the box, ahead of the blocklists; fail2ban never bans it; and their folder is shared to it over NFS without the VPN. List only an address you trust that much.")}</p>
<p class="muted">${sentence(viewer.t, 'Use a {dyndns} when their home address changes, which it usually does. KoBox re-resolves it on a schedule and follows it without anyone touching the firewall; the last resolved address is shown so you can tell a stale entry from a live one.', {
  dyndns: html`<strong>${viewer.t('DynDNS hostname')}</strong>`,
})}</p>
${flash(viewer.t, message)}
<table>
  <thead><tr><th>${viewer.t('User')}</th><th>IPv4</th><th></th></tr></thead>
  <tbody>${addressRows}</tbody>
</table>
<form class="card" method="post" action="/admin/addresses/add">
  <input type="hidden" name="_csrf" value="${viewer.csrfToken}">
  <label for="add-username">${viewer.t('Username')}</label>
  <input id="add-username" name="username" required pattern="[a-z][a-z0-9]{0,31}">
  <label for="add-ipv4">IPv4</label>
  <input id="add-ipv4" name="ipv4" required>
  <button type="submit">${viewer.t('Add address')}</button>
</form>

<h2>${viewer.t('DynDNS hostnames')}</h2>
<table>
  <thead><tr><th>${viewer.t('User')}</th><th>${viewer.t('Hostname')}</th><th>${viewer.t('Last resolved')}</th><th></th></tr></thead>
  <tbody>${hostnameRows}</tbody>
</table>
<form class="card" method="post" action="/admin/addresses/add-hostname">
  <input type="hidden" name="_csrf" value="${viewer.csrfToken}">
  <label for="host-username">${viewer.t('Username')}</label>
  <input id="host-username" name="username" required pattern="[a-z][a-z0-9]{0,31}">
  <label for="host-hostname">${viewer.t('Hostname')}</label>
  <input id="host-hostname" name="hostname" required>
  <button type="submit">${viewer.t('Add hostname')}</button>
</form>`,
    viewer,
    'admin',
  );
}

export interface FairUseRow {
  readonly username: string;
  readonly level: FairUseLevel;
  readonly signIns: SignInState;
  readonly health: UserHealthState;
  readonly sample?: UsageSample;
  readonly events: readonly FairUseAuditEntry[];
}

function healthChip(health: UserHealthState, t: Translate): RawHtml {
  switch (health) {
    case 'healthy':
      return html`<span class="chip ok">${t('active')}</span>`;
    case 'unhealthy':
      return html`<span class="chip bad">${t('service down')}</span>`;
  }
}

function levelChip(level: FairUseLevel, t: Translate): RawHtml {
  if (level === 'throttled') {
    return html`<span class="chip bad">${t('throttled')}</span>`;
  }
  if (level === 'alerted') {
    return html`<span class="chip warn">${t('alerted')}</span>`;
  }
  return html`<span class="chip ok">${t('none')}</span>`;
}

function signInChip(signIns: SignInState, t: Translate): RawHtml {
  switch (signIns) {
    case 'normal':
      return html`<span class="chip ok">${t('normal')}</span>`;
    case 'flooding':
      return html`<span class="chip warn">${t('too frequent')}</span>`;
  }
}

// One limit of an override: a number, or a box to go back to the default.
function overrideLimit(
  field: { readonly id: string; readonly name: string; readonly label: string },
  viewer: Viewer,
): RawHtml {
  return html`<label for="${field.id}">${viewer.t(field.label)}</label>
  <input id="${field.id}" name="${field.name}" type="number" min="1" max="999999">
  <label class="check"><input type="checkbox" name="${field.name}Default"> ${viewer.t('Back to the default')}</label>`;
}

// a member the hourly pass has not sampled yet
function notMeasured(viewer: Viewer): RawHtml {
  return html`<span class="muted">${viewer.t('not measured')}</span>`;
}

export function adminFairUsePage(
  rows: readonly FairUseRow[],
  viewer: Viewer,
  message?: string,
): string {
  const tableRows = rows.map(
    (row) => html`<tr>
  <td>${row.username}</td>
  <td>${levelChip(row.level, viewer.t)}</td>
  <td>${signInChip(row.signIns, viewer.t)}</td>
  <td>${healthChip(row.health, viewer.t)}</td>
  <td class="num">${row.sample === undefined ? notMeasured(viewer) : formatBytes(row.sample.egressBytes, viewer)}</td>
  <td class="num">${row.sample === undefined ? notMeasured(viewer) : formatBytes(row.sample.ingressBytes, viewer)}</td>
  <td>${row.sample === undefined ? notMeasured(viewer) : formatMoment(row.sample.sampledAt, viewer)}</td>
</tr>`,
  );
  const eventBlocks = rows
    .filter((row) => row.events.length > 0)
    .map(
      (row) => html`<h3>${row.username}</h3>
<table>
  <thead><tr><th>${viewer.t('When')}</th><th>${viewer.t('Event')}</th><th>${viewer.t('Detail')}</th></tr></thead>
  <tbody>${row.events
    .slice(-10)
    .reverse()
    .map(
      (event) => html`<tr>
    <td>${formatMoment(event.createdAt, viewer)}</td>
    <td>${event.eventType}</td>
    <td class="mono">${event.detailJson}</td>
  </tr>`,
    )}</tbody>
</table>`,
    );
  return page(
    'Fair use',
    html`<h1>${viewer.t('Fair use')}</h1>
${explained(
  'One member saturating the link makes the box unusable for everyone else.',
  html`<p>${sentence(viewer.t, 'KoBox samples what each one actually moves and answers in steps rather than cutting them off: {none} is the normal state, {alerted} means they have been told, {throttled} means their bandwidth is capped until they come back under. Nothing here deletes anything or suspends an account.', {
  none: html`<strong>${viewer.t('none')}</strong>`,
  alerted: html`<strong>${viewer.t('alerted')}</strong>`,
  throttled: html`<strong>${viewer.t('throttled')}</strong>`,
})}</p>
<p>${viewer.t('SSH sign-ins above their hourly limit are only reported to the admins: they never slow a member down.')}</p>
<p>${sentence(viewer.t, 'Every decision is recorded below, and every one is reversible: a {override} raises the limit for a member who has a reason, without changing it for anyone else.', {
  override: html`<strong>${viewer.t('budget override')}</strong>`,
})}</p>`,
  viewer.t,
)}
${flash(viewer.t, message)}
<table>
  <thead>
    <tr><th>${viewer.t('User')}</th><th>${viewer.t('Level')}</th><th>${viewer.t('SSH sign-ins')}</th><th>${viewer.t('Health')}</th><th>${viewer.t('Egress')}</th><th>${viewer.t('Ingress')}</th><th>${viewer.t('Sampled')}</th></tr>
  </thead>
  <tbody>${tableRows}</tbody>
</table>

<h2>${viewer.t('Budget override')}</h2>
<form class="card" method="post" action="/admin/fair-use/override">
  <input type="hidden" name="_csrf" value="${viewer.csrfToken}">
  <label for="ov-username">${viewer.t('Member')}</label>
  <select id="ov-username" name="username">${rows.map(
    (row) => html`<option value="${row.username}">${row.username}</option>`,
  )}</select>
  <p class="muted">${viewer.t('Leave a field empty to keep its current limit.')}</p>
  ${overrideLimit({ id: 'ov-egress', name: 'egressLimitMbit', label: 'Sustained egress (Mbit/s)' }, viewer)}
  ${overrideLimit({ id: 'ov-auth', name: 'authRatePerHour', label: 'SSH sign-ins per hour' }, viewer)}
  ${overrideLimit({ id: 'ov-throttle', name: 'throttleToMbit', label: 'Speed once throttled (Mbit/s)' }, viewer)}
  <button type="submit">${viewer.t('Apply override')}</button>
</form>

<h2>${viewer.t('Recent events')}</h2>
${eventBlocks.length > 0 ? eventBlocks : html`<p class="muted">${viewer.t('No event recorded yet.')}</p>`}`,
    viewer,
    'admin',
  );
}
