import type {
  DeliveryZoneConfigStatus,
  DeliveryZoneSource,
  GeoFence,
} from "@/lib/firestoreSchema";

export type LocationSource = "gps" | "pincode" | "saved_address";

export interface SelectedLocation {
  source: LocationSource;
  label: string;
  pincode: string | null;
  city: string | null;
  area: string | null;
  lat: number | null;
  lng: number | null;
  savedAddressId: string | null;
  updatedAtMs: number;
}

export interface DeliveryZoneRecord {
  zoneId: string;
  merchantId: string;
  name: string;
  city: string;
  isActive: boolean;
  priority: number;
  geoFence: GeoFence | null;
  serviceablePincodes: string[];
  configurationStatus: DeliveryZoneConfigStatus;
  source: DeliveryZoneSource;
  migrationNotes?: string[];
  createdAt?: string | null;
  createdBy?: string | null;
  updatedAt?: string | null;
  updatedBy?: string | null;
}

export interface ResolvedBranchDTO {
  merchantId: string;
  branchName: string;
  slug: string;
  city: string;
  isOnline: boolean;
  zoneId: string;
  zoneName: string;
  matchType: "geofence" | "pincode";
  distanceKm: number | null;
}

export type LocationResolutionStatus =
  | "unset"
  | "resolving"
  | "serviceable"
  | "branch_offline"
  | "unserviceable"
  | "error";

export interface BranchResolutionResponse {
  status: "serviceable" | "branch_offline" | "unserviceable";
  serviceable: boolean;
  branch: ResolvedBranchDTO | null;
  reason: string | null;
  resolvedAtMs: number;
}

export interface ZoneBranchSummaryDTO {
  merchantId: string;
  name: string;
  city: string;
  slug: string;
  onboardingStatus: string;
  isOnline: boolean;
  isFrozen: boolean;
  totalZones: number;
  activeZones: number;
  needsConfigurationZones: number;
  requiresConfiguration: boolean;
  hasLegacyGeoFence: boolean;
  hasDesignatedLegacyPincodes: boolean;
}

export type LegacyMigrationOutcomeCode =
  | "SKIPPED_EXISTING"
  | "MIGRATED_ACTIVE"
  | "MIGRATED_INACTIVE_NON_LIVE"
  | "MIGRATED_NEEDS_CONFIGURATION"
  | "MIGRATED_MALFORMED_NEEDS_CONFIGURATION";

export interface LegacyMigrationMerchantOutcome {
  merchantId: string;
  branchName: string;
  onboardingStatus: string;
  zoneId: string;
  outcome: LegacyMigrationOutcomeCode;
  isActive: boolean;
  configurationStatus: DeliveryZoneConfigStatus;
  validGeoFence: boolean;
  validPincodeCount: number;
  notes: string[];
}
