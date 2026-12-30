import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Check, ChevronDown, Copy, FolderCog, ListMusic, Palette, PanelLeftClose, PanelLeftOpen, Settings2, Wifi } from "lucide-react";
import { Tooltip as TooltipPrimitive } from "radix-ui";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { getLocaleLabel, locales, type Locale } from "@/i18n";
import type { I18nMessage, TFunction, ThemeName } from "@/types/app";
import { themeOptions } from "@/types/app";
import type { useRemoteAccess } from "@/lib/useRemoteAccess";
import { RemoteAccessControls } from "./RemoteAccessControls";

export type LibrarySidebarSection = "appearance" | "settings" | "remote";

export type LibrarySidebarSectionState = Record<LibrarySidebarSection, boolean>;

type LibrarySidebarProps = {
  tools?: ReactNode;
  displayedLibraryPath: string;
  hasAvailableAppUpdate: boolean;
  hasCheckedForUpdate: boolean;
  isCheckingForUpdate: boolean;
  isLibraryMenuOpen: boolean;
  isMcpEnabled: boolean;
  isSidebarCollapsed: boolean;
  isTauriRuntime: boolean;
  locale: Locale;
  mcpError: string | null;
  mcpUrl: string | null;
  updateInfo: I18nMessage | null;
  onCheckForUpdate: () => void;
  onInstallAvailableUpdate: () => void;
  onLibraryMenuOpenChange: (isOpen: boolean | ((isOpen: boolean) => boolean)) => void;
  onLocaleChange: (locale: Locale) => void;
  onMcpEnabledChange: (enabled: boolean) => void;
  onOpenLibrarySettings: () => void;
  onSectionOpenChange: (section: LibrarySidebarSection, isOpen: boolean) => void;
  onSidebarCollapsedChange: (isCollapsed: boolean | ((isCollapsed: boolean) => boolean)) => void;
  onThemeNameChange: (themeName: ThemeName) => void;
  remoteAccess: ReturnType<typeof useRemoteAccess>;
  sectionOpenState: LibrarySidebarSectionState;
  t: TFunction;
  themeName: ThemeName;
};

