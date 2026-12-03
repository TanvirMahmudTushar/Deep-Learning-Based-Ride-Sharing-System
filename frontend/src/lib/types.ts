export type Role = "user" | "rider" | "admin" | "support";
export type VehicleType = "bike" | "cng" | "car";
export type TripStatus = "requested" | "accepted" | "ongoing" | "completed" | "cancelled";

export interface LatLng {
  lat: number;
  lng: number;
}

export interface Profile {
  id: string;
  full_name: string;
  email: string;
  phone: string;
  role: Role;
  /** Support agents only. */
  approval_status?: "pending" | "approved" | "revoked" | null;
  phone_verified?: boolean;
  avatar_url?: string | null;
}

export interface AuthResponse {
  token: string;
  profile: Profile;
}

export interface Zone {
  id: number;
  name: string;
  lat: number;
  lng: number;
}

export interface Vehicle {
  id: string;
  vehicle_type: VehicleType;
  plate_no: string;
  model: string;
  color?: string | null;
  registration_no?: string | null;
  verified: boolean;
}

export interface RiderPublic {
  id: string;
  full_name: string;
  phone: string;
  rating: number | null;
  rating_count: number;
  vehicle: Vehicle | null;
  lat: number | null;
  lng: number | null;
}

export interface FareBreakdown {
  base: number;
  distance: number;
  time: number;
  distance_km: number;
  eta_min: number;
  per_km: number;
  per_min: number;
  min_fare: number;
  min_fare_applied: boolean;
  subtotal: number;
  multiplier: number;
  demand_surcharge: number;
  total: number;
}

export interface Quote {
  vehicle_type: VehicleType;
  distance_km: number;
  eta_min: number;
  base_fare: number;
  multiplier: number;
  fare: number;
  demand_level: "low" | "normal" | "high" | "very high";
  expected_requests: number;
  available_riders: number;
  nearest_pickup_eta_min: number | null;
  zone_name: string;
  reason: string;
  breakdown: FareBreakdown;
}

/** A free rider near the passenger: position and vehicle type only, no personal details. */
export interface NearbyRider {
  vehicle_type: VehicleType;
  lat: number;
  lng: number;
  distance_km: number;
}

export interface Estimate {
  pickup_address: string;
  drop_address: string;
  distance_km: number;
  route: [number, number][];
  route_source: "osrm" | "straight";
  quotes: Quote[];
  /** Late-cancellation fees owed (positive) or credits (negative) the next ride will include. */
  outstanding_fee?: number;
}

export interface TripPayment {
  method: "cash";
  amount: number;
  status: "pending" | "collected" | "disputed";
  /** Only present for the rider. */
  commission: number | null;
  rider_earning: number | null;
  toll_fee?: number;
  collected_at: string | null;
}

export interface RouteWarning {
  code: string;
  corridor: string;
  message: string;
  bn_message: string;
}

export interface Trip {
  id: string;
  status: TripStatus;
  vehicle_type: VehicleType;
  pickup: LatLng;
  drop: LatLng;
  pickup_address: string;
  pickup_landmark?: string | null;
  drop_address: string;
  distance_km: number;
  fare_estimate: number;
  fare_final: number | null;
  price_multiplier: number;
  price_reason: string;
  fare_breakdown: FareBreakdown | null;
  predicted_eta_min: number;
  pickup_eta_min: number | null;
  actual_duration_min: number | null;
  cancelled_by: "user" | "rider" | "system" | null;
  cancel_reason: string | null;
  auto_drive: boolean;
  route: [number, number][];
  approach: [number, number][];
  rider: RiderPublic | null;
  passenger_name: string;
  /** Only for the assigned rider while the trip is in progress. */
  passenger_phone: string | null;
  passenger_photo?: string | null;
  passenger_rating?: number | null;
  passenger_rating_count?: number;
  payment: TripPayment | null;
  rating: number | null;
  rating_comment: string | null;
  passenger_rated_stars?: number | null;
  has_alert: boolean;
  sos_active: boolean;
  rider_sos_active?: boolean;
  traffic_stop_active?: boolean;
  requested_at: string;
  accepted_at: string | null;
  arrived_at: string | null;
  started_at: string | null;
  completed_at: string | null;
  /** Earlier late-cancellation fees (positive) or credits (negative) on this ride. */
  fee_adjustment?: number | null;
  toll_fee?: number;
  toll_note?: string | null;
  /** This trip's own late-cancellation fee, if the passenger cancelled late. */
  cancel_fee?: number | null;
  cancel_fee_status?: "owed" | "paid" | "waived" | "credited" | "credit_used" | null;
  /** For an accepted trip: when free cancellation ends, and the fee after that. */
  free_cancel_until?: string | null;
  late_cancel_fee?: number | null;
  /** The rider is well past their pickup time, so cancelling is free. */
  rider_late?: boolean;
  /** Minutes to the next stop from the rider's latest position. */
  live_eta_min?: number | null;
  navigation_mode?: "two_wheeler" | "driving";
  route_warnings?: RouteWarning[];
  queued_after_trip_id?: string | null;
}

