# Vapi + Trigger.dev + Apaleo Integration State
Last Updated: April 13, 2026

## Architecture Status
We have successfully replaced all intermediate `Make.com` webhook scenarios. The orchestration is now powered natively by Node.js running on `Trigger.dev`, responding synchronously via a `Modal` gateway.

### Core Components
1. **Modal Webhook Gateway** (`modal-webhook/modal_app.py`)
   - **Role:** Synchronous entry point. Vapi calls this.
   - **Logic:** Receives payload, triggers the `apaleoSyncTask` on Trigger.dev, and utilizes a robust max-25-second HTTP polling loop checking the Run ID to get the task result before Vapi times out.
   
2. **Trigger.dev Tasks** (`trigger-orchestrator/src/trigger/apaleo-tasks.ts`)
   - **Role:** Main logic router.
   - **Logic:** Parses `payload.tool` into `roomService`, `housekeeping_tool`, or `fromAndToDate`. Calls the corresponding function in `apaleo-client.ts` and catches any native API errors gracefully.

3. **Apaleo Client** (`trigger-orchestrator/src/trigger/apaleo-client.ts`)
   - **Role:** OAuth2 authorization & business logic execution mapping directly against the Apaleo REST APIs.
   - **Key Methods Implemented today:**
     - `getApaleoToken()`: OAuth2 Client Credentials cache natively hitting `identity.apaleo.com`.
     - `postRoomServiceCharge(roomNumber, itemCode, quantity)`: Hits Inventory, Bookings, Folios, RatePlans, and Folio-Actions natively to post POS charges (e.g., Spa, Water, Pizza). 
     - `postHousekeepingRequest(roomNumber, serviceId, serviceRequest)`: Hits units-conditions for `Dirty` requests, or drops a 1-hour out-of-order ticket into `/maintenances` with guest text.
     - `getPropertyPerformance(from, to)`: Hits the reporting endpoints and flattens Occupancy/RevPAR metrics into an AI-readable Text-to-Speech transcript.

## Language and Multi-agent Compatibility
- Tested against **GiGi English** (Deepgram Transcriber, OpenAI GPT-4o, ElevenLabs Voice).
- Tested against **GiGi Thai** (Gladia Transcriber, OpenAI GPT-4o, Azure Neural Voice).
- **No code changes were needed** for the Thai iteration! Vapi automatically forwards the translated English JSON arguments from the prompt instructions to our webhook, and dynamically translates our static English success/error strings back into Thai natively.

## Upcoming Items
- Additional functionality endpoints as requested by the user.
- Live deployment testing in production environments.

---

## Session Update: April 15, 2026

### Key Accomplishments & Fixes Completed:
1. **Trigger.dev TypeScript & Routing Fixes:**
   - Switched `apaleoFetch` return types to `any` to resolve typescript `unknown` errors.
   - Fixed a payload casing issue in `apaleo-tasks.ts` (`ServiceId` to `serviceId`), ensuring the Apaleo API uses the correct branch for `updateUnitCondition`.
2. **Modal Webhook Formatting & Vapi Compatibility:**
   - Replaced the deprecated `@modal.web_endpoint` with `@modal.fastapi_endpoint`.
   - Updated the Modal webhook to extract plain-text `message` outputs from Trigger.dev instead of passing JSON objects, ensuring Vapi's text-to-speech handles responses cleanly.
3. **Environment & Deployment Key Management:**
   - Identified and fixed syntax errors in `.env` (missing `#` on comments) that prevented `dotenv` from loading secrets in the Modal cloud container.
   - Established dual-key workflows: `TRIGGER_SECRET_KEY` (development) for routing tasks to the local `npx trigger.dev@3 dev` instance, and `trigger-prod-key` (Modal named secret) for when deployed in production. We are currently utilizing the dev environment for continued testing.
4. **Timeouts & Reliability:**
   - Identified that Trigger.dev sync waits take ~3-4s, while Vapi sometimes timed out prematurely. Configured the Server request timeout to 20 seconds manually in the Vapi dashboard to comfortably accommodate the execution window.
   - Deployed the trigger logic successfully to the Trigger.dev production environment and addressed deployment discrepancies.
