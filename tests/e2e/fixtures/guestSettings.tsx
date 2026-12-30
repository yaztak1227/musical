import { createRoot } from "react-dom/client";
import { RemoteAccessControls } from "../../../src/components/RemoteAccessControls";
import { translate } from "../../../src/i18n";
import { useRemoteAccess } from "../../../src/lib/useRemoteAccess";

function GuestSettings() {
  const remoteAccess = useRemoteAccess();
  return (
    <RemoteAccessControls
      {...remoteAccess}
      isTauriRuntime
      t={(key, values) => translate("en", key, values)}
      onRemoteAccessModeChange={remoteAccess.setRemoteAccessMode}
    />
  );
}

createRoot(document.getElementById("root")!).render(<GuestSettings />);