export interface RiderMe {
  id: string;
  full_name: string;
  email: string;
  phone: string;
  license_no: string;
  status: "pending" | "verified" | "suspended";
  is_online: boolean;
  lat: number | null;
  lng: number | null;
  vehicle: Vehicle | null;
  rating: number | null;
  rating_count: number;
  trips_completed: number;
  trips_today: number;
  earnings_today: number;
  cancel_rate: number;
  is_simulated: boolean;
  documents_ready: boolean;
  missing_documents: string[];
  commission_due: number;
  avatar_url?: string | null;
  live_eta_min?: number | null;
  accepts_chained_offers?: boolean;
  queued_trip?: Trip | null;
}

export interface Offer {
  trip: Trip;
  expires_at: string;
  remaining_seconds: number;
  pickup_distance_km: number;
  pickup_landmark?: string | null;
  estimated_earning?: number | null;
  commission_pct?: number | null;
  is_chained?: boolean;
}

export interface AdminSupportAgent {
  id: string;
  full_name: string;
  email: string;
  phone: string;
  status: "pending" | "approved" | "revoked";
  joined_at: string;
}

export interface AdminStats {
  pending_support: number;
  trips_today: number;
  completed_today: number;
  active_trips: number;
  revenue_today: number;
  cancel_rate_7d: number;
  rider_cancel_rate_7d: number;
  passenger_cancel_rate_7d: number;
  avg_pickup_wait_min_7d: number | null;
  eta_mae_min_7d: number | null;
  eta_rmse_min_7d: number | null;
  daily_trips: {
    date: string;
    trips: number;
    completed: number;
    cancelled: number;
    completion_rate: number;
  }[];
  online_riders: number;
  busy_riders: number;
  online_by_type: Record<VehicleType, number>;
  pending_riders: number;
  open_alerts: number;
  weather: { temperature_c: number; precipitation_mm: number; raining: boolean } | null;
}

export interface ModelEvaluation {
  generated_at: string;
  window_days: number;
  eta: {
    baseline_name: string;
    recorded_model_name: string;
    recorded_model_kind: string;
    baseline: { mae_min: number | null; rmse_min: number | null; samples: number };
    recorded: { mae_min: number | null; rmse_min: number | null; samples: number };
  };
  baseline_only_models: { component: string; name: string; kind: string }[];
}

export interface SimulatorStatus {
  running: boolean;
  speedup: number;
  anomaly_rate: number;
  active_simulated_trips: number;
}

export interface AdminRider {
  id: string;
  full_name: string;
  email: string;
  phone: string;
  license_no: string;
  status: "pending" | "verified" | "suspended";
  is_online: boolean;
  is_simulated: boolean;
  busy: boolean;
  lat: number | null;
  lng: number | null;
  rating: number | null;
  rating_count: number;
  vehicle: Vehicle | null;
  joined_at: string | null;
  documents_ready: boolean;
  vehicle_change_pending: boolean;
  /** How many passengers have blocked this rider. */
  blocked_by?: number;
}

export interface RiderBlock {
  date: string;
  passenger_first_name: string;
  reason: string | null;
}

export interface AdminAccountStats {
  trips_total: number;
  trips_completed: number;
  trips_cancelled: number;
  account_cancellations: number;
  cancellation_rate: number;
}

export interface AdminAccount {
  id: string;
  role: "user" | "rider";
  full_name: string;
  email: string;
  phone: string;
  status: "active" | "pending" | "verified" | "suspended";
  account_status: "active" | "suspended";
  rider_verification_status: "pending" | "verified" | null;
  rider_id: string | null;
  license_no: string | null;
  is_simulated: boolean;
  is_online: boolean;
  busy: boolean;
  lat: number | null;
  lng: number | null;
  rating: number | null;
  rating_count: number;
  vehicle: Vehicle | null;
  documents_ready: boolean;
  vehicle_change_pending: boolean;
  blocked_by: number;
  joined_at: string | null;
  stats: AdminAccountStats;
}

