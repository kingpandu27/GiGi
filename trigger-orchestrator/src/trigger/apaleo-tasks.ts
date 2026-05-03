import { task } from "@trigger.dev/sdk/v3";
import { z } from "zod";
import { postRoomServiceCharge, postHousekeepingRequest, getPropertyPerformance, postLateCheckout } from "./apaleo-client";

export const apaleoSyncTask = task({
  id: "apaleo-sync-task",
  // We use maxDuration bounds ensuring we respond quickly enough for Voice AI flows
  maxDuration: 60,
  run: async (payload: { tool: string; args: any }) => {
    console.log("Trigger.dev received Vapi tool command from Modal gateway!", payload);

    if (payload.tool === "housekeeping_tool") {
      console.log(`Logging housekeeping request: ${JSON.stringify(payload.args)}`);
      try {
        const message = await postHousekeepingRequest(
          payload.args.roomNumber,
          payload.args.serviceId,
          payload.args.serviceRequest
        );
        return {
          status: "success",
          message: message // "Your request is successfully booked."
        };
      } catch (error: any) {
        return {
          status: "error",
          message: `I'm sorry, I encountered an error while trying to process your housekeeping request. The error was: ${error.message}. Let me connect you directly to the desk.`
        };
      }
    }

    if (payload.tool === "fromAndToDate") {
      console.log(`Fetching report for date range: ${JSON.stringify(payload.args)}`);

      try {
        const result = await getPropertyPerformance(payload.args.from, payload.args.to);
        return {
          status: "success",
          data: result.data,
          message: result.message
        };
      } catch (error: any) {
        return {
          status: "error",
          message: `I'm sorry, I was unable to pull the performance report for those dates. The error was: ${error.message}.`
        };
      }
    }

    if (payload.tool === "roomService") {
      console.log(`Processing room service order: ${JSON.stringify(payload.args)}`);

      try {
        const message = await postRoomServiceCharge(
          payload.args.roomNumber,
          payload.args.item_code,
          payload.args.quantity
        );

        return {
          status: "success",
          message: message // The confirmation message returned from our client
        };
      } catch (error: any) {
        return {
          status: "error",
          message: `I'm sorry, I couldn't process the charge for your room service at this moment. The error was: ${error.message}. Let me connect you directly to the desk.`
        };
      }
    }

    if (payload.tool === "lateCheckout") {
      console.log(`Processing late checkout: ${JSON.stringify(payload.args)}`);

      try {
        const message = await postLateCheckout(
          payload.args.roomNumber,
          payload.args.requestedTime
        );

        return {
          status: "success",
          message: message
        };
      } catch (error: any) {
        return {
          status: "error",
          message: `I'm sorry, I couldn't process your late checkout at this moment. The error was: ${error.message}. Let me connect you directly to the desk.`
        };
      }
    }

    return { error: "Unknown Vapi Tool Function provided." };
  },
});
