# Integration of 3CX with Vapi for Dynamic Room Number Extraction

This plan details the technical steps to connect your 3CX PBX to Vapi using a SIP trunk. We will configure GiGi to automatically recognize the room number based on the 3CX caller ID, entirely removing the need to ask the guest, "What is your room number?"

> [!WARNING]
> **3CX Hosted Free Limit:** Your 3CX Cloud instance has assigned you a strict extension block (`36710-36719`). We cannot manually create extension `227` on this tier. 
> 
> **Solution for the Demo:** We will set up your physical/softphone on extension `36715`. When Vapi receives a call from `36715`, our Modal webhook will intercept the caller ID and secretly map it to Apaleo Room `227` before executing the Apaleo tools.

## Proposed Changes

---

### Phase 1: 3CX to Vapi SIP Routing
We need to establish a direct voice connection between 3CX and Vapi.

1. **Vapi Configuration:**
   - Create a SIP Trunk in the Vapi Dashboard (under Providers > SIP).
   - Configure it to require Username/Password authentication.
   - Attach this newly created SIP trunk to the **GiGi English** assistant.
2. **3CX Configuration:**
   - Log into `https://1713.3cx.cloud` using your admin credentials.
   - Navigate to **SIP Trunks** and add a **Generic SIP Trunk**.
   - Input the Vapi SIP Gateway address and the Username/Password from Step 1.
   - Navigate to **Outbound Rules** and create a rule: Any call prefixed with `8` (e.g., dialing `800`) will be routed through the Vapi SIP trunk.

### Phase 2: Intercepting Caller ID in Modal Webhook
We will upgrade the Modal Python webhook to intercept the caller's extension from the SIP headers and map it to Room 227.

#### [MODIFY] [modal_app.py](file:///c:/Users/ragha/Desktop/raghu_docs/gigi/modal-webhook/modal_app.py)

- Update the Python logic to extract the `call.customer.number` from the Vapi request payload. Since SIP formats caller IDs as `sip:36715@...`, we will extract just the digits.
- Introduce a hardcoded mapping dictionary for the demo: `{"36715": "227"}`.
- When Modal forwards the tool arguments to Trigger.dev, it will passively inject `{"roomNumber": "227"}` into the tool payload, overriding whatever the LLM might have guessed.

### Phase 3: Updating GiGi's System Prompt
We must update GiGi's prompt so she knows she already possesses the room number and shouldn't ask for it.

#### [MODIFY] [update-vapi.ts](file:///c:/Users/ragha/Desktop/raghu_docs/gigi/trigger-orchestrator/update-vapi.ts)

- Modify the system prompt definition to instruct GiGi:
  *"You are securely connected to the hotel's PBX system. The guest's room number is automatically known to you via their internal extension. **DO NOT ask the guest for their room number.** Proceed directly to confirming the service."*

---

## Open Questions

> [!IMPORTANT]
> 1. In Vapi, I cannot physically configure the SIP Trunk via API without your Vapi Dashboard access. After you approve this plan, I will provide you with the exact 3-step instructions to click through the Vapi AND 3CX dashboards. Does that work for you?
> 2. Are you comfortable with me updating the Python webhook (`modal_app.py`) to handle the `36715` -> `227` mapping?

## Verification Plan

### Automated Tests
- I will run `trigger.dev test` locally with a mock payload simulating a 3CX SIP call from extension `sip:36715` to ensure `roomNumber: 227` is cleanly passed to the Apaleo orchestrator.

### Manual Verification
- You will open your 3CX WebClient or mobile app as extension `36715`.
- You will dial `800` (or the routing prefix we choose) and speak to GiGi.
- You will ask for a Late Checkout. She should immediately process it for room 227 without asking for the room number.
