/** FB-116: the gateway's own refusals, told apart from the target's by their code. */
import { ErrorCodes } from "@agent-hub/contract";
import { ApiError } from "../errors.ts";

export const refusedRoad = () =>
  new ApiError(400, ErrorCodes.gatewayRoadRefused, "The gateway does not go there.");
export const unknownComputer = () =>
  new ApiError(404, ErrorCodes.gatewayComputerUnknown, "No such computer is linked here.");
export const unreachable = () =>
  new ApiError(502, ErrorCodes.gatewayUnreachable, "The computer behind does not answer.");
export const timedOut = () =>
  new ApiError(504, ErrorCodes.gatewayTimeout, "The computer behind did not answer in time.");
export const redirected = () =>
  new ApiError(502, ErrorCodes.gatewayRedirect, "The computer behind answered with a redirect.");
export const busy = () =>
  new ApiError(429, ErrorCodes.gatewayBusy, "Too much is open through the gateway.");
export const tooLarge = () =>
  new ApiError(413, ErrorCodes.gatewayTooLarge, "The body is too large for the gateway.");

export const isRedirect = (status: number) => status >= 300 && status < 400 && status !== 304;
