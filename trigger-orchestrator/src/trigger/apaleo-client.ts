import fetch from "node-fetch";

// We'll keep the token in memory during task execution to avoid spamming the identity endpoint
let cachedToken: string | null = null;
let tokenExpiresAt: number = 0;

const PROPERTY_ID = "BER"; // Matches Make.com scenario

/**
 * Ensures we have a valid Apaleo OAuth Access Token.
 */
async function getApaleoToken(): Promise<string> {
  if (cachedToken && Date.now() < tokenExpiresAt) {
    return cachedToken;
  }

  const clientId = process.env.APALEO_CLIENT_ID;
  const clientSecret = process.env.APALEO_CLIENT_SECRET;

  if (!clientId || !clientSecret) {
    throw new Error("Missing APALEO_CLIENT_ID or APALEO_CLIENT_SECRET in environment variables.");
  }

  const tokenUrl = "https://identity.apaleo.com/connect/token";
  const authHeader = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`;

  const response = await fetch(tokenUrl, {
    method: "POST",
    headers: {
      "Authorization": authHeader,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "grant_type=client_credentials"
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`Failed to fetch Apaleo token: ${response.status} - ${errText}`);
  }

  const data: any = await response.json();
  cachedToken = data.access_token;
  // Expire 60 seconds early to be safe
  tokenExpiresAt = Date.now() + (data.expires_in - 60) * 1000;

  return cachedToken!;
}

/**
 * Helper to make authorized Apaleo API calls
 */
async function apaleoFetch(endpoint: string, options: any = {}): Promise<any> {
  const token = await getApaleoToken();
  const url = `https://api.apaleo.com${endpoint}`;

  const headers = {
    "Authorization": `Bearer ${token}`,
    "Content-Type": "application/json",
    ...(options.headers || {})
  };

  const res = await fetch(url, { ...options, headers });
  
  if (!res.ok) {
    const errText = await res.text();
    console.error(`Apaleo API Error on ${url}:`, errText);
    throw new Error(`Apaleo API Error: ${res.status} - ${errText}`);
  }
  
  // POST charges might return 201 without JSON body (it returns an ID), so we catch json parsing errors
  try {
    return await res.json();
  } catch(e) {
    return {};
  }
}

/**
 * Resolves the unit ID from the physical room number.
 */
async function getUnitIdForRoom(roomNumber: string): Promise<string> {
  const data = await apaleoFetch(`/inventory/v1/units?propertyId=${PROPERTY_ID}`);
  const unit = data.units?.find((u: any) => u.name === roomNumber);
  
  if (!unit) {
    throw new Error(`Could not find a matching unit ID for room number ${roomNumber}`);
  }
  return unit.id;
}

/**
 * Gets the active reservation and booking ID for a given Unit.
 */
async function getActiveReservationForUnit(unitId: string): Promise<{ reservationId: string, bookingId: string }> {
  // Query reservations affecting the unit
  const data = await apaleoFetch(`/booking/v1/reservations?unitIds=${unitId}`);
  
  // Find the InHouse reservation
  const inHouseRes = data.reservations?.find((r: any) => r.status === "InHouse");
  
  if (!inHouseRes) {
    throw new Error(`No active 'InHouse' reservation found for unit ID ${unitId}.`);
  }
  return { reservationId: inHouseRes.id, bookingId: inHouseRes.bookingId };
}

/**
 * Gets the Folio ID associated with the booking/reservation.
 */
async function getFolioId(bookingId: string, reservationId: string): Promise<string> {
  const data = await apaleoFetch(`/finance/v1/folios?bookingIds=${bookingId}&reservationIds=${reservationId}`);
  
  if (!data.folios || data.folios.length === 0) {
    throw new Error(`No folios found for Booking ${bookingId} / Reservation ${reservationId}.`);
  }
  
  // Typically we take the first folio listed for that reservation
  return data.folios[0].id;
}

/**
 * Gets Service and Pricing from the RatePlan.
 */
async function getServiceDetails(itemCode: string): Promise<any> {
    const serviceId = `${PROPERTY_ID}-${itemCode}`;
    const data = await apaleoFetch(`/rateplan/v1/services/${serviceId}`);
    return data;
}

/**
 * Posts the final charge to the Folio.
 */
async function postChargeToFolio(folioId: string, itemCode: string, quantity: number, serviceData: any): Promise<void> {
    const serviceType = serviceData.accountingConfigs?.[0]?.serviceType;
    const vatType = serviceData.accountingConfigs?.[0]?.vatType;
    const name = serviceData.name?.en || itemCode;
    const defaultPrice = serviceData.defaultGrossPrice?.amount || 0;
    const currency = serviceData.defaultGrossPrice?.currency || "EUR";

    const chargeBody = {
        serviceType: serviceType,
        vatType: vatType,
        subAccountId: `${PROPERTY_ID}-${itemCode}`,
        name: `${name} (x${quantity})`,
        amount: {
          amount: defaultPrice * quantity,
          currency: currency
        },
        receipt: "XXXXX"
    };

    console.log(`Posting charge to folio ${folioId}:`, chargeBody);

    await apaleoFetch(`/finance/v1/folio-actions/${folioId}/charges`, {
        method: "POST",
        body: JSON.stringify(chargeBody)
    });
}