export function LibrarySidebar({
  tools,
  displayedLibraryPath,
  hasAvailableAppUpdate,
  hasCheckedForUpdate,
  isCheckingForUpdate,
  isLibraryMenuOpen,
  isMcpEnabled,
  isSidebarCollapsed,
  isTauriRuntime,
  locale,
  mcpError,
  mcpUrl,
  updateInfo,
  onCheckForUpdate,
  onInstallAvailableUpdate,
  onLibraryMenuOpenChange,
  onLocaleChange,
  onMcpEnabledChange,
  onOpenLibrarySettings,
  onSectionOpenChange,
  onSidebarCollapsedChange,
  onThemeNameChange,
  remoteAccess,
  sectionOpenState,
  t,
  themeName,
}: LibrarySidebarProps) {
  const [mcpCopyStatus, setMcpCopyStatus] = useState<"copied" | "error" | null>(null);
  const mcpEndpointRef = useRef<HTMLInputElement>(null);
  const mcpScrollFrameRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (mcpScrollFrameRef.current !== null) cancelAnimationFrame(mcpScrollFrameRef.current);
  }, []);

  function stopMcpEndpointScroll() {
    if (mcpScrollFrameRef.current !== null) cancelAnimationFrame(mcpScrollFrameRef.current);
    mcpScrollFrameRef.current = null;
    if (mcpEndpointRef.current) mcpEndpointRef.current.scrollLeft = 0;
  }

  function startMcpEndpointScroll() {
    const input = mcpEndpointRef.current;
    if (!input) return;
    stopMcpEndpointScroll();
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    input.scrollLeft = Number.MAX_SAFE_INTEGER;
    const distance = input.scrollLeft;
    input.scrollLeft = 0;
    if (distance <= 0) return;

    const duration = Math.max(1500, distance * 30);
    let startedAt: number | null = null;
    const animate = (now: number) => {
      startedAt ??= now;
      const progress = Math.min((now - startedAt) / duration, 1);
      input.scrollLeft = distance * progress;
      mcpScrollFrameRef.current = progress < 1 ? requestAnimationFrame(animate) : null;
    };
    mcpScrollFrameRef.current = requestAnimationFrame(animate);
  }

  async function copyMcpPrompt() {
    if (!mcpUrl) return;

    try {
      await navigator.clipboard.writeText(t("mcp.connectionPrompt", { url: mcpUrl }));
      setMcpCopyStatus("copied");
    } catch {
      setMcpCopyStatus("error");
    }
  }

  return (
    <section className="library-panel" aria-label={t("library.controls")}>
      <div className="sidebar-header">
        <p className="eyebrow">{t("app.brand")}</p>
        <Button
          aria-label={isSidebarCollapsed ? t("sidebar.expand") : t("sidebar.collapse")}
          aria-pressed={isSidebarCollapsed}
          className="sidebar-collapse-button"
          onClick={() => onSidebarCollapsedChange((value) => !value)}
          title={isSidebarCollapsed ? t("sidebar.expand") : t("sidebar.collapse")}
          type="button"
          variant="outline"
        >
          {isSidebarCollapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
        </Button>
        <Button
          aria-expanded={isLibraryMenuOpen}
          className="sidebar-toggle"
          onClick={() => onLibraryMenuOpenChange((value) => !value)}
          type="button"
          variant="outline"
        >
          <ListMusic />
          <span>{t("library.controls")}</span>
        </Button>
      </div>

      <div className="library-menu-content" data-open={isLibraryMenuOpen}>
        {tools}
        <SidebarSection
          icon={<Palette />}
          isOpen={sectionOpenState.appearance}
          label={t("sidebar.section.appearance")}
          onOpenChange={(isOpen) => onSectionOpenChange("appearance", isOpen)}
        >
          <div className="settings-row">
            <label className="language-field">
              <span>{t("language.label")}</span>
              <Select value={locale} onValueChange={(value) => onLocaleChange(value as Locale)}>
                <SelectTrigger aria-label={t("language.label")} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {locales.map((availableLocale) => (
                    <SelectItem key={availableLocale} value={availableLocale}>
                      {getLocaleLabel(availableLocale)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </label>
            <label className="language-field">
              <span>{t("theme.label")}</span>
              <Select value={themeName} onValueChange={(value) => onThemeNameChange(value as ThemeName)}>
                <SelectTrigger aria-label={t("theme.label")} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {themeOptions.map((theme) => (
                    <SelectItem key={theme.name} value={theme.name}>
                      <span className="theme-option">
                        <span
                          aria-hidden="true"
                          className="theme-swatch"
                          style={{ "--theme-swatch": theme.color } as CSSProperties}
                        />
                        <span>{t(theme.labelKey)}</span>
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </label>
          </div>
        </SidebarSection>

        <SidebarSection
          icon={<FolderCog />}
          isOpen={sectionOpenState.settings}
          label={t("sidebar.section.settings")}
          onOpenChange={(isOpen) => onSectionOpenChange("settings", isOpen)}
        >
          <Button
            aria-label={t("scan.openLibrarySettings")}
            className="library-path-button"
            disabled={!isTauriRuntime}
            onClick={onOpenLibrarySettings}
            type="button"
            variant="outline"
          >
            <span className="library-path-copy">
              <span>{t("scan.folderLabel")}</span>
              <strong>{displayedLibraryPath}</strong>
            </span>
            <Settings2 aria-hidden="true" />
          </Button>

          <div className="settings-action-row">
            <div>
              <p className="eyebrow">{t("updates.label")}</p>
              {updateInfo ? (
                <p className="info-text" aria-live="polite">
                  {t(updateInfo.key, updateInfo.values)}
                </p>
              ) : null}
            </div>
            <div className="settings-action-buttons">
              {hasAvailableAppUpdate ? (
                <Button disabled={isCheckingForUpdate} onClick={onInstallAvailableUpdate} type="button" variant="outline">
                  {t("updates.start")}
                </Button>
              ) : null}
              <Button
                disabled={isCheckingForUpdate || !isTauriRuntime}
                onClick={onCheckForUpdate}
                title={!isTauriRuntime ? t("updates.desktopOnly") : undefined}
                type="button"
                variant="outline"
              >
                {isCheckingForUpdate ? t("updates.checking") : hasCheckedForUpdate ? t("updates.recheck") : t("updates.check")}
              </Button>
            </div>
          </div>

          {isTauriRuntime ? (
            <div className="settings-action-row">
              <label className="mcp-setting">
                <input
                  checked={isMcpEnabled}
                  onChange={(event) => onMcpEnabledChange(event.currentTarget.checked)}
                  type="checkbox"
                />
                <span>
                  <strong>{t("mcp.label")}</strong>
                  <span>{t("mcp.description")}</span>
                </span>
              </label>
              <div className="mcp-status" aria-live="polite">
                {mcpError ? (
                  <p className="info-text">{t("mcp.error", { message: mcpError })}</p>
                ) : isMcpEnabled && mcpUrl ? (
                  <div className="mcp-endpoint">
                    <label className="mcp-endpoint-field">
                      <span>{t("mcp.endpointLabel")}</span>
                      <input
                        dir="ltr"
                        onBlur={stopMcpEndpointScroll}
                        onFocus={startMcpEndpointScroll}
                        onMouseEnter={startMcpEndpointScroll}
                        onMouseLeave={stopMcpEndpointScroll}
                        readOnly
                        ref={mcpEndpointRef}
                        type="text"
                        value={mcpUrl}
                      />
                    </label>
                    <TooltipPrimitive.Provider delayDuration={250}>
                      <TooltipPrimitive.Root>
                        <TooltipPrimitive.Trigger asChild>
                          <Button
                            aria-label={t("mcp.copyPrompt")}
                            onClick={() => void copyMcpPrompt()}
                            size="icon"
                            type="button"
                            variant="outline"
                          >
                            {mcpCopyStatus === "copied" ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
                          </Button>
                        </TooltipPrimitive.Trigger>
                        <TooltipPrimitive.Portal>
                          <TooltipPrimitive.Content className="mcp-prompt-tooltip" collisionPadding={12} side="right" sideOffset={8}>
                            <div className="mcp-prompt-tooltip-header">
                              <Copy aria-hidden="true" />
                              <strong>{t("mcp.copyPrompt")}</strong>
                            </div>
                            <textarea
                              aria-label={t("mcp.promptPreview")}
                              className="mcp-prompt-preview"
                              readOnly
                              value={t("mcp.connectionPrompt", { url: mcpUrl })}
                            />
                          </TooltipPrimitive.Content>
                        </TooltipPrimitive.Portal>
                      </TooltipPrimitive.Root>
                    </TooltipPrimitive.Provider>
                  </div>
                ) : (
                  <p className="info-text">{t("mcp.stopped")}</p>
                )}
              </div>
              {mcpCopyStatus && isMcpEnabled && mcpUrl ? (
                <p className="info-text" role="status">
                  {t(mcpCopyStatus === "copied" ? "mcp.promptCopied" : "mcp.promptCopyError")}
                </p>
              ) : null}
            </div>
          ) : null}
        </SidebarSection>

        <SidebarSection
          icon={<Wifi />}
          isOpen={sectionOpenState.remote}
          label={t("sidebar.section.remote")}
          onOpenChange={(isOpen) => onSectionOpenChange("remote", isOpen)}
        >
          <RemoteAccessControls
            isChangingMode={remoteAccess.isChangingMode}
            isLocalDevApiAvailable={remoteAccess.isLocalDevApiAvailable}
            isLocalDevEnabled={remoteAccess.isLocalDevEnabled}
            isPublicDevApiAvailable={remoteAccess.isPublicDevApiAvailable}
            isPublicDevEnabled={remoteAccess.isPublicDevEnabled}
            isPublicDevStarting={remoteAccess.isPublicDevStarting}
            isTauriRuntime={isTauriRuntime}
            localDevError={remoteAccess.localDevError}
            localDevQrDataUrl={remoteAccess.localDevQrDataUrl}
            localDevUrl={remoteAccess.localDevUrl}
            onRemoteAccessModeChange={(mode) => void remoteAccess.setRemoteAccessMode(mode)}
            publicDevError={remoteAccess.publicDevError}
            publicDevQrDataUrl={remoteAccess.publicDevQrDataUrl}
            publicDevUrl={remoteAccess.publicDevUrl}
            remoteAccessMode={remoteAccess.remoteAccessMode}
            t={t}
          />
        </SidebarSection>
      </div>
    </section>
  );
}

type SidebarSectionProps = {
  children: ReactNode;
  icon: ReactNode;
  isOpen: boolean;
  label: string;
  onOpenChange: (isOpen: boolean) => void;
};

function SidebarSection({ children, icon, isOpen, label, onOpenChange }: SidebarSectionProps) {
  return (
    <section className="sidebar-section" data-open={isOpen}>
      <button
        aria-expanded={isOpen}
        className="sidebar-section-toggle"
        onClick={() => onOpenChange(!isOpen)}
        type="button"
      >
        <span className="sidebar-section-label">
          {icon}
          <span>{label}</span>
        </span>
        <ChevronDown aria-hidden="true" />
      </button>
      {isOpen ? <div className="sidebar-section-content">{children}</div> : null}
    </section>
  );
}
