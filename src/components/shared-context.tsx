"use client";

import { createContext, useContext } from "react";
import type { SharedWithMe } from "@/lib/client-types";

const SharedContext = createContext<SharedWithMe>({ roots: [], folders: [], notes: [] });

export const SharedProvider = SharedContext.Provider;

/** What other people shared with the signed-in user, kept up to date by the app shell. */
export function useSharedWithMe(): SharedWithMe {
	return useContext(SharedContext);
}
