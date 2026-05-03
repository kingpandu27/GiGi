import fetch from "node-fetch";

async function updateAssistant() {
  const vapiKey = "3bee405c-0726-41ab-aa30-dc20c3640434"; // From root .env
  const assistantId = "8f3f737f-15d0-4ed1-9820-1d85b590e008"; // "GiGi English"
  
  // 1. Fetch current assistant details
  console.log("Fetching original assistant setup...");
  const res = await fetch(`https://api.vapi.ai/assistant/${assistantId}`, {
    headers: { "Authorization": `Bearer ${vapiKey}` }
  });
  
  if (!res.ok) {
    console.error("Failed to fetch assistant", await res.text());
    return;
  }
  
  const original = await res.json() as any;
  
  // 2. We need to add the new tool 'lateCheckout' to the list of tools
  const newTool = {
    type: "function",
    async: false,
    server: {
      url: "https://raghav-27--vapi-apaleo-webhook-v2-handle-vapi-tool-call.modal.run",
      timeoutSeconds: 38
    },
    function: {
      name: "lateCheckout",
      strict: true,
      description: "Use this tool to process a Late Checkout or Stay Extension request.",
      parameters: {
        type: "object",
        required: ["roomNumber", "requestedTime"],
        properties: {
          roomNumber: {
            type: "string",
            default: "",
            description: "The room number of the caller."
          },
          requestedTime: {
            type: "string",
            default: "",
            description: "The requested late checkout time in HH:MM format (e.g. 14:00)."
          }
        }
      }
    }
  };

  const existingTools = original.model.tools || [];
  // Ensure we don't duplicate
  const updatedTools = existingTools.filter((t: any) => t?.function?.name !== "lateCheckout");
  updatedTools.push(newTool);

  // 3. Update the prompt to include Late Checkout instructions
  const p = original.model.messages[0].content;
  let newPrompt = p;
  
  if (!newPrompt.includes("**Late Checkout & Stay Extension**")) {
    const newRule = `\n7. **Late Checkout & Stay Extension**
   - If the guest requests a late checkout, ask for their Room Number and requested checkout time.
   - Use the 'lateCheckout' tool to process the extension natively in Apaleo.
   - Once successful, confirm the new departure time with the guest.\n`;
    newPrompt = newPrompt.replace("[Error Handling / Fallback]", newRule + "\n[Error Handling / Fallback]");
  }

  if (!newPrompt.includes("[Timezone Context]")) {
    const tzRule = `\n[Timezone Context]
- The system time variables provided to you are in UTC.
- Hotel Ciputra operates in the Europe/Berlin timezone.
- You MUST mentally convert the provided UTC time to Europe/Berlin local time before discussing times, dates, or answering questions about the present time with the guest.\n`;
    newPrompt = newPrompt.replace("[Error Handling / Fallback]", tzRule + "\n[Error Handling / Fallback]");
  }

  // 3b. Add PBX Room Identification instructions to the prompt
  if (!newPrompt.includes("[PBX Room Identification]")) {
    const pbxRule = `\n[PBX Room Identification]
- When a guest calls from the hotel's internal PBX phone system, their room number is AUTOMATICALLY identified from the caller's extension.
- In this scenario, DO NOT ask the guest for their room number. Proceed directly to confirming the service they requested.
- If the room number is NOT automatically available (e.g. the guest is calling from a mobile phone or external line), THEN ask for their room number as usual.\n`;
    newPrompt = newPrompt.replace("[Error Handling / Fallback]", pbxRule + "\n[Error Handling / Fallback]");
  }

  // 4. Inject caller_extension static parameter onto all room-dependent tools
  // This uses Vapi's Liquid template system to automatically pass {{ customer.number }}
  // into the tool call arguments without LLM involvement
  const roomDependentTools = ["roomService", "housekeeping_tool", "lateCheckout"];
  const callerExtensionParam = { key: "caller_extension", value: "{{ customer.number }}" };

  for (const tool of updatedTools) {
    const toolName = tool?.function?.name;
    if (toolName && roomDependentTools.includes(toolName)) {
      // Initialize parameters array if it doesn't exist
      if (!tool.parameters) tool.parameters = [];
      // Remove existing caller_extension param to avoid duplicates
      tool.parameters = tool.parameters.filter((p: any) => p.key !== "caller_extension");
      // Add the static parameter
      tool.parameters.push(callerExtensionParam);
      console.log(`  ✓ Added caller_extension static param to '${toolName}'`);
    }
  }

  // 5. Send PATCH back to Vapi
  console.log("Updating Vapi Assistant with new prompt, tools, and 3CX static params...");
  const patchRes = await fetch(`https://api.vapi.ai/assistant/${assistantId}`, {
    method: "PATCH",
    headers: { 
      "Authorization": `Bearer ${vapiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model: {
        ...original.model,
        messages: [{
          role: "system",
          content: newPrompt
        }],
        tools: updatedTools
      }
    })
  });

  if (!patchRes.ok) {
    console.error("Failed to patch assistant", await patchRes.text());
  } else {
    console.log("Success! Assistant updated with 3CX PBX integration.");
  }
}

updateAssistant();