export interface AdminAccountPage {
  items: AdminAccount[];
  total: number;
}

export interface AdminAccountTrip {
  id: string;
  status: TripStatus;
  vehicle_type: VehicleType;
  pickup_address: string;
  drop_address: string;
  distance_km: number;
  fare_estimate: number;
  fare_final: number | null;
  requested_at: string;
  completed_at: string | null;
  cancelled_by: "user" | "rider" | "system" | null;
  cancel_reason: string | null;
}

export interface AdminAccountTripPage {
  items: AdminAccountTrip[];
  total: number;
  has_more: boolean;
}

export interface LiveData {
  trips: LiveTrip[];
  riders: { id: string; lat: number; lng: number; vehicle_type: VehicleType | null; busy: boolean }[];
}

export interface LiveTrip extends Trip {
  gps_trace: [number, number][];
}

export interface SafetyAlert {
  id: string;
  trip_id: string;
  alert_type: "route_deviation" | "long_stop" | "sos" | "report";
  anomaly_score: number;
  severity: "moderate" | "high" | null;
  details: {
    vehicle_type?: VehicleType;
    progress_pct?: number;
    lat?: number;
    lng?: number;
    deviation_km?: number;
    stop_minutes?: number;
    note?: string;
    category?: string;
    trip_status?: TripStatus;
  };
  summary: string | null;
  resolution_note: string | null;
  status: "open" | "reviewed" | "closed";
  created_at: string;
  /** When the trip was booked (for the {trip_date} placeholder in saved replies). */
  trip_requested_at?: string;
  trip_status: TripStatus;
  vehicle_type: VehicleType;
  pickup_address: string;
  drop_address: string;
  route: [number, number][];
  rider_name: string | null;
  rider_phone: string | null;
  passenger_name: string;
  assigned_to: { id: string; name: string } | null;
  last_changed_by: string | null;
  notes: AlertNote[];
  escalation: AlertEscalation | null;
}

export interface AlertEscalation {
  reason: string;
  escalated_by: { id: string; name: string };
  escalated_at: string;
  outcome: string | null;
  resolved_by: { id: string; name: string } | null;
  resolved_at: string | null;
  active: boolean;
}

export interface AlertNote {
  id: string;
  body: string;
  /** A reply the passenger can read; otherwise an internal note. */
  for_passenger: boolean;
  author_name: string;
  author_role: Role;
  created_at: string;
}

export interface AlertSummary {
  open_total: number;
  by_type: Record<SafetyAlert["alert_type"], number>;
  unassigned: number;
  oldest_open_at: string | null;
  oldest_open_minutes: number | null;
}

export interface StaffTripDetail {
  trip: Trip;
  alerts: SafetyAlert[];
}

export interface StaffTripMessage {
  id: string;
  sender_role: "user" | "rider";
  body: string;
  created_at: string;
}

export interface TripPage {
  trips: Trip[];
  has_more: boolean;
}

/** A passenger's own report on a trip, as they see it. */
export interface PassengerReport {
  id: string;
  category: string | null;
  note: string;
  status: "received" | "in_review" | "closed";
  created_at: string;
  replies: { id: string; body: string; created_at: string }[];
}

export interface ZoneForecast {
  zone_id: number;
  zone: string;
  lat: number;
  lng: number;
  bike: number;
  cng: number;
  car: number;
  total: number;
  free_riders: number;
  free_riders_by_type: Record<VehicleType, number>;
}

export interface ForecastMetrics {
  mae: number | null;
  rmse: number | null;
  evaluated_hours: number;
}

export interface DemandModelMetrics {
  all: ForecastMetrics;
  by_vehicle: Record<VehicleType, ForecastMetrics>;
}

export interface DemandModelComparisonEntry {
  name: string | null;
  kind: "baseline" | "deep-learning";
  status: "active" | "comparison" | "pending";
  predictions_by_vehicle: Record<VehicleType, number> | null;
  metrics: DemandModelMetrics | null;
}

export interface Forecasts {
  model: string;
  generated_at: string | null;
  raining: boolean;
  horizon_minutes: 15 | 30 | 60;
  zones: ZoneForecast[];
  hourly: {
    hour: number;
    forecast: number;
    forecast_by_vehicle: Record<VehicleType, number>;
    actual: number | null;
    actual_by_vehicle: Record<VehicleType, number> | null;
  }[];
  model_comparison: {
    baseline: DemandModelComparisonEntry;
    deep_learning: DemandModelComparisonEntry;
  };
}