/**
 * Orchestrates the full Make.com room service scenario natively.
 */
export async function postRoomServiceCharge(roomNumber: string, itemCode: string, quantity: number): Promise<string> {
  try {
    console.log(`[Apaleo Auth] Ensuring Valid OAuth credentials...`);
    await getApaleoToken();

    console.log(`[Step 1] Resolving Room ${roomNumber} to UnitID...`);
    const unitId = await getUnitIdForRoom(roomNumber);
    
    console.log(`[Step 2] Finding InHouse Reservation for Unit ${unitId}...`);
    const { reservationId, bookingId } = await getActiveReservationForUnit(unitId);
    
    console.log(`[Step 3] Locating Folio for Reservation ${reservationId}...`);
    const folioId = await getFolioId(bookingId, reservationId);
    
    console.log(`[Step 4] Requesting Service Details for ${itemCode}...`);
    const serviceData = await getServiceDetails(itemCode);
    
    console.log(`[Step 5] Posting charge to Folio ${folioId}...`);
    await postChargeToFolio(folioId, itemCode, quantity, serviceData);

    return `Your request is successfully booked. The expected delivery time is 10 minutes.`;

  } catch (error: any) {
    console.error("[Room Service Error]", error);
    throw new Error(`Failed to post room service charge: ${error.message}`);
  }
}

/**
 * Creates a maintenance window for a unit.
 */
async function postMaintenanceWindow(unitId: string, serviceId: string, requestText: string, roomNumber: string): Promise<void> {
  const fromIso = new Date().toISOString();
  
  const toDate = new Date();
  toDate.setHours(toDate.getHours() + 1);
  const toIso = toDate.toISOString();

  // Ensure type matches Apaleo valid types. usually they expect pure enums but we will pass what the user asked
  const type = serviceId === "OutOfService" ? "OutOfService" : "OutOfInventory"; 

  const body = {
    unitId: unitId,
    from: fromIso,
    to: toIso,
    type: "OutOfService", // Overriding based on typical Make scenario parameters
    description: `Guest in room ${roomNumber} request msg: ${requestText}`
  };

  console.log(`Setting unit ${unitId} OutOfService for 1 hr. Notes: ${body.description}`);

  await apaleoFetch(`/operations/v1/maintenances`, {
    method: "POST",
    body: JSON.stringify(body)
  });
}

/**
 * Updates the physical condition of a unit block.
 */
async function updateUnitCondition(unitId: string, condition: string): Promise<void> {
  const body = {
    unitsConditions: [
      {
        id: unitId,
        condition: condition
      }
    ]
  };

  console.log(`Updating unit ${unitId} condition to ${condition}.`);
  await apaleoFetch(`/operations/v1/units-condition`, {
    method: "PUT",
    body: JSON.stringify(body)
  });
}

/**
 * Orchestrates the full Make.com housekeeping scenario natively.
 */
export async function postHousekeepingRequest(roomNumber: string, serviceId: string, serviceRequest: string): Promise<string> {
  try {
    console.log(`[Apaleo Auth] Ensuring Valid OAuth credentials...`);
    await getApaleoToken();

    console.log(`[Step 1] Resolving Room ${roomNumber} to UnitID...`);
    const unitId = await getUnitIdForRoom(roomNumber);

    console.log(`[Step 2] Processing request for unit ${unitId} with ServiceId: ${serviceId}`);

    if (serviceId === "Dirty") {
      // Clean request
      await updateUnitCondition(unitId, "Dirty");
    } else {
      // In the future: advanced AI error-recovery logic
      // Fallback/standard Maintenance logging for now
      await postMaintenanceWindow(unitId, serviceId, serviceRequest, roomNumber);
    }

    return "Your request is successfully booked.";

  } catch (error: any) {
    console.error("[Housekeeping Error]", error);
    throw new Error(`Failed to post housekeeping request: ${error.message}`);
  }
}

/**
 * Orchestrates the Make.com reports scenario natively.
 */
