import { config } from "zod";

// AD-80: the CSP forbids eval, so zod must never probe or use `new Function`. zod decides this
// when an object schema is built, so main.tsx imports this module before anything that loads
// the contract.
config({ jitless: true });
