import { createEffect, createSignal } from "solid-js";
import {
  authDescOverride,
  authMode,
  bumpDbGeneration,
  closeAuthDialog,
  dbInfo,
  markUserActivity,
  onDatabaseSwitched,
  reloadAll,
  setDbInfo,
  setStatus,
} from "../store";
import { tauri } from "../tauri";
import { Icon } from "./Icon";

export function AuthOverlay() {
  let currentPassRef: HTMLInputElement | undefined;
  let passRef: HTMLInputElement | undefined;

  const [currentPass, setCurrentPass] = createSignal("");
  const [pass, setPass] = createSignal("");
  const [passConfirm, setPassConfirm] = createSignal("");
  const [error, setError] = createSignal("");
  const [submitting, setSubmitting] = createSignal(false);

  createEffect(() => {
    const mode = authMode();
    if (!mode) return;
    setCurrentPass("");
    setPass("");
    setPassConfirm("");
    setError("");
    setTimeout(() => {
      if (mode === "change") {
        currentPassRef?.focus();
      } else {
        passRef?.focus();
      }
    }, 0);
  });

  const title = () => {
    switch (authMode()) {
      case "encrypt":
        return "Encrypt database";
      case "change":
        return "Change passphrase";
      case "decrypt":
        return "Decrypt database";
      default:
        return "Unlock database";
    }
  };

  const desc = () => {
    const override = authDescOverride();
    if (override) return override;
    switch (authMode()) {
      case "encrypt":
        return "Set a passphrase to encrypt this database with Argon2id + XChaCha20-Poly1305.";
      case "change":
        return "Enter your current passphrase and choose a new one.";
      case "decrypt":
        return "Enter your passphrase to write this database back as plain SQLite.";
      default:
        return `Enter passphrase for ${dbInfo()?.name ?? "this database"}.`;
    }
  };

  const submitLabel = () => {
    switch (authMode()) {
      case "encrypt":
        return "Encrypt";
      case "change":
        return "Change passphrase";
      case "decrypt":
        return "Decrypt";
      default:
        return "Unlock";
    }
  };

  const handleSubmit = async (e: SubmitEvent) => {
    e.preventDefault();
    const mode = authMode();
    if (!mode) return;

    const passphrase = pass();
    if (!passphrase) {
      setError("Enter a passphrase.");
      return;
    }
    if ((mode === "encrypt" || mode === "change") && passphrase !== passConfirm()) {
      setError("Passphrases do not match.");
      return;
    }
    const curr = currentPass();
    if (mode === "change" && !curr) {
      setError("Enter your current passphrase.");
      return;
    }

    setSubmitting(true);
    setError("");
    try {
      if (mode === "unlock") {
        const info = await tauri.unlockDatabase(passphrase);
        markUserActivity();
        setDbInfo(info);
        bumpDbGeneration();
        closeAuthDialog();
        await reloadAll();
        setStatus("Unlocked database");
      } else if (mode === "encrypt") {
        const info = await tauri.encryptDatabase(passphrase);
        markUserActivity();
        setDbInfo(info);
        closeAuthDialog();
        setStatus("Database encrypted");
      } else if (mode === "change") {
        const info = await tauri.changePassphrase(curr, passphrase);
        markUserActivity();
        setDbInfo(info);
        closeAuthDialog();
        setStatus("Passphrase updated");
      } else if (mode === "decrypt") {
        const info = await tauri.decryptDatabase(passphrase);
        setDbInfo(info);
        bumpDbGeneration();
        closeAuthDialog();
        await reloadAll();
        setStatus("Database decrypted");
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      id="auth-overlay"
      class="auth-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-title"
    >
      <form id="auth-form" class="auth-card" onSubmit={handleSubmit}>
        <div class="auth-emblem" aria-hidden="true">
          <Icon id="ic-lock" class="ico ico-lg" />
        </div>
        <h2 id="auth-title" class="auth-title">
          {title()}
        </h2>
        <p id="auth-desc" class="auth-desc">
          {desc()}
        </p>

        <div
          id="auth-current-pass-wrap"
          class="field-group"
          classList={{ hidden: authMode() !== "change" }}
        >
          <label class="field-label" for="auth-current-pass">
            CURRENT PASSPHRASE
          </label>
          <input
            ref={currentPassRef}
            id="auth-current-pass"
            class="field-input"
            type="password"
            autocomplete="current-password"
            value={currentPass()}
            onInput={(e) => setCurrentPass(e.currentTarget.value)}
          />
        </div>

        <div class="field-group">
          <label id="auth-pass-label" class="field-label" for="auth-pass">
            {authMode() === "change" ? "NEW PASSPHRASE" : "PASSPHRASE"}
          </label>
          <input
            ref={passRef}
            id="auth-pass"
            class="field-input"
            type="password"
            autocomplete="current-password"
            required
            value={pass()}
            onInput={(e) => setPass(e.currentTarget.value)}
          />
        </div>

        <div
          id="auth-pass-confirm-wrap"
          class="field-group"
          classList={{ hidden: authMode() !== "encrypt" && authMode() !== "change" }}
        >
          <label class="field-label" for="auth-pass-confirm">
            CONFIRM PASSPHRASE
          </label>
          <input
            id="auth-pass-confirm"
            class="field-input"
            type="password"
            autocomplete="new-password"
            value={passConfirm()}
            onInput={(e) => setPassConfirm(e.currentTarget.value)}
          />
        </div>

        <div id="auth-error" class="field-error" classList={{ hidden: !error() }} role="alert">
          {error()}
        </div>

        <div class="auth-actions">
          <button
            id="btn-auth-open-other"
            class="btn-link"
            classList={{ hidden: authMode() !== "unlock" }}
            type="button"
            onClick={async () => {
              try {
                const info = await tauri.pickAndOpenDatabase();
                if (info) await onDatabaseSwitched(info, "Opened");
              } catch (err) {
                setError(String(err));
              }
            }}
          >
            Open another DB…
          </button>
          <button
            id="btn-auth-cancel"
            class="btn btn-ghost"
            classList={{ hidden: authMode() === "unlock" }}
            type="button"
            onClick={closeAuthDialog}
          >
            Cancel
          </button>
          <button
            id="btn-auth-submit"
            class="btn btn-primary"
            type="submit"
            disabled={submitting()}
          >
            {submitLabel()}
          </button>
        </div>
      </form>
    </div>
  );
}