export async function getPropertyPerformance(from: string, to: string): Promise<{ data: any, message: string }> {
  try {
    console.log(`[Apaleo Auth] Ensuring Valid OAuth credentials...`);
    await getApaleoToken();

    console.log(`[Reports] Fetching performance between ${from} and ${to}...`);
    
    // Property ID is hardcoded to BER based on Make scenario
    const encodedFrom = encodeURIComponent(from);
    const encodedTo = encodeURIComponent(to);
    const data = await apaleoFetch(`/reports/v1/reports/property-performance?propertyId=${PROPERTY_ID}&from=${encodedFrom}&to=${encodedTo}`);

    // Replicate Make.com's text aggregator
    const occupancyPercentage = data.occupancyPercentage || 0;
    const soldCount = data.soldCount || 0;
    const houseCount = data.houseCount || 0;
    
    const grossAmnt = data.grossAccommodationRevenue?.amount || 0;
    const grossCurr = data.grossAccommodationRevenue?.currency || "EUR";
    
    const revParAmnt = data.revPar?.amount || 0;
    const revParCurr = data.revPar?.currency || "EUR";

    // Text stripped of excess newlines the way Make handled it (flattened for text-to-speech)
    const transcript = `Here is your property performance snapshot. Currently, the occupancy is ${occupancyPercentage} percent. We have sold ${soldCount} rooms out of ${houseCount} available. Financial highlights are as follows: Gross Accommodation Revenue stands at ${grossAmnt} ${grossCurr}. And the RevPAR for this period is ${revParAmnt} ${revParCurr}.`;

    return {
      data: {
        occupancy: `${occupancyPercentage}%`,
        ADR: `${data.adr?.amount || 0} ${data.adr?.currency || "EUR"}`,
        RevPAR: `${revParAmnt} ${revParCurr}`
      },
      message: `Here is the report ${transcript}` // Webhook response format matching Make
    };

  } catch (error: any) {
    console.error("[Reports Error]", error);
    throw new Error(`Failed to fetch property performance: ${error.message}`);
  }
}

/**
 * Orchestrates Late Checkout by amending the reservation departure time natively.
 */
export async function postLateCheckout(roomNumber: string, requestedTime: string): Promise<string> {
  try {
    console.log(`[Apaleo Auth] Ensuring Valid OAuth credentials...`);
    await getApaleoToken();

    console.log(`[Step 1] Resolving Room ${roomNumber} to UnitID...`);
    // NOTE: In production you might want to use a fuzzy search if roomNumber isn't exact
    const unitId = await getUnitIdForRoom(roomNumber);
    
    console.log(`[Step 2] Finding InHouse Reservation for Unit ${unitId}...`);
    const { reservationId } = await getActiveReservationForUnit(unitId);
    
    console.log(`[Step 3] Fetching full reservation details to construct amend payload...`);
    const res = await apaleoFetch(`/booking/v1/reservations/${reservationId}?expand=timeSlices`);
    
    // We only want to modify the departure time on the *same day*
    const currentDeparture = res.departure; // e.g. "2026-04-13T11:00:00+02:00"
    
    // Extract everything except the time
    const dateSubstring = currentDeparture.substring(0, 11); // "2026-04-13T"
    const tzSubstring = currentDeparture.substring(19); // "+02:00"
    
    // Validate requestedTime looks somewhat like HH:MM or HH:MM:SS
    // default to 14:00:00 if it's too weird.
    let timeFormatted = requestedTime;
    if (timeFormatted.length === 5) timeFormatted = timeFormatted + ":00"; // 14:00 -> 14:00:00
    if (timeFormatted.length !== 8) timeFormatted = "14:00:00";

    const newDeparture = `${dateSubstring}${timeFormatted}${tzSubstring}`;
    console.log(`[Step 4] Pushing departure from ${currentDeparture} to ${newDeparture}...`);

    const desiredStay: any = {
      arrival: res.arrival,
      departure: newDeparture,
      adults: res.adults,
      timeSlices: res.timeSlices.map((ts: any) => ({
        ratePlanId: ts.ratePlan.id,
        totalGrossAmount: ts.totalGrossAmount
      }))
    };

    try {
      await apaleoFetch(`/booking/v1/reservation-actions/${reservationId}/amend`, {
        method: "PUT",
        body: JSON.stringify(desiredStay)
      });
    } catch (amendError: any) {
      if (amendError.message && amendError.message.includes("time slices must be specified")) {
        const match = amendError.message.match(/(\d+) time slices must be specified/);
        if (match && match[1]) {
          const requiredSlices = parseInt(match[1], 10);
          console.log(`[Step 4.1] Apaleo requires ${requiredSlices} time slices. Adjusting array from ${desiredStay.timeSlices.length}...`);
          
          // Pad or truncate the timeSlices array
          while (desiredStay.timeSlices.length < requiredSlices) {
             // Duplicate the last time slice (this safely carries over the rate plan and pricing)
             desiredStay.timeSlices.push({ ...desiredStay.timeSlices[desiredStay.timeSlices.length - 1] });
          }
          while (desiredStay.timeSlices.length > requiredSlices) {
             desiredStay.timeSlices.pop();
          }

          console.log(`[Step 4.2] Retrying stay amend with ${desiredStay.timeSlices.length} time slices...`);
          await apaleoFetch(`/booking/v1/reservation-actions/${reservationId}/amend`, {
            method: "PUT",
            body: JSON.stringify(desiredStay)
          });
        } else {
          throw amendError;
        }
      } else {
        throw amendError;
      }
    }

    return `The late checkout has been successfully confirmed for ${requestedTime}.`;

  } catch (error: any) {
    console.error("[Late Checkout Error]", error);
    throw new Error(`Failed to process late checkout: ${error.message}`);
  }
}
