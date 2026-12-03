import { App } from "./App.tsx";
import { PhoneApp } from "./phone/PhoneApp.tsx";
import { isPhonePath } from "./phone/routes.ts";
import { usePath } from "./router.ts";

/** The layout is chosen by path (`/m`, `/m/…` is the phone), never by width (AD-73). */
export function Root() {
  return isPhonePath(usePath()) ? <PhoneApp /> : <App />;
}