export interface PricingRule {
  id: number;
  vehicle_type: VehicleType;
  base_fare: number;
  per_km: number;
  per_min: number;
  min_fare: number;
  max_multiplier: number;
  commission_pct: number;
  cancel_fee: number;
}

export type PricingRuleValues = Omit<PricingRule, "id" | "vehicle_type">;

export interface PricingRuleChange {
  id: number;
  vehicle_type: VehicleType;
  previous_values: PricingRuleValues;
  current_values: PricingRuleValues;
  changed_by: string;
  changed_by_email: string;
  changed_at: string;
}

export interface HistoryPage<T> {
  items: T[];
  has_more: boolean;
}

export interface MultiplierHistoryEntry {
  trip_id: string;
  vehicle_type: VehicleType;
  multiplier: number;
  price_reason: string;
  fare_estimate: number;
  fare_final: number | null;
  status: TripStatus;
  requested_at: string;
}

export interface ModelInfo {
  component: string;
  name: string;
  kind: string;
  description: string;
}

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface BookingSuggestion {
  pickup_zone: string;
  drop_zone: string;
  vehicle_type: VehicleType;
  pickup: LatLng;
  drop: LatLng;
}

export interface ChatResponse {
  reply: string;
  booking: BookingSuggestion | null;
  source: "groq" | "fallback";
}

export interface SavedPlace {
  id: string;
  label: string;
  lat: number;
  lng: number;
  address: string;
}

export interface PassengerSummary {
  trips_total: number;
  trips_completed: number;
  trips_cancelled: number;
  cancelled_by_you: number;
  spent_total: number;
  spent_this_month: number;
  rides_this_month: number;
  avg_fare: number | null;
  distance_km_total: number;
  minutes_total: number;
  avg_rating_given: number | null;
  favorite_vehicle: VehicleType | null;
  by_vehicle: Record<VehicleType, number>;
  weekly: { week_start: string; spent: number; rides: number }[];
  top_destinations: { address: string; trips: number; lat: number; lng: number; vehicle_type: VehicleType }[];
  member_since: string | null;
  outstanding_fee?: number;
}

export interface ServerHealth {
  status: string;
  demo_mode: boolean;
  simulator: boolean;
  groq: boolean;
  osrm: boolean;
  geocoding: boolean;
  max_upload_mb: number;
}

export interface GeoResult {
  label: string;
  address: string;
  lat: number;
  lng: number;
}

export type DocumentType =
  | "license"
  | "insurance"
  | "registration"
  | "photo"
  | "vehicle_photo"
  | "nid"
  | "tax_token"
  | "fitness_certificate"
  | "enlistment_certificate";

export type DocumentExpiryStatus = "expired" | "expiring_soon" | "valid";

export interface RiderDocument {
  id: string;
  doc_type: DocumentType;
  label: string;
  original_name: string;
  content_type: string;
  size_bytes: number;
  status: "pending" | "approved" | "rejected";
  review_note: string | null;
  uploaded_at: string | null;
  reviewed_at: string | null;
  expires_at?: string | null;
  expiry_status?: DocumentExpiryStatus | null;
  days_until_expiry?: number | null;
}

export interface DocumentOverviewSlot {
  doc_type: DocumentType;
  label: string;
  supports_expiry?: boolean;
  applicable?: boolean;
  applicable_note?: string | null;
  document: RiderDocument | null;
}

export interface DocumentsOverview {
  required: DocumentOverviewSlot[];
  compliance?: DocumentOverviewSlot[];
  ready: boolean;
  missing: string[];
  expired_count?: number;
  expiring_soon_count?: number;
}

export interface RiderBalance {
  gross_collected: number;
  commission_total: number;
  rider_earnings: number;
  settled: number;
  commission_due: number;
  collected_trips: number;
  pending_confirmations: number;
}

export interface PaymentRow {
  id: string;
  trip_id: string;
  amount: number;
  commission: number;
  commission_pct: number;
  rider_earning: number;
  toll_fee?: number;
  toll_note?: string | null;
  status: "pending" | "collected" | "disputed" | "waived";
  method: string;
  created_at: string | null;
  collected_at: string | null;
  pickup_address: string;
  drop_address: string;
  vehicle_type: VehicleType;
  distance_km: number;
}

export type PaymentResolutionAction = "mark_settled" | "waive_balance" | "resolve_dispute" | "apply_adjustment";

