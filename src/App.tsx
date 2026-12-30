import "./App.css";
import { AppShell } from "./app/AppShell";
import { useAppController } from "./app/hooks/useAppController";
import { McpInspector } from "./components/McpInspector";
import { PartyRemote } from "./features/device-playback/PartyRemote";
import { PhoneRemote } from "./features/device-playback/PhoneRemote";
import { TvDisplayApp } from "./features/tv-display/presentation/TvDisplayApp";

function App() {
  if (window.location.pathname === "/mcp") {
    return <McpInspector />;
  }
  if (window.location.pathname === "/tv") {
    return <TvDisplayApp />;
  }
  if (window.location.pathname === "/remote") {
    return <PhoneRemote />;
  }
  if (window.location.pathname === "/party") {
    return <PartyRemote />;
  }

  return <MusicalApp />;
}

function MusicalApp() {
  const controller = useAppController();
  return <AppShell controller={controller} />;
}

export default App;
