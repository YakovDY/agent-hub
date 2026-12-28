import { useEffect } from "react";
import { App } from "./App.tsx";
import { useRoster, useSession } from "./app-state.ts";
import { OfflinePanel } from "./components/OfflinePanel.tsx";
import { PairRequestDialog } from "./components/PairRequestDialog.tsx";
import { forgetComputers, rememberComputers } from "./computers/remembered.ts";
import { loadMachines } from "./machines-wiring.ts";
import { deviceSignals, isPhoneDevice } from "./phone/device.ts";
import { layoutRedirect, readLayout } from "./phone/layout.ts";
import { PhoneApp } from "./phone/PhoneApp.tsx";
import { isPhonePath } from "./phone/routes.ts";
import { navigate, usePath } from "./router.ts";
import { useMachines } from "./state/machines.ts";

/**
 * FB-116: the linked computers, read while signed in for the header menu and remembered on this
 * device for the time the core does not answer; forgotten once the device is not paired.
 */
function LinkedComputersKeeper({ status }: { status: string }): null {
  const { epoch } = useRoster();
  const { support, items } = useMachines();
  useEffect(() => {
    if (status === "ready" && epoch !== null) loadMachines();
  }, [status, epoch]);
  useEffect(() => {
    if (status === "unpaired") forgetComputers();
    else if (status === "ready" && support === "yes") rememberComputers(items);
  }, [status, support, items]);
  return null;
}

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
      <LinkedComputersKeeper status={state.status} />
      <OfflinePanel phone={isPhonePath(path)} />
    </>
  );
}