export interface OpenPaymentRow extends PaymentRow {
  rider_id: string;
  rider_name: string;
  rider_phone: string;
  rider_is_simulated: boolean;
  passenger_id: string;
  passenger_name: string;
  passenger_phone: string;
  trip_status: string;
  fare_estimate: number;
  fare_final: number | null;
  dispute_reason: string | null;
  dispute_note: string | null;
  dispute_created_at: string | null;
  original_amount: number | null;
  resolution_action: PaymentResolutionAction | null;
  resolution_note: string | null;
  resolved_at: string | null;
}

export interface EarningsPeriod {
  gross: number;
  earnings: number;
  trips: number;
}

export interface DailyEarning {
  date: string;
  label: string;
  short_label: string;
  gross: number;
  earnings: number;
  trips: number;
}

export interface RiderEarnings {
  balance: RiderBalance;
  today: EarningsPeriod;
  week: EarningsPeriod;
  month: EarningsPeriod;
  daily?: DailyEarning[];
  payments: PaymentRow[];
  settlements: { id: string; amount: number; note: string; created_at: string | null }[];
}

export interface RiderDemandZone {
  zone_id: number;
  zone: string;
  lat: number;
  lng: number;
  expected_requests: number;
  free_riders: number;
  demand_level: "low" | "normal" | "high" | "very high";
  estimated_multiplier: number;
  distance_km: number | null;
}

export interface RiderDemandHints {
  vehicle_type: VehicleType;
  generated_at: string | null;
  raining: boolean;
  zones: RiderDemandZone[];
}

export interface PaymentsOverview {
  today: { gross: number; commission: number; trips: number };
  week: { gross: number; commission: number; trips: number };
  month: { gross: number; commission: number; trips: number };
  commission_outstanding: number;
  balances: (RiderBalance & { rider_id: string; full_name: string; phone: string; is_simulated: boolean; vehicle_type: VehicleType | null })[];
  open_payments: OpenPaymentRow[];
  settlements: { id: string; rider_name: string; amount: number; note: string; created_at: string | null }[];
}

export type CancelReason = "changed_plans" | "wait_too_long" | "rider_not_moving" | "wrong_pickup" | "found_other_ride" | "price_too_high" | "other";

export type RiderCancelReason =
  | "passenger_no_show"
  | "unreachable_pickup"
  | "vehicle_issue"
  | "safety_concern"
  | "too_many_passengers"
  | "other";

export interface TripMessage {
  id: string;
  sender_role: "user" | "rider";
  body: string;
  created_at: string;
  mine: boolean;
}

export interface PassengerReview {
  trip_id: string;
  stars: number;
  comment: string | null;
  rated_at: string;
  requested_at: string;
  pickup_address: string;
  drop_address: string;
  vehicle_type: VehicleType;
  rider_name: string | null;
}

export interface AdminCancelFee {
  trip_id: string;
  passenger_name: string;
  rider_name: string | null;
  vehicle_type: VehicleType;
  pickup_address: string;
  cancelled_at: string | null;
  cancel_reason: string | null;
  fee: number;
  status: NonNullable<Trip["cancel_fee_status"]>;
}

export interface VehicleChange {
  id: string;
  vehicle_type: VehicleType;
  plate_no: string;
  model: string;
  color: string | null;
  registration_no: string | null;
  status: "pending" | "approved" | "rejected";
  review_note: string | null;
  created_at: string | null;
  reviewed_at: string | null;
  documents: { doc_type: DocumentType; label: string; document: RiderDocument | null }[];
  documents_complete: boolean;
}

export type RiderPreferenceKind = "favourite" | "blocked";

export interface PassengerRiderEntry {
  rider_id: string;
  name: string;
  vehicle_type: VehicleType | null;
  vehicle_model: string | null;
  rating: number | null;
  trips_together: number;
  last_trip_at: string | null;
  kind: RiderPreferenceKind;
  reason: string | null;
  since: string;
}

export interface PassengerRiders {
  favourites: PassengerRiderEntry[];
  blocked: PassengerRiderEntry[];
}

export type ReportCategory = "safety" | "driving" | "rider_behaviour" | "fare" | "lost_item" | "other";

/** A support desk reply template: the agent's own, or shared with the whole team. */
export interface SavedReply {
  id: string;
  title: string;
  body: string;
  category: ReportCategory | null;
  shared: boolean;
  owner_name: string | null;
  mine: boolean;
  can_edit: boolean;
  updated_at: string;
}
