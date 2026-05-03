import modal
import requests
import json
import os
import time

# Create the Modal App
app = modal.App("vapi-apaleo-webhook-v2")

# --- 3CX Extension → Apaleo Room Number Mapping ---
# Maps internal PBX extensions to physical hotel room numbers.
# In production, this could be loaded from a database or config API.
EXTENSION_TO_ROOM = {
    "36710": "227",
    "36715": "227",
    "36716": "228",
    "36717": "229",
    # Add more extensions as rooms are provisioned on the 3CX PBX
}

# This endpoint handles the Vapi Tool Call POST request.
# We ensure it loads secret keys like TRIGGER_SECRET_KEY seamlessly.
image = modal.Image.debian_slim().pip_install("fastapi[standard]", "requests")

@app.function(image=image, secrets=[modal.Secret.from_dotenv(path="../.env")])
@modal.fastapi_endpoint(method="POST")
def handle_vapi_tool_call(request: dict):
    """
    Vapi will hit this endpoint when an assistant invokes a Tool.
    It expects a synchronous JSON response.
    """
    
    # 1. Parse the incoming `toolCalls` payload from Vapi 
    tool_calls = request.get("message", {}).get("toolCalls", [])
    
    results = []
    
    for tool_call in tool_calls:
        tool_name = tool_call.get("function", {}).get("name")
        tool_args_raw = tool_call.get("function", {}).get("arguments", {})
        if isinstance(tool_args_raw, str):
            try:
                tool_args = json.loads(tool_args_raw)
            except:
                tool_args = {}
        else:
            tool_args = tool_args_raw
            
        call_id = tool_call.get("id")

        # --- 3CX ROOM NUMBER RESOLUTION ---
        # Extract caller_extension from Vapi static parameters (injected via {{ customer.number }})
        caller_extension = tool_args.pop("caller_extension", None)
        
        # Fallback: try extracting from the Vapi call's customer object
        if not caller_extension:
            caller_extension = (
                request.get("message", {})
                .get("call", {})
                .get("customer", {})
                .get("number", "")
            )

        # Strip SIP URI formatting if present (e.g. "sip:36715@1713.3cx.cloud" → "36715")
        if caller_extension and ":" in str(caller_extension):
            caller_extension = str(caller_extension).split(":")[-1].split("@")[0]
        
        if caller_extension:
            caller_extension = str(caller_extension).strip()

        # Map extension → room number (only for tools that need roomNumber)
        if caller_extension and tool_name in ("roomService", "housekeeping_tool", "lateCheckout"):
            mapped_room = EXTENSION_TO_ROOM.get(caller_extension)
            if mapped_room:
                print(f"[3CX] Extension {caller_extension} → Room {mapped_room}")
                tool_args["roomNumber"] = mapped_room
            else:
                print(f"[3CX] Extension '{caller_extension}' not in mapping. Guest will be asked verbally.")
        
        # 2. Proxy the heavy-lifting orchestration to Trigger.dev 
        # Using Trigger's REST API to keep the webhook lightning fast
        trigger_api_url = "https://api.trigger.dev/api/v1/tasks/apaleo-sync-task/trigger"
        trigger_key = os.getenv("TRIGGER_PROD_KEY") or os.getenv("TRIGGER_SECRET_KEY")
        print(f"[DEBUG] TRIGGER_PROD_KEY={'SET (' + os.getenv('TRIGGER_PROD_KEY', '')[:10] + '...)' if os.getenv('TRIGGER_PROD_KEY') else 'MISSING'}")
        print(f"[DEBUG] TRIGGER_SECRET_KEY={'SET (' + os.getenv('TRIGGER_SECRET_KEY', '')[:10] + '...)' if os.getenv('TRIGGER_SECRET_KEY') else 'MISSING'}")
        print(f"[DEBUG] Using trigger_key starting with: {str(trigger_key)[:15] if trigger_key else 'NONE!'}")
        
        headers = {
            "Authorization": f"Bearer {trigger_key}",
            "Content-Type": "application/json"
        }
        
        payload = {
            "payload": {
                "tool": tool_name,
                "args": tool_args
            }
        }
        
        # To ensure we respond synchronously to Vapi, we wait for the execution response. 
        # We trigger the background task and poll the /runs endpoint for completion.
        try:
            resp = requests.post(trigger_api_url, json=payload, headers=headers)
            resp.raise_for_status()
            
            run_data = resp.json()
            run_id = run_data.get("id")
            
            if run_id:
                poll_url = f"https://api.trigger.dev/api/v3/runs/{run_id}"
                max_retries = 13 # strictly <20 seconds to prevent Vapi hard timeout
                completed = False
                
                for _ in range(max_retries):
                    run_resp = requests.get(poll_url, headers=headers)
                    if run_resp.status_code == 404:
                        time.sleep(1)
                        continue
                        
                    run_resp.raise_for_status()
                    current_run = run_resp.json()
                    status = current_run.get("status")
                    
                    if status in ["COMPLETED", "FAILED", "CANCELED", "TIMED_OUT", "SYSTEM_FAILURE"]:
                        completed = True
                        if status == "COMPLETED":
                            output = current_run.get("output", {})
                            # Extract message string for clean Vapi TTS response
                            if isinstance(output, dict):
                                result_text = output.get("message") or output.get("error") or json.dumps(output)
                            else:
                                result_text = str(output)
                            print(f"Task COMPLETED. Returning to Vapi: {result_text}")
                            results.append({
                                "toolCallId": call_id,
                                "result": result_text if result_text else "Task completed."
                            })
                        else:
                            results.append({
                                "toolCallId": call_id,
                                "result": f"Task failed on server with status: {status}"
                            })
                        break
                    
                    time.sleep(1)
                
                if not completed:
                    results.append({
                        "toolCallId": call_id,
                        "result": "The task has been successfully sent to the hotel system, but the final confirmation is taking slightly longer than normal. Please politely inform the guest that their request is in progress and smoothly continue the conversation."
                    })
            else:
                results.append({
                    "toolCallId": call_id,
                    "result": f"Did not receive a valid Run ID from Trigger.dev."
                })
            
        except requests.exceptions.RequestException as e:
            print(f"Trigger.dev RequestException: {e}")
            if hasattr(e, 'response') and e.response is not None:
                print(f"Trigger.dev Reject Code: {e.response.status_code} - Body: {e.response.text}")
            results.append({
                "toolCallId": call_id,
                "result": f"Failed to connect to Trigger.dev for {tool_name}."
            })
            
    # 3. Respond back to Vapi exactly matching their Tool Call mapping structure
    print("VAPI Request Payload:", json.dumps(request))
    print("Returning Results:", json.dumps(results))
    return {
        "results": results
    }
