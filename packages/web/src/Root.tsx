import { useEffect } from "react";
import { App } from "./App.tsx";
import { useSession } from "./app-state.ts";
import { PairRequestDialog } from "./components/PairRequestDialog.tsx";
import { deviceSignals, isPhoneDevice } from "./phone/device.ts";
import { layoutRedirect, readLayout } from "./phone/layout.ts";
import { PhoneApp } from "./phone/PhoneApp.tsx";
import { isPhonePath } from "./phone/routes.ts";
import { navigate, usePath } from "./router.ts";

/**
 * The layout is chosen by path (`/m`, `/m/…` is the phone), never by width (AD-73); the stored
 * per-device choice moves a page to the other layout (FB-28).
 */
export function Root() {
  const path = usePath();
  const state = useSession();
  const isPhone =
    isPhoneDevice(deviceSignals()) ||
    (state.status === "ready" && state.device.formFactor === "phone");
  const redirect = layoutRedirect({ path, preference: readLayout(), isPhone });
  useEffect(() => {
    if (redirect !== null) navigate(redirect, { replace: true });
  }, [redirect]);
  if (redirect !== null) return null;
  return (
    <>
      {isPhonePath(path) ? <PhoneApp /> : <App />}
      <PairRequestDialog />
    </>
  );
}
