import type { MaintenanceEvent } from '../../domain/maintenance/events.js';

// unattended-upgrades' own log, as text
export interface UnattendedUpgradesLogPort {
  read(): Promise<string>;
}

// Debian's mark that an installed package waits for a restart
export interface RebootRequiredPort {
  required(): Promise<boolean>;
}

// what the report last sent, so a run is reported once
export interface NightlyReportsPort {
  last(): Promise<string | undefined>;
  record(key: string): Promise<void>;
}

export interface MaintenanceNotificationPort {
  notify(event: MaintenanceEvent): Promise<void>;
}
