"use client";

import Link from "next/link";
import { useState } from "react";
import { useSWRConfig } from "swr";
import { Plus } from "lucide-react";
import { PortalShell } from "@/components/app-shell";
import { AccountTab } from "@/components/passenger/dashboard/account-tab";
import { OverviewTab } from "@/components/passenger/dashboard/overview";
import { PlacesTab } from "@/components/passenger/dashboard/places-tab";
import { ReviewsTab } from "@/components/passenger/dashboard/reviews-tab";
import { RidersTab } from "@/components/passenger/dashboard/riders-tab";
import { TripsTab } from "@/components/passenger/dashboard/trips-tab";
import { PASSENGER_NAV } from "@/components/passenger/nav";
import { TripDetailDialog } from "@/components/passenger/trip-detail-dialog";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { Profile } from "@/lib/types";

type DashboardTab = "overview" | "trips" | "reviews" | "riders" | "places" | "account";

/** SWR keys whose data can change when a trip is rated, reported or cancelled. */
const isTripKey = (key: unknown) => typeof key === "string" && (key.startsWith("/api/trips") || key.startsWith("/api/passenger"));

/** Passenger home: overview, trips, reviews, riders, saved places and account in one tabbed view. */
function PassengerDashboard({ profile }: { profile: Profile }) {
  const [tab, setTab] = useState<DashboardTab>("overview");
  const [openTripId, setOpenTripId] = useState<string | null>(null);
  const { mutate } = useSWRConfig();
  const firstName = profile.full_name.trim().split(/\s+/)[0] || "there";

  // A rating or report changes summary and list data; refresh every trip-related key.
  const refreshTrips = () => void mutate(isTripKey);
  const closeTrip = (open: boolean) => {
    if (!open) setOpenTripId(null);
  };

  return (
    <main aria-labelledby="dashboard-title" className="min-h-0 flex-1 overflow-y-auto">
      <Tabs value={tab} onValueChange={(value) => setTab(value as DashboardTab)} className="mx-auto w-full max-w-7xl gap-4 p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 id="dashboard-title" className="text-xl font-semibold tracking-tight">Hi, {firstName}</h1>
            <p className="text-sm text-muted-foreground">Your rides, spending, riders and saved places</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <TabsList aria-label="Dashboard sections" className="max-w-full overflow-x-auto">
              <TabsTrigger value="overview">Overview</TabsTrigger>
              <TabsTrigger value="trips">Trips</TabsTrigger>
              <TabsTrigger value="reviews">Reviews</TabsTrigger>
              <TabsTrigger value="riders">Riders</TabsTrigger>
              <TabsTrigger value="places">Saved places</TabsTrigger>
              <TabsTrigger value="account">Account</TabsTrigger>
            </TabsList>
            <Button asChild>
              <Link href="/user">
                <Plus /> Book a ride
              </Link>
            </Button>
          </div>
        </div>
        {/* Inactive tabs unmount, so each one only fetches its data while open. */}
        <TabsContent value="overview">
          <OverviewTab onOpenTrip={setOpenTripId} onViewAll={() => setTab("trips")} />
        </TabsContent>
        <TabsContent value="trips">
          <TripsTab onOpenTrip={setOpenTripId} />
        </TabsContent>
        <TabsContent value="reviews">
          <ReviewsTab onOpenTrip={setOpenTripId} />
        </TabsContent>
        <TabsContent value="riders">
          <RidersTab />
        </TabsContent>
        <TabsContent value="places">
          <PlacesTab />
        </TabsContent>
        <TabsContent value="account">
          <AccountTab profile={profile} />
        </TabsContent>
      </Tabs>
      {/* One shared dialog: any tab opens it through onOpenTrip. */}
      <TripDetailDialog tripId={openTripId} onOpenChange={closeTrip} onChanged={refreshTrips} />
    </main>
  );
}

/** /user/dashboard: passenger-only, rendered inside the portal shell once the profile has loaded. */
export default function PassengerDashboardPage() {
  return (
    <PortalShell role="user" nav={PASSENGER_NAV}>
      {(profile) => <PassengerDashboard profile={profile} />}
    </PortalShell>
  );
}
