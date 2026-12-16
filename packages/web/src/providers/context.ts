import { createContext, useContext } from "react";
import { LEGACY_PROVIDER, type WebProvider } from "./capabilities.ts";

/**
 * The provider of the conversation being drawn (FB-49): its texts word the assistant's name and
 * the "from elsewhere" labels of the items. Outside a provider it is the legacy Claude provider,
 * so a conversation drawn on its own reads as it did before providers.
 */
export const ProviderContext = createContext<WebProvider>(LEGACY_PROVIDER);

export function useConversationProvider(): WebProvider {
  return useContext(ProviderContext);
}
