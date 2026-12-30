import { useRef, useState } from "react";
import { getCurrentWindow, LogicalSize, type PhysicalSize } from "@tauri-apps/api/window";

const desktopMinimumSize = new LogicalSize(920, 620);
const miniPlayerSize = new LogicalSize(390, 196);

export function useMiniPlayer() {
  const desktopWindowRef = useRef<{ size: PhysicalSize; wasMaximized: boolean } | null>(null);
  const busyRef = useRef(false);
  const [isMiniPlayer, setIsMiniPlayer] = useState(false);

  async function toggleMiniPlayer() {
    if (busyRef.current) return;
    busyRef.current = true;
    const window = getCurrentWindow();
    try {
      const saved = desktopWindowRef.current;
      if (saved) {
        await window.setAlwaysOnTop(false);
        await window.setMinSize(desktopMinimumSize);
        await window.setSize(saved.size);
        if (saved.wasMaximized) await window.maximize();
        desktopWindowRef.current = null;
        setIsMiniPlayer(false);
      } else {
        const size = await window.innerSize();
        const wasMaximized = await window.isMaximized();
        if (wasMaximized) await window.unmaximize();
        desktopWindowRef.current = { size, wasMaximized };
        await window.setMinSize(miniPlayerSize);
        await window.setSize(miniPlayerSize);
        await window.setAlwaysOnTop(true);
        setIsMiniPlayer(true);
      }
    } catch (error) {
      const saved = desktopWindowRef.current;
      if (saved) {
        await Promise.allSettled([window.setAlwaysOnTop(false), window.setMinSize(desktopMinimumSize)]);
        await window.setSize(saved.size).catch(() => {});
        if (saved.wasMaximized) await window.maximize().catch(() => {});
        desktopWindowRef.current = null;
        setIsMiniPlayer(false);
      }
      throw error;
    } finally {
      busyRef.current = false;
    }
  }

  return { isMiniPlayer, toggleMiniPlayer };
}
