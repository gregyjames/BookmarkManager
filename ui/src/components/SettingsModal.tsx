import { createEffect, createSignal, For, Show } from "solid-js";
import {
  appSettings,
  dbInfo,
  openAuthDialog,
  patchSettings,
  setSettingsModalOpen,
  settingsModalOpen,
} from "../store";
import { tauri } from "../tauri";
import type { BridgeInfo, ThemeMode } from "../types";
import { IS_MAC, MOD_KEY } from "../utils";
import { Icon } from "./Icon";

type SettingsTab = "appearance" | "tray" | "security" | "extension";

const TABS: { id: SettingsTab; label: string; icon: string }[] = [
  { id: "appearance", label: "Appearance", icon: "ic-theme" },
  { id: "tray", label: "Menu Bar", icon: "ic-inspect" },
  { id: "security", label: "Security", icon: "ic-lock" },
  { id: "extension", label: "Extension", icon: "ic-key" },
];

const THEME_OPTIONS: { value: ThemeMode; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

const AUTO_LOCK_SEGMENTS: { value: number; label: string }[] = [
  { value: 0, label: "Off" },
  { value: 5, label: "5m" },
  { value: 15, label: "15m" },
  { value: 30, label: "30m" },
  { value: 60, label: "60m" },
];

function SettingSwitch(props: {
  id: string;
  label: string;
  description: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div class="settings-row" classList={{ "is-disabled": props.disabled }}>
      <div class="settings-row-text">
        <label class="settings-row-label" for={props.id}>
          {props.label}
        </label>
        <p class="settings-row-desc">{props.description}</p>
      </div>
      <button
        id={props.id}
        type="button"
        role="switch"
        aria-checked={props.checked}
        disabled={props.disabled}
        class="settings-switch"
        classList={{ "is-on": props.checked }}
        onClick={() => props.onChange(!props.checked)}
      >
        <span class="settings-switch-thumb" aria-hidden="true" />
      </button>
    </div>
  );
}

export function SettingsModal() {
  let modalRef: HTMLDivElement | undefined;
  let previouslyFocused: HTMLElement | null = null;
  const [activeTab, setActiveTab] = createSignal<SettingsTab>("appearance");
  const [bridgeInfo, setBridgeInfo] = createSignal<BridgeInfo | null>(null);
  const [bridgeLoading, setBridgeLoading] = createSignal(false);
  const [bridgeError, setBridgeError] = createSignal<string | null>(null);
  const [showToken, setShowToken] = createSignal(false);
  const [copied, setCopied] = createSignal(false);

  createEffect(() => {
    const open = settingsModalOpen();
    if (open) {
      previouslyFocused =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      requestAnimationFrame(() => {
        if (!modalRef) return;
        const target =
          modalRef.querySelector<HTMLElement>(".settings-nav-item.active") ??
          modalRef.querySelector<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
          );
        target?.focus();
      });
    } else if (previouslyFocused) {
      const toRestore = previouslyFocused;
      previouslyFocused = null;
      if (toRestore.isConnected) {
        toRestore.focus();
      }
    }
  });

  const handleModalKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Tab" || !modalRef) return;
    const focusables = Array.from(
      modalRef.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    );
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;
    if (e.shiftKey) {
      if (active === first || !modalRef.contains(active)) {
        e.preventDefault();
        last.focus();
      }
    } else if (active === last || !modalRef.contains(active)) {
      e.preventDefault();
      first.focus();
    }
  };

  createEffect(() => {
    if (!settingsModalOpen() || activeTab() !== "extension") {
      setShowToken(false);
      setCopied(false);
      return;
    }
    setBridgeLoading(true);
    setBridgeError(null);
    tauri
      .getBridgeInfo()
      .then((info) => {
        setBridgeInfo(info);
      })
      .catch((err) => {
        setBridgeError(String(err));
      })
      .finally(() => {
        setBridgeLoading(false);
      });
  });

  const handleCopyToken = async () => {
    const info = bridgeInfo();
    if (!info) return;
    try {
      await navigator.clipboard.writeText(info.token);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      setBridgeError(`Could not copy token: ${err}`);
    }
  };

  const maskedToken = (token: string) => {
    if (token.length <= 8) return "••••••••";
    return `${token.slice(0, 4)}${"•".repeat(Math.max(8, token.length - 8))}${token.slice(-4)}`;
  };

  return (
    <Show when={settingsModalOpen()}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: backdrop dismiss */}
      <div
        id="settings-overlay"
        class="settings-overlay"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) setSettingsModalOpen(false);
        }}
      >
        <div
          ref={modalRef}
          class="settings-modal"
          role="dialog"
          aria-modal="true"
          aria-label="Settings"
          onKeyDown={handleModalKeyDown}
        >
          <aside class="settings-rail" aria-label="Settings sections">
            <div class="settings-rail-header">
              <h2 class="settings-rail-title">Settings</h2>
              <kbd class="kbd-hint">{`${MOD_KEY},`}</kbd>
            </div>
            <nav class="settings-nav">
              <For each={TABS}>
                {(tab) => (
                  <button
                    id={`settings-tab-${tab.id}`}
                    type="button"
                    class="settings-nav-item"
                    classList={{ active: activeTab() === tab.id }}
                    aria-current={activeTab() === tab.id ? "page" : undefined}
                    onClick={() => setActiveTab(tab.id)}
                  >
                    <Icon id={tab.icon} class="ico ico-sm" />
                    <span>{tab.label}</span>
                  </button>
                )}
              </For>
            </nav>
          </aside>

          <section class="settings-panel">
            <header class="settings-panel-header">
              <h3 class="settings-panel-title">{TABS.find((t) => t.id === activeTab())?.label}</h3>
              <button
                id="btn-settings-close"
                class="folder-act-btn"
                type="button"
                aria-label="Close settings"
                onClick={() => setSettingsModalOpen(false)}
              >
                <Icon id="ic-x" class="ico ico-sm" />
              </button>
            </header>

            <div class="settings-panel-body">
              <Show when={activeTab() === "appearance"}>
                <div class="settings-block">
                  <div class="settings-row-text">
                    <span class="settings-row-label">Color theme</span>
                    <p class="settings-row-desc">
                      Follow your system appearance or lock Evermark to light or dark mode.
                    </p>
                  </div>
                  <fieldset class="settings-segmented" aria-label="Color theme">
                    <For each={THEME_OPTIONS}>
                      {(opt) => (
                        <button
                          id={`settings-theme-${opt.value}`}
                          type="button"
                          aria-pressed={appSettings().theme === opt.value}
                          class="settings-seg-btn"
                          classList={{ active: appSettings().theme === opt.value }}
                          onClick={() => void patchSettings({ theme: opt.value })}
                        >
                          {opt.label}
                        </button>
                      )}
                    </For>
                  </fieldset>
                </div>
              </Show>

              <Show when={activeTab() === "tray"}>
                <SettingSwitch
                  id="settings-keep-in-tray"
                  label="Keep running when closed"
                  description="Closing the window hides Evermark to the menu bar so the browser extension stays connected."
                  checked={appSettings().keepRunningInTray}
                  onChange={(next) => void patchSettings({ keepRunningInTray: next })}
                />

                <Show when={IS_MAC}>
                  <SettingSwitch
                    id="settings-hide-dock"
                    label="Hide Dock icon when closed"
                    description="Keep Evermark in the menu bar only until you reopen the window."
                    checked={appSettings().hideDockWhenClosed}
                    disabled={!appSettings().keepRunningInTray}
                    onChange={(next) => void patchSettings({ hideDockWhenClosed: next })}
                  />
                </Show>

                <div class="settings-block">
                  <div class="settings-row-text">
                    <span class="settings-row-label">Menu bar icon click</span>
                    <p class="settings-row-desc">
                      Choose what happens when you left-click the Evermark icon in the menu bar.
                    </p>
                  </div>
                  <fieldset class="settings-segmented" aria-label="Menu bar icon click behavior">
                    <button
                      id="settings-tray-menu"
                      type="button"
                      aria-pressed={appSettings().trayClickOpensMenu}
                      class="settings-seg-btn"
                      classList={{ active: appSettings().trayClickOpensMenu }}
                      onClick={() => void patchSettings({ trayClickOpensMenu: true })}
                    >
                      Open menu
                    </button>
                    <button
                      id="settings-tray-toggle"
                      type="button"
                      aria-pressed={!appSettings().trayClickOpensMenu}
                      class="settings-seg-btn"
                      classList={{ active: !appSettings().trayClickOpensMenu }}
                      onClick={() => void patchSettings({ trayClickOpensMenu: false })}
                    >
                      Toggle window
                    </button>
                  </fieldset>
                </div>
              </Show>

              <Show when={activeTab() === "security"}>
                <Show when={dbInfo()?.encrypted}>
                  <div class="settings-block">
                    <div class="settings-row-text">
                      <span class="settings-row-label">Auto-lock after inactivity</span>
                      <p class="settings-row-desc">
                        Enforced in the background even when Evermark is hidden in the menu bar.
                      </p>
                    </div>
                    <fieldset
                      class="settings-segmented settings-segmented-mono"
                      aria-label="Auto-lock after inactivity"
                    >
                      <For each={AUTO_LOCK_SEGMENTS}>
                        {(opt) => (
                          <button
                            id={`settings-autolock-${opt.value}`}
                            type="button"
                            aria-pressed={appSettings().autoLockMinutes === opt.value}
                            class="settings-seg-btn"
                            classList={{ active: appSettings().autoLockMinutes === opt.value }}
                            onClick={() => void patchSettings({ autoLockMinutes: opt.value })}
                          >
                            {opt.label}
                          </button>
                        )}
                      </For>
                    </fieldset>
                  </div>

                  <SettingSwitch
                    id="settings-lock-on-sleep"
                    label="Lock after system sleep"
                    description="Lock encrypted vaults immediately when your computer wakes from sleep."
                    checked={appSettings().lockOnSleep}
                    onChange={(next) => void patchSettings({ lockOnSleep: next })}
                  />
                </Show>

                <Show when={dbInfo()?.opened}>
                  <div class="settings-block">
                    <div class="settings-row-text">
                      <span class="settings-row-label">Current vault</span>
                      <p class="settings-row-desc">
                        {dbInfo()?.name} · {dbInfo()?.encrypted ? "Encrypted" : "Unencrypted"}
                      </p>
                    </div>
                    <div class="settings-vault-actions">
                      <Show when={!dbInfo()?.encrypted}>
                        <button
                          id="btn-settings-encrypt"
                          type="button"
                          class="btn btn-ghost"
                          onClick={() => {
                            setSettingsModalOpen(false);
                            openAuthDialog("encrypt");
                          }}
                        >
                          <Icon id="ic-lock" class="ico ico-sm" />
                          <span>Encrypt database…</span>
                        </button>
                      </Show>
                      <Show when={dbInfo()?.encrypted && !dbInfo()?.locked}>
                        <button
                          id="btn-settings-change-pass"
                          type="button"
                          class="btn btn-ghost"
                          onClick={() => {
                            setSettingsModalOpen(false);
                            openAuthDialog("change");
                          }}
                        >
                          <Icon id="ic-key" class="ico ico-sm" />
                          <span>Change passphrase…</span>
                        </button>
                      </Show>
                      <Show when={dbInfo()?.encrypted}>
                        <button
                          id="btn-settings-decrypt"
                          type="button"
                          class="btn settings-danger-btn"
                          onClick={() => {
                            setSettingsModalOpen(false);
                            openAuthDialog("decrypt");
                          }}
                        >
                          <Icon id="ic-unlock" class="ico ico-sm" />
                          <span>Decrypt database…</span>
                        </button>
                      </Show>
                    </div>
                  </div>
                </Show>

                <Show when={!dbInfo()?.encrypted}>
                  <p class="settings-hint">
                    {dbInfo()?.opened
                      ? "Encrypt this database to configure auto-lock and sleep protection."
                      : "Open and encrypt a database to configure auto-lock and sleep protection."}
                  </p>
                </Show>
              </Show>

              <Show when={activeTab() === "extension"}>
                <p class="settings-row-desc">
                  Connect the Evermark Clipper browser extension to this desktop app using the local
                  bridge below.
                </p>

                <Show when={bridgeLoading()}>
                  <div class="settings-bridge-skeleton" aria-hidden="true" />
                </Show>

                <Show when={bridgeError()}>
                  <p class="settings-error" role="alert">
                    {bridgeError()}
                  </p>
                </Show>

                <Show when={!bridgeLoading() && bridgeInfo()}>
                  {(info) => (
                    <div class="settings-bridge-card">
                      <div class="settings-bridge-row">
                        <span class="settings-bridge-label">Endpoint</span>
                        <code class="settings-bridge-value">{`127.0.0.1:${info().port}`}</code>
                      </div>
                      <div class="settings-bridge-row">
                        <span class="settings-bridge-label">Token</span>
                        <div class="settings-token-wrap">
                          <code class="settings-bridge-value settings-token-value">
                            {showToken() ? info().token : maskedToken(info().token)}
                          </code>
                          <button
                            id="btn-settings-toggle-token"
                            type="button"
                            class="settings-inline-btn"
                            onClick={() => setShowToken(!showToken())}
                          >
                            {showToken() ? "Hide" : "Reveal"}
                          </button>
                        </div>
                      </div>
                      <div class="settings-bridge-actions">
                        <button
                          id="btn-settings-copy-token"
                          type="button"
                          class="btn btn-primary settings-copy-btn"
                          onClick={handleCopyToken}
                        >
                          <Icon id="ic-copy" class="ico ico-sm" />
                          <span>{copied() ? "Copied" : "Copy token"}</span>
                        </button>
                      </div>
                    </div>
                  )}
                </Show>
              </Show>
            </div>
          </section>
        </div>
      </div>
    </Show>
  );
}
